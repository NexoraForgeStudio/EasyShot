import { isNativeId, validateNativeRect } from './native-platform.ts';
import type { Rect } from '../src/shared/model.js';

export interface WindowFrameTarget {
  bounds: Rect;
  physical: Rect;
  displays: string;
}
export interface WindowPixelFrame { png: Buffer; width: number; height: number }
export interface WindowFrameWorker {
  frame(): Promise<WindowPixelFrame>;
  dispose(): Promise<void>;
}
export interface WindowFrameDependencies {
  inspect(id: string): Promise<WindowFrameTarget>;
  create(sourceId: string, target: WindowFrameTarget, signal: AbortSignal): Promise<WindowFrameWorker>;
}
interface WindowFrameLease {
  id: string; controller: AbortController; target?: WindowFrameTarget; worker?: WindowFrameWorker;
}
function abortable<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    value.then(result => { signal.removeEventListener('abort', abort); resolve(result); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
export function windowSourceHandle(sourceId: string): string {
  const match = /^window:([1-9]\d{0,19}):\d{1,6}$/.exec(sourceId);
  if (!match || !isNativeId(match[1])) throw new Error('窗口取帧仅支持有效的目标窗口来源');
  return match[1];
}
function target(value: WindowFrameTarget): WindowFrameTarget {
  if (!value || typeof value.displays !== 'string' || !value.displays) throw new Error('窗口显示器配置无效');
  return { bounds: validateNativeRect(value.bounds), physical: validateNativeRect(value.physical), displays: value.displays };
}
function same(a: WindowFrameTarget, b: WindowFrameTarget) {
  return a.displays === b.displays && [a.bounds, a.physical].every((rect, index) =>
    (['x', 'y', 'width', 'height'] as const).every(key => rect[key] === [b.bounds, b.physical][index][key]));
}
export function validateWindowPixelFrame(frame: WindowPixelFrame): void {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width < 8 || frame.height < 20
    || frame.width > 30000 || frame.height > 30000 || frame.width * frame.height > 16_000_000
    || !Buffer.isBuffer(frame.png) || frame.png.length < 33 || frame.png.length > 50 * 1024 * 1024
    || !frame.png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || frame.png.toString('ascii', 12, 16) !== 'IHDR'
    || frame.png.readUInt32BE(16) !== frame.width || frame.png.readUInt32BE(20) !== frame.height) {
    throw new Error('窗口取帧返回了无效的 PNG 或尺寸');
  }
}

/** One persistent, explicitly chosen window. No source switching or thumbnail fallback. */
export class WindowFrames {
  private lease?: WindowFrameLease;
  private pending?: Promise<WindowPixelFrame & { target: WindowFrameTarget }>;
  private stopping?: Promise<void>;
  private dependencies: WindowFrameDependencies;
  private timeout: number;
  constructor(dependencies: WindowFrameDependencies, timeout = 15000) {
    this.dependencies = dependencies; this.timeout = timeout;
  }
  status() { return { active: Boolean(this.lease), taking: Boolean(this.pending), stopping: Boolean(this.stopping) }; }
  async frame(sourceId: string, size?: { width: number; height: number }, expectedBounds?: Rect) {
    const id = windowSourceHandle(sourceId);
    if (this.stopping || this.pending) throw new Error('窗口取帧正在进行或停止，请稍候');
    if (this.lease && this.lease.id !== sourceId) throw new Error('请先停止当前窗口取帧，再更换来源');
    const lease: WindowFrameLease = this.lease ?? { id: sourceId, controller: new AbortController() };
    this.lease = lease;
    const timer = setTimeout(() => lease.controller.abort(new Error('窗口取帧超过 15 秒，已取消')), this.timeout);
    const operation = (async () => {
      lease.controller.signal.throwIfAborted();
      const before = target(await abortable(this.dependencies.inspect(id), lease.controller.signal));
      lease.controller.signal.throwIfAborted();
      if (expectedBounds && (['x', 'y', 'width', 'height'] as const).some(key => expectedBounds[key] !== before.bounds[key])) {
        throw new Error('窗口位置或尺寸发生变化，请重新开始');
      }
      if (lease.target && !same(lease.target, before)) throw new Error('窗口或显示器配置已变化，请重新开始');
      if (!lease.worker) {
        lease.target = before;
        const created = this.dependencies.create(sourceId, before, lease.controller.signal);
        void created.then(worker => { if (lease.controller.signal.aborted) return worker.dispose(); })
          .catch(error => console.error('[EasyShot:window-frame-start-cleanup]', error));
        lease.worker = await abortable(created, lease.controller.signal);
      }
      lease.controller.signal.throwIfAborted();
      const frame = await abortable(lease.worker.frame(), lease.controller.signal);
      lease.controller.signal.throwIfAborted();
      validateWindowPixelFrame(frame);
      if (size && (frame.width !== size.width || frame.height !== size.height)) throw new Error('窗口截图尺寸发生变化，请重新开始');
      const after = target(await abortable(this.dependencies.inspect(id), lease.controller.signal));
      lease.controller.signal.throwIfAborted();
      if (!same(before, after)) throw new Error('窗口或显示器配置已变化，当前帧未保留');
      return { ...frame, target: after };
    })();
    this.pending = operation;
    let failure: unknown;
    try { return await operation; }
    catch (error) { failure = error; throw error; }
    finally {
      clearTimeout(timer);
      if (this.pending === operation) this.pending = undefined;
      if (failure) {
        try { await this.stop(); }
        catch (cleanup) { throw new Error(`${String(failure)}\n窗口取帧清理失败：${String(cleanup)}`); }
      }
    }
  }
  async stop(grace = 0): Promise<void> {
    if (this.stopping) return this.stopping;
    const lease = this.lease;
    if (!lease) return;
    // A graceful stop lets a capture that is already running finish. Aborting it mid-flight turns an
    // ordinary "user pressed stop" into a rejected frame, which then has to be special-cased by every
    // caller; the wait is bounded, so a hung native capture is still interrupted by the abort below.
    if (grace > 0 && this.pending) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.pending.catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, grace); })]);
      clearTimeout(timer);
      if (this.stopping) return this.stopping;
      if (this.lease !== lease) return;
    }
    lease.controller.abort(new Error('窗口取帧已停止或取消'));
    const pending = this.pending;
    const stopped = (async () => {
      try {
        // Stop an existing worker first to interrupt pending native capture.
        const existing = lease.worker;
        if (existing) await existing.dispose();
        await pending?.catch(() => {});
        if (lease.worker && lease.worker !== existing) await lease.worker.dispose();
      } finally { if (this.lease === lease) this.lease = undefined; }
    })();
    this.stopping = stopped;
    try { await stopped; }
    finally { if (this.stopping === stopped) this.stopping = undefined; }
  }
}
