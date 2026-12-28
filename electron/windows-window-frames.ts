import { execFile, spawn } from 'node:child_process';
import { validateWindowPixelFrame, windowSourceHandle } from './window-frames.ts';
import type { WindowFrameTarget, WindowFrameWorker, WindowPixelFrame } from './window-frames.ts';

const maxPngBytes = 50 * 1024 * 1024;
const frameTimeout = 12000;

/** True once the helper answered the stream command with its unknown-command error. */
type StreamWorker = WindowFrameWorker & { readonly unsupported: boolean };

function pngFrame(png: Buffer): WindowPixelFrame {
  if (png.length < 33) throw new Error('窗口 PNG 为空或不完整');
  const frame = { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  validateWindowPixelFrame(frame);
  return frame;
}

function createStreamWorker(binary: string, id: string, signal: AbortSignal, prefixArgs: readonly string[]): StreamWorker {
  const child = spawn(binary, [...prefixArgs, '--window-stream', id], { windowsHide: true });
  let closed = false, exited = false, delivered = false, unsupported = false;
  let failure: Error | undefined, stderr = '', line = '';
  let announced: { width: number; height: number } | undefined;
  let expected = 0, payload: Buffer | undefined, filled = 0;
  let pending: { resolve: (frame: WindowPixelFrame) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  let disposal: Promise<void> | undefined;

  const exit = new Promise<void>(resolve => child.once('close', code => {
    exited = true;
    if (!closed) fail(new Error(`原生窗口取帧失败：${stderr.trim().slice(-2000) || `辅助程序已退出（${code}），没有返回 PNG`}`));
    resolve();
  }));
  function fail(error: Error) {
    if (closed || failure) return;
    failure = error;
    if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(error); }
    if (!exited) child.kill('SIGTERM');
  }
  // Cancellation has to reject the in-flight request here: the close handler stays quiet once `closed`
  // is set, and otherwise the reader would wait for a reply that is never going to come.
  const abort = () => {
    if (closed) return;
    closed = true;
    if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(new Error('窗口取帧已停止或取消')); }
    if (!exited) child.kill('SIGTERM');
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  child.on('error', error => fail(new Error(`无法启动原生窗口取帧：${error.message}`)));
  child.stdin.on('error', error => fail(new Error(`原生窗口取帧通信失败：${error.message}`)));
  child.stderr.on('data', (bytes: Buffer) => { stderr = (stderr + bytes.toString('utf8')).slice(-2000); });

  child.stdout.on('data', (bytes: Buffer) => {
    if (closed || failure) return;
    try {
      let offset = 0;
      while (offset < bytes.length) {
        if (!payload) {
          const end = bytes.indexOf(0x0a, offset);
          const slice = bytes.toString('utf8', offset, end === -1 ? bytes.length : end);
          if (line.length + slice.length > 400) throw new Error('原生窗口取帧消息过长');
          line += slice;
          if (end === -1) return;
          offset = end + 1;
          const text = line; line = '';
          const match = /^png (\d{1,5}) (\d{1,5}) (\d{1,8})$/.exec(text);
          if (match) {
            const count = Number(match[3]);
            if (count < 33 || count > maxPngBytes) throw new Error('窗口 PNG 超过安全上限');
            announced = { width: Number(match[1]), height: Number(match[2]) };
            expected = count; payload = Buffer.allocUnsafe(count); filled = 0;
            continue;
          }
          // A helper from before the stream existed answers unknown commands with its NDJSON error.
          // That is the one failure the one-shot command can still serve, so it is retried rather
          // than failing a session that would otherwise work.
          if (!delivered && /未知的辅助程序调用|无效的窗口取帧参数/.test(text)) {
            unsupported = true;
            throw new Error(`原生窗口取帧不支持持续采集：${text.slice(0, 200)}`);
          }
          throw new Error(`窗口取帧没有返回有效的 PNG：${text.slice(0, 200)}`);
        }
        const take = Math.min(expected - filled, bytes.length - offset);
        bytes.copy(payload, filled, offset, offset + take);
        filled += take; offset += take;
        if (filled < expected) continue;
        const png = payload; payload = undefined; expected = 0;
        if (!pending) throw new Error('窗口取帧响应顺序无效');
        const frame = pngFrame(png);
        // The header is a claim about the payload; a disagreement means the stream framing drifted,
        // not that the window moved.
        if (announced && (frame.width !== announced.width || frame.height !== announced.height)) throw new Error('窗口取帧尺寸声明不一致');
        announced = undefined;
        const current = pending; pending = undefined; clearTimeout(current.timer);
        delivered = true;
        current.resolve(frame);
      }
    } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  });

  return {
    get unsupported() { return unsupported; },
    frame: () => new Promise<WindowPixelFrame>((resolve, reject) => {
      if (closed || signal.aborted) { reject(new Error('窗口取帧已停止或取消')); return; }
      if (failure) { reject(failure); return; }
      if (pending) { reject(new Error('窗口取帧正在进行')); return; }
      pending = { resolve, reject, timer: setTimeout(() => fail(new Error('窗口取帧响应超时')), frameTimeout) };
      child.stdin.write('frame\n');
    }),
    dispose: () => {
      if (disposal) return disposal;
      closed = true;
      signal.removeEventListener('abort', abort);
      if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(new Error('窗口取帧已停止或取消')); }
      disposal = (async () => {
        if (!exited && !child.stdin.destroyed) child.stdin.end('stop\n');
        const timer = setTimeout(() => { if (!exited) child.kill('SIGTERM'); }, 2000);
        try { await exit; } finally { clearTimeout(timer); }
      })();
      return disposal;
    },
  };
}

