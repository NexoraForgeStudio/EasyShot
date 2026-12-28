import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { isNativeId } from './native-platform.ts';

export interface ScrollFrameSize { width: number; height: number }

/** Raw RGBA pixels of one captured region, newest-first rather than queued. */
export interface ScrollFrame extends ScrollFrameSize {
  pixels: Buffer;
  // Increases with every frame the capture stream delivered. Two requests that come back with the
  // same number prove the stream went stale, which looks exactly like a page that did not move.
  sequence?: number;
}

/** A small JPEG of the viewport, pushed whenever it changes so the preview can follow the page
 *  before the matcher has accepted a single frame. */
export interface ScrollLiveFrame extends ScrollFrameSize {
  jpeg: Buffer;
  sequence?: number;
}

type FrameReply = { pixels?: Buffer; sequence?: number };
type PendingKind = 'frame' | 'png' | 'recrop';

// A frame larger than this cannot be a legitimate region and would only turn a protocol mistake into
// a stalled reader holding an enormous allocation.
const maxPixels = 40_000_000;
const maxLiveBytes = 4 * 1024 * 1024;
const startTimeout = 20_000;
const frameTimeout = 6_000;

/**
 * A region-scoped ScreenCaptureKit stream kept warm for one scrolling session.
 *
 * The stream costs one permission round trip at start; after that every `next()` is served from
 * pixels that are already on the GPU, which is what lets a capture loop sample at the speed of its
 * own stitching instead of at the speed of a screenshot.
 */
export class ScrollFrames {
  private binary: string;
  private prefixArgs: readonly string[];
  private child?: ChildProcessWithoutNullStreams;
  private stopping?: Promise<void>;
  private stopCurrent?: () => Promise<void>;
  private request?: (size: ScrollFrameSize, kind: 'frame' | 'png') => Promise<FrameReply>;
  private recropCurrent?: (rect: { x: number; y: number; width: number; height: number }, size: ScrollFrameSize) => Promise<void>;
  private size?: ScrollFrameSize;
  private liveListeners = new Set<(frame: ScrollLiveFrame) => void>();
  constructor(binary: string, prefixArgs: readonly string[] = []) {
    this.binary = binary;
    this.prefixArgs = [...prefixArgs];
  }

  /** Viewport previews pushed by the helper. A listener receives the newest changed viewport only. */
  onLive(listener: (frame: ScrollLiveFrame) => void): () => void {
    this.liveListeners.add(listener);
    return () => { this.liveListeners.delete(listener); };
  }

