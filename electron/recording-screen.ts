import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { isNativeId } from './native-platform.ts';

const maxFrame = 8 * 1024 * 1024;

/** One cursor-free sample of a single resolved monitor; never enumerates pixels
 * from other displays and never requests a second frame. Always waits for exit. */
export async function captureScreenPreview(binary: string, display: string, prefixArgs: readonly string[] = []): Promise<Uint8Array> {
  const capture = new RecordingScreen(binary, prefixArgs);
  let frame: Uint8Array | undefined, failure: Error | undefined;
  try {
    await capture.start(display, 30, bytes => { frame ??= bytes; }, error => { failure = error; }, true);
  } finally { await capture.stop(); }
  if (failure) throw failure;
  if (!frame) throw new Error('未能读取所选显示器预览');
  return frame;
}

export class RecordingFrameDecoder {
  private header = Buffer.alloc(4);
  private headerBytes = 0;
  private frame?: Buffer;
  private frameBytes = 0;
  push(chunk: Buffer): Buffer[] {
    const frames: Buffer[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.frame) {
        const count = Math.min(4 - this.headerBytes, chunk.length - offset);
        chunk.copy(this.header, this.headerBytes, offset, offset + count);
        this.headerBytes += count; offset += count;
        if (this.headerBytes < 4) break;
        const size = this.header.readUInt32BE(0);
        if (size < 4 || size > maxFrame) throw new Error('无效的屏幕帧长度');
        this.frame = Buffer.allocUnsafe(size);
        this.frameBytes = 0; this.headerBytes = 0;
      }
      const count = Math.min(this.frame.length - this.frameBytes, chunk.length - offset);
      chunk.copy(this.frame, this.frameBytes, offset, offset + count);
      this.frameBytes += count; offset += count;
      if (this.frameBytes === this.frame.length) {
        const frame = this.frame;
        if (frame.readUInt16BE(0) !== 0xffd8 || frame.readUInt16BE(frame.length - 2) !== 0xffd9) throw new Error('无效的屏幕帧编码');
        frames.push(frame);
        this.frame = undefined; this.frameBytes = 0;
      }
    }
    return frames;
  }
}

export class RecordingScreen {
  private child?: ChildProcessWithoutNullStreams;
  private binary: string;
  private prefixArgs: readonly string[];
  private stopping?: Promise<void>;
  private failed = false;
  constructor(binary: string, prefixArgs: readonly string[] = []) { this.binary = binary; this.prefixArgs = [...prefixArgs]; }
  async start(display: string, fps: number, frame: (bytes: Uint8Array) => void, failed: (error: Error) => void, cursorFree = false): Promise<void> {
    if (this.child || this.stopping) throw new Error('屏幕预览已经开启或正在停止');
    if (!isNativeId(display) || ![15, 30, 60].includes(fps)) throw new Error('无效的屏幕预览参数');
    if (typeof cursorFree !== 'boolean') throw new Error('无效的光标采集参数');
    const child = spawn(this.binary, [...this.prefixArgs, display, String(fps), ...(cursorFree ? ['hidden'] : [])], { windowsHide: true });
    this.child = child;
    this.failed = false;
    let ready = false, intentional = false, reported = false, closed = false, errorText = '', exitCode: number | null = null;
    const decoder = new RecordingFrameDecoder();
    let rejectStart: (error: Error) => void = () => {};
    let resolveStart: () => void = () => {};
    const started = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    const fail = (error: Error) => {
      if (intentional || reported) return;
      reported = true; clearTimeout(timer);
      this.failed = true;
      if (!closed) child.kill('SIGTERM');
      if (!ready) rejectStart(error); else failed(error);
    };
    const timer = setTimeout(() => fail(new Error('屏幕预览启动超时，请检查屏幕录制权限')), 15000);
    const exited = new Promise<void>(resolve => child.once('close', code => {
      closed = true;
      exitCode = code;
      clearTimeout(timer);
      if (this.child === child) this.child = undefined;
      fail(new Error(`屏幕预览已退出（${code}）：${errorText || '采集服务停止'}`)); resolve();
    }));
    child.on('error', error => fail(new Error(`无法启动屏幕预览：${error.message}`)));
    child.stderr.on('data', (bytes: Buffer) => { errorText = (errorText + bytes.toString()).slice(-2000); });
    child.stdin.on('error', error => fail(new Error(`屏幕预览通信失败：${error.message}`)));
    child.stdout.on('data', (bytes: Buffer) => {
      if (intentional || reported) return;
      try {
        for (const value of decoder.push(bytes)) {
          if (intentional || reported) break;
          frame(value);
          if (!ready) { ready = true; clearTimeout(timer); resolveStart(); }
        }
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    this.stopCurrent = async () => {
      intentional = true; clearTimeout(timer); rejectStart(new Error('屏幕预览启动已取消'));
      if (!closed && !child.stdin.destroyed) child.stdin.end('stop\n');
      let forced = false;
      const timeout = setTimeout(() => { if (!closed) { forced = true; child.kill('SIGTERM'); } }, 2500);
      await exited; clearTimeout(timeout);
      if (forced) throw new Error('屏幕预览未响应停止，已终止辅助程序');
      if (ready && exitCode !== 0 && !reported) throw new Error(`屏幕预览停止失败（${exitCode}）：${errorText || '采集服务异常退出'}`);
    };
    try { await started; } catch (error) { await this.stop(); throw error; }
  }
  private stopCurrent?: () => Promise<void>;
  next(): void {
    if (!this.child || this.failed || this.stopping || this.child.stdin.destroyed) throw new Error('屏幕预览已结束');
    this.child.stdin.write('frame\n');
  }
  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const stop = this.stopCurrent;
    if (!stop) return;
    this.stopCurrent = undefined;
    const stopping = stop();
    this.stopping = stopping;
    try { await stopping; }
    finally { if (this.stopping === stopping) this.stopping = undefined; }
  }
}