/** The pre-stream helper: one process, one WGC session and one PNG per request. */
function createOneShotWorker(binary: string, id: string, signal: AbortSignal, prefixArgs: readonly string[]): WindowFrameWorker {
  let closed = false, pending: Promise<WindowPixelFrame> | undefined, controller: AbortController | undefined;
  let childExit: Promise<void> | undefined;
  let disposal: Promise<void> | undefined;
  const abort = () => { closed = true; controller?.abort(); };
  signal.addEventListener('abort', abort, { once: true });
  return {
    frame: async () => {
      if (closed || signal.aborted) throw new Error('窗口取帧已停止或取消');
      if (pending) throw new Error('窗口取帧正在进行');
      const current = new AbortController(); controller = current;
      let resolveExit!: () => void;
      const exited = new Promise<void>(resolve => { resolveExit = resolve; });
      childExit = exited;
      const operation = new Promise<WindowPixelFrame>((resolve, reject) => {
        try {
          const child = execFile(binary, [...prefixArgs, '--window-frame', id], { encoding: 'buffer', windowsHide: true,
            timeout: 12000, maxBuffer: 50 * 1024 * 1024, signal: current.signal }, (error, stdout, stderr) => {
            if (error) {
              reject(new Error(`原生窗口取帧失败：${stderr.toString('utf8').trim().slice(-2000) || error.message}`));
              return;
            }
            try { resolve(pngFrame(stdout)); }
            catch (error) { reject(error); }
          });
          child.once('close', resolveExit);
        } catch (error) { resolveExit(); reject(error); }
      });
      pending = operation;
      try { return await operation; }
      finally {
        await exited;
        if (pending === operation) pending = undefined;
        if (controller === current) controller = undefined;
        if (childExit === exited) childExit = undefined;
      }
    },
    dispose: () => {
      if (disposal) return disposal;
      closed = true; controller?.abort();
      const operation = pending;
      const exited = childExit;
      disposal = (async () => {
        try { await operation?.catch(() => {}); await exited; }
        finally { signal.removeEventListener('abort', abort); }
      })();
      return disposal;
    },
  };
}

/** One cursor-free window frame per request from a warm WGC session, with no background encoding. */
export async function createWindowsWindowFrameWorker(binary: string, sourceId: string, _target: WindowFrameTarget,
  signal: AbortSignal, prefixArgs: readonly string[] = []): Promise<WindowFrameWorker> {
  const id = windowSourceHandle(sourceId);
  signal.throwIfAborted();
  const stream = createStreamWorker(binary, id, signal, prefixArgs);
  let fallback: WindowFrameWorker | undefined;
  return {
    async frame() {
      if (fallback) return fallback.frame();
      try { return await stream.frame(); }
      catch (error) {
        if (!stream.unsupported) throw error;
        await stream.dispose().catch(() => {});
        fallback = createOneShotWorker(binary, id, signal, prefixArgs);
        return fallback.frame();
      }
    },
    async dispose() {
      await stream.dispose().catch(() => {});
      if (fallback) await fallback.dispose().catch(() => {});
    },
  };
}