  /**
   * @param display native display id owning the region
   * @param rect the region in global screen points
   * @param size the exact pixel size the caller will match against
   */
  async start(display: string, rect: { x: number; y: number; width: number; height: number }, size: ScrollFrameSize): Promise<void> {
    if (this.child || this.stopping) throw new Error('滚动取帧已经开启或正在停止');
    if (!isNativeId(display)) throw new Error('无效的显示器标识');
    if (!validRect(rect)) throw new Error('滚动取帧区域无效');
    if (!validSize(size)) throw new Error('滚动取帧像素尺寸无效');
    const child = spawn(this.binary, [...this.prefixArgs, display, ...[rect.x, rect.y, rect.width, rect.height, size.width, size.height].map(String)], { windowsHide: true });
    this.child = child;
    this.size = size;

    let ready = false, intentional = false, reported = false, closed = false, exitCode: number | null = null;
    let errorText = '';
    let pending: { kind: PendingKind; resolve: (reply: FrameReply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
    let resolveStart: () => void = () => {}, rejectStart: (error: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    const timer = setTimeout(() => fail(new Error('滚动取帧启动超时，请检查屏幕录制权限')), startTimeout);
    const exited = new Promise<void>(resolve => child.once('close', code => {
      closed = true; exitCode = code; clearTimeout(timer);
      if (this.child === child) this.child = undefined;
      resolve();
      fail(new Error(`滚动取帧已退出（${code}）：${errorText || '采集服务停止'}`));
    }));
    function fail(error: Error) {
      if (intentional || reported) return;
      reported = true; clearTimeout(timer);
      if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(error); }
      if (!closed) child.kill('SIGTERM');
      if (!ready) rejectStart(error);
    }
    child.on('error', error => fail(new Error(`无法启动滚动取帧：${error.message}`)));
    child.stderr.on('data', (bytes: Buffer) => { errorText = (errorText + bytes.toString()).slice(-2000); });
    child.stdin.on('error', error => { if (!intentional) fail(new Error(`滚动取帧通信失败：${error.message}`)); });

    // stdout is a header line followed by exactly the byte count it announces; the payload may span
    // any number of chunks, so the reader keeps its own cursor across them. Live previews are
    // unsolicited and can land between any two replies.
    let line = '', type: 'frame' | 'png' | 'live' | undefined, header: (ScrollFrameSize & { bytes: number; sequence?: number }) | undefined;
    let payload: Buffer | undefined, filled = 0, sequence: number | undefined;
    child.stdout.on('data', (bytes: Buffer) => {
      if (intentional || reported) return;
      try {
        let offset = 0;
        while (offset < bytes.length) {
          if (!payload) {
            const end = bytes.indexOf(0x0a, offset);
            const slice = bytes.toString('utf8', offset, end === -1 ? bytes.length : end);
            if (line.length + slice.length > 200) throw new Error('滚动取帧消息过长');
            line += slice;
            if (end === -1) return;
            offset = end + 1;
            const text = line; line = '';
            if (!ready) {
              if (!text.startsWith('ready')) throw new Error(`滚动取帧启动失败：${text.slice(0, 200)}`);
              ready = true; clearTimeout(timer); resolveStart();
              continue;
            }
            const recropped = /^recropped (\d+) (\d+)(?: (\d+))?$/.exec(text);
            if (recropped) {
              if (!pending || pending.kind !== 'recrop') throw new Error('滚动取帧响应顺序无效');
              const width = Number(recropped[1]), height = Number(recropped[2]);
              if (!this.size || width !== this.size.width || height !== this.size.height) throw new Error('滚动取帧尺寸发生变化');
              const current = pending; pending = undefined; clearTimeout(current.timer);
              current.resolve({ sequence: recropped[3] === undefined ? undefined : Number(recropped[3]) });
              continue;
            }
            const same = /^same (\d+)$/.exec(text);
            if (same) throw new Error('滚动取帧响应顺序无效');
            const match = /^(frame|png|live) (\d+) (\d+) (\d+)(?: (\d+))?$/.exec(text);
            if (!match) throw new Error('无效的滚动取帧消息');
            const width = Number(match[2]), height = Number(match[3]), count = Number(match[4]);
            const kind = match[1] as 'frame' | 'png' | 'live';
            if (kind !== 'live' && (!this.size || width !== this.size.width || height !== this.size.height)) throw new Error('滚动取帧尺寸发生变化');
            if (kind === 'live' ? count < 64 || count > maxLiveBytes : kind === 'frame' ? count !== width * height * 4 || count > maxPixels * 4 : count < 64 || count > maxPixels * 4) {
              throw new Error('无效的滚动取帧长度');
            }
            type = kind;
            header = { width, height, bytes: count, sequence: match[5] === undefined ? undefined : Number(match[5]) };
            payload = Buffer.allocUnsafe(count); filled = 0;
            continue;
          }
          const take = Math.min(payload.length - filled, bytes.length - offset);
          bytes.copy(payload, filled, offset, offset + take);
          filled += take; offset += take;
          if (filled < payload.length) continue;
          const frame = payload, kind = type!;
          sequence = header!.sequence;
          payload = undefined; header = undefined; type = undefined;
          if (kind === 'live') {
            if (frame[0] !== 0xff || frame[1] !== 0xd8) throw new Error('无效的滚动取帧预览');
            const size = liveSize(frame, sequence);
            for (const listener of this.liveListeners) {
              try { listener({ jpeg: frame, width: size.width, height: size.height, ...(sequence === undefined ? {} : { sequence }) }); }
              catch (error) { console.error('[EasyShot:scroll-live]', error); }
            }
            continue;
          }
          if (kind === 'png' && frame.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('无效的滚动取帧编码');
          if (!pending) throw new Error('滚动取帧响应顺序无效');
          const current = pending; pending = undefined; clearTimeout(current.timer);
          current.resolve({ pixels: frame, ...(sequence === undefined ? {} : { sequence }) });
        }
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });

    this.request = (expected: ScrollFrameSize, kind: 'frame' | 'png') => new Promise<FrameReply>((resolve, reject) => {
      if (reported) { reject(new Error(`滚动取帧已停止：${errorText || '采集服务异常'}`)); return; }
      if (pending) { reject(new Error('已有滚动取帧请求正在进行')); return; }
      if (!this.size || expected.width !== this.size.width || expected.height !== this.size.height) { reject(new Error('滚动取帧尺寸发生变化')); return; }
      pending = { kind, resolve, reject, timer: setTimeout(() => fail(new Error('滚动取帧响应超时')), frameTimeout) };
      child.stdin.write(`${kind}\n`);
    });
    this.recropCurrent = (rect, nextSize) => new Promise<void>((resolve, reject) => {
      if (reported) { reject(new Error(`滚动取帧已停止：${errorText || '采集服务异常'}`)); return; }
      if (pending) { reject(new Error('已有滚动取帧请求正在进行')); return; }
      if (!validRect(rect)) { reject(new Error('滚动取帧区域无效')); return; }
      if (!validSize(nextSize)) { reject(new Error('滚动取帧像素尺寸无效')); return; }
      this.size = nextSize;
      pending = {
        kind: 'recrop',
        resolve: () => resolve(),
        reject,
        timer: setTimeout(() => fail(new Error('滚动取帧响应超时')), frameTimeout),
      };
      child.stdin.write(`recrop ${[rect.x, rect.y, rect.width, rect.height, nextSize.width, nextSize.height].map(String).join(' ')}\n`);
    });
    this.stopCurrent = async () => {
      intentional = true; clearTimeout(timer); rejectStart(new Error('滚动取帧启动已取消'));
      if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(new Error('滚动取帧已停止或取消')); }
      if (!closed && !child.stdin.destroyed) child.stdin.end('stop\n');
      let forced = false;
      const stopTimer = setTimeout(() => { if (!closed) { forced = true; child.kill('SIGTERM'); } }, 2500);
      await exited; clearTimeout(stopTimer);
      if (forced) throw new Error('滚动取帧未响应停止，已终止辅助程序');
      if (ready && exitCode !== 0) throw new Error(`滚动取帧停止失败（${exitCode}）${errorText}`);
    };
    try { await started; }
    catch (error) { await this.stop(); throw error; }
  }

  /** The newest frame as raw RGBA, sized exactly as the caller asked for at start. */
  async frame(size: ScrollFrameSize): Promise<ScrollFrame> {
    const { pixels, sequence } = await this.send(size, 'frame');
    if (!pixels) throw new Error('滚动取帧没有返回画面');
    return { width: size.width, height: size.height, pixels, ...(sequence === undefined ? {} : { sequence }) };
  }

  /** The newest frame as PNG; used where a real bitmap is required rather than matching pixels. */
  async png(size: ScrollFrameSize): Promise<Buffer> {
    const { pixels } = await this.send(size, 'png');
    if (!pixels) throw new Error('滚动取帧没有返回画面');
    return pixels;
  }

  /** Re-scopes the running stream to another region without paying for another stream start. */
  async recrop(rect: { x: number; y: number; width: number; height: number }, size: ScrollFrameSize): Promise<void> {
    if (!this.recropCurrent || this.stopping) throw new Error('滚动取帧未开启或正在停止');
    await this.recropCurrent(rect, size);
  }

  private async send(size: ScrollFrameSize, kind: 'frame' | 'png'): Promise<FrameReply> {
    if (!this.request || this.stopping) throw new Error('滚动取帧未开启或正在停止');
    return this.request(size, kind);
  }

  get active(): boolean { return !!this.request && !this.stopping; }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const stop = this.stopCurrent;
    this.stopCurrent = undefined; this.request = undefined; this.recropCurrent = undefined; this.size = undefined;
    if (!stop) return;
    const stopping = stop();
    this.stopping = stopping;
    try { await stopping; }
    finally { if (this.stopping === stopping) this.stopping = undefined; }
  }
}

function validRect(rect: { x: number; y: number; width: number; height: number } | undefined): rect is { x: number; y: number; width: number; height: number } {
  return !!rect && [rect.x, rect.y, rect.width, rect.height].every(value => typeof value === 'number' && Number.isFinite(value))
    && rect.width >= 16 && rect.height >= 16;
}

function validSize(size: ScrollFrameSize | undefined): size is ScrollFrameSize {
  return !!size && Number.isInteger(size.width) && Number.isInteger(size.height)
    && size.width >= 16 && size.height >= 16 && size.width * size.height <= maxPixels;
}

// JPEG carries its own dimensions; reading them keeps the preview aspect right even if the encoder
// rounds a pixel off the size the helper announced.
function liveSize(jpeg: Buffer, sequence?: number): ScrollFrameSize & { sequence?: number } {
  for (let at = 2; at + 9 < jpeg.length;) {
    if (jpeg[at] !== 0xff) { at++; continue; }
    const marker = jpeg[at + 1]!;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const length = jpeg.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7), ...(sequence === undefined ? {} : { sequence }) };
    }
    at += 2 + length;
  }
  return { width: 0, height: 0, ...(sequence === undefined ? {} : { sequence }) };
}
