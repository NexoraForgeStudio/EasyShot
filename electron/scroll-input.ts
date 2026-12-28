import { execFile, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { CaptureWindow, Rect } from '../src/shared/model.js';
import { isNativeId } from './native-platform.ts';

export class ScrollInput {
  private binary: string;
  private stopCurrent?: () => Promise<void>;
  private stepCurrent?: () => Promise<void>;
  private stopping?: Promise<void>;
  private prefixArgs: readonly string[];
  private toDesktopRect: (rect: Rect) => Rect;
  constructor(binary: string, toDesktopRect: (rect: Rect) => Rect = rect => rect, prefixArgs: readonly string[] = []) {
    this.binary = binary;
    this.toDesktopRect = toDesktopRect;
    this.prefixArgs = [...prefixArgs];
  }
  async focus(id: string): Promise<void> {
    if (!isNativeId(id)) throw new Error('无效的目标窗口标识');
    await new Promise<void>((resolve, reject) => {
      // The helper walks several activation strategies (accessibility, LaunchServices, plain activate)
      // before giving up, so the budget covers all of them rather than a single attempt.
      execFile(this.binary, [...this.prefixArgs, '--focus-window', id], { timeout: 15000, maxBuffer: 4000, windowsHide: true }, (error, stdout) => {
        if (error) { reject(new Error(`无法显示所选窗口：${stdout.trim() || error.message}`)); return; }
        try {
          const value: unknown = JSON.parse(stdout);
          if (!value || typeof value !== 'object' || !('focused' in value) || value.focused !== true) throw new Error('窗口切换结果无效');
          resolve();
        } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
      });
    });
  }
  windows(): Promise<CaptureWindow[]> {
    return new Promise((resolve, reject) => {
      execFile(this.binary, [...this.prefixArgs, '--capture-windows'], { timeout: 5000, maxBuffer: 100_000, windowsHide: true }, (error, stdout) => {
        if (error) { reject(new Error(`无法读取窗口边界：${stdout.trim().slice(0, 1000) || error.message}`)); return; }
        try {
          const value: unknown = JSON.parse(stdout);
          if (!Array.isArray(value) || value.length > 128) throw new Error('无效的窗口边界列表');
          const windows = value.map((entry: unknown): CaptureWindow => {
            if (!entry || typeof entry !== 'object' || !('id' in entry) || !isNativeId(entry.id)
              || !('name' in entry) || typeof entry.name !== 'string' || entry.name.length > 200
              || !('bounds' in entry) || !entry.bounds || typeof entry.bounds !== 'object') throw new Error('无效的窗口边界');
            const bounds = entry.bounds;
            if (!('x' in bounds) || !('y' in bounds) || !('width' in bounds) || !('height' in bounds)
              || typeof bounds.x !== 'number' || typeof bounds.y !== 'number' || typeof bounds.width !== 'number' || typeof bounds.height !== 'number'
              || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) throw new Error('无效的窗口边界');
            return { id: entry.id, name: entry.name, bounds: this.toDesktopRect({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }) };
          });
          if (new Set(windows.map(w => w.id)).size !== windows.length) throw new Error('窗口边界标识重复');
          resolve(windows);
        } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
      });
    });
  }
  activeWindow(): Promise<CaptureWindow> {
    return new Promise((resolve, reject) => {
      execFile(this.binary, [...this.prefixArgs, '--active-window'], { timeout: 5000, maxBuffer: 4000, windowsHide: true }, (error, stdout) => {
        if (error) { reject(new Error(`无法读取当前窗口：${stdout.trim() || error.message}`)); return; }
        try {
          const value: unknown = JSON.parse(stdout);
          if (!value || typeof value !== 'object' || 'type' in value) throw new Error('无效的窗口信息');
          const entry = value as { id?: unknown; name?: unknown; bounds?: Partial<Rect> };
          const bounds = entry.bounds;
          if (!isNativeId(entry.id) || typeof entry.name !== 'string'
            || !bounds || !['x', 'y', 'width', 'height'].every(key => typeof bounds[key as keyof Rect] === 'number' && Number.isFinite(bounds[key as keyof Rect]))
            || bounds.width! <= 0 || bounds.height! <= 0) throw new Error('无效的窗口信息');
          resolve({ id: entry.id, name: entry.name.slice(0, 200), bounds: this.toDesktopRect({ x: bounds.x!, y: bounds.y!, width: bounds.width!, height: bounds.height! }) });
        } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
      });
    });
  }
  bounds(id: string): Promise<Rect> {
    return new Promise((resolve, reject) => {
      if (!isNativeId(id)) { reject(new Error('无效的目标窗口标识')); return; }
      execFile(this.binary, [...this.prefixArgs, '--window-info', id], { timeout: 5000, maxBuffer: 4000, windowsHide: true }, (error, stdout) => {
        if (error) { reject(new Error(`无法读取目标窗口坐标：${stdout.trim() || error.message}`)); return; }
        try {
          const value: unknown = JSON.parse(stdout);
          if (!value || typeof value !== 'object' || !('x' in value) || !('y' in value) || !('width' in value) || !('height' in value)
            || typeof value.x !== 'number' || typeof value.y !== 'number' || typeof value.width !== 'number' || typeof value.height !== 'number'
            || ![value.x,value.y,value.width,value.height].every(Number.isFinite) || value.width <= 0 || value.height <= 0) throw new Error('无效的目标窗口坐标');
          resolve(this.toDesktopRect({ x: value.x, y: value.y, width: value.width, height: value.height }));
        } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
      });
    });
  }
  async start(id: string, region: Rect): Promise<void> {
    if (this.stopCurrent || this.stopping) throw new Error('自动滚动已经开启或正在停止');
    if (!isNativeId(id)) throw new Error('无效的目标窗口标识');
    if (!region || ![region.x, region.y, region.width, region.height].every(value => typeof value === 'number' && Number.isFinite(value))
      || region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0
      || region.x + region.width > 1 || region.y + region.height > 1) throw new Error('自动滚动选区必须位于目标窗口内');
    const child = spawn(this.binary, [...this.prefixArgs, '--scroll', id, ...[region.x, region.y, region.width, region.height].map(String)], { windowsHide: true });
    const decoder = new StringDecoder('utf8');
    let buffered = '', outputBytes = 0;
    let intentional = false, failure: Error | undefined, stderr = '';
    let pending: { type: string; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
    let closed = false, exitCode: number | null = null, ready = false;
    const exited = new Promise<void>(resolve => child.once('close', code => { closed = true; exitCode = code; resolve(); }));
    const reject = (error: Error) => {
      if (pending) { clearTimeout(pending.timer); const current = pending; pending = undefined; current.reject(error); }
    };
    const fail = (error: Error) => { failure ??= error; reject(failure); };
    child.stderr.on('data', (bytes: Buffer) => { stderr = (stderr + bytes.toString()).slice(-1000); });
    child.on('error', error => fail(new Error(`无法启动自动滚动辅助程序：${error.message}`)));
    child.stdin.on('error', error => { if (!intentional) fail(new Error(`自动滚动通信失败：${error.message}`)); });
    child.on('close', code => {
      if (!intentional) fail(new Error(`自动滚动辅助程序已退出（${code}）${stderr}`));
    });
    const request = (type: 'ready' | 'step') => new Promise<void>((resolve, rejectRequest) => {
      if (failure) { rejectRequest(failure); return; }
      if (pending) { rejectRequest(new Error('已有自动滚动请求正在进行')); return; }
      pending = { type, resolve, reject: rejectRequest, timer: setTimeout(() => fail(new Error('自动滚动辅助程序响应超时')), type === 'ready' ? 15000 : 3000) };
      if (type === 'step') child.stdin.write('step\n');
    });
    const parse = (line: string) => {
      if (failure || intentional) return;
      try {
        if (line.length > 2000) throw new Error('自动滚动消息过长');
        const value: unknown = JSON.parse(line);
        if (!value || typeof value !== 'object' || !('type' in value)) throw new Error('无效的自动滚动消息');
        if (value.type === 'error' && 'error' in value && typeof value.error === 'string') throw new Error(value.error);
        if (!pending || value.type !== pending.type) throw new Error('自动滚动响应顺序无效');
        if (value.type === 'ready') ready = true;
        clearTimeout(pending.timer); const current = pending; pending = undefined; current.resolve();
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    };
    child.stdout.on('data', (bytes: Buffer) => {
      if (failure || intentional) return;
      try {
        outputBytes += bytes.length;
        if (outputBytes > 256 * 1024) throw new Error('自动滚动消息过多');
        buffered += decoder.write(bytes);
        let end: number;
        while ((end = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
          parse(line);
          if (failure) return;
        }
        if (buffered.length > 2000) throw new Error('自动滚动消息过长');
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    this.stepCurrent = async () => {
      try { await request('step'); }
      catch (error) {
        try { await this.stop(); }
        catch (cleanup) { throw new Error(`${error instanceof Error ? error.message : String(error)}\n${cleanup instanceof Error ? cleanup.message : String(cleanup)}`); }
        throw error;
      }
    };
    this.stopCurrent = async () => {
      intentional = true;
      reject(new Error('自动滚动已停止或取消'));
      if (!closed && !child.stdin.destroyed) child.stdin.end('stop\n');
      let forced = false;
      const timer = setTimeout(() => { if (!closed) { forced = true; child.kill('SIGTERM'); } }, 2000);
      await exited; clearTimeout(timer);
      if (forced) throw new Error('自动滚动辅助程序未正常响应，已强制停止；鼠标位置可能未恢复');
      if (ready && exitCode !== 0) throw new Error(`自动滚动辅助程序停止失败（${exitCode}）${stderr}`);
    };
    try { await request('ready'); if (failure) throw failure; }
    catch (error) { await this.stop(); throw error; }
  }
  async step(): Promise<void> {
    if (!this.stepCurrent || this.stopping) throw new Error('自动滚动任务未开启或正在停止');
    await this.stepCurrent();
  }
  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const stop = this.stopCurrent;
    this.stopCurrent = undefined; this.stepCurrent = undefined;
    if (!stop) return;
    const stopping = stop();
    this.stopping = stopping;
    try { await stopping; }
    finally { if (this.stopping === stopping) this.stopping = undefined; }
  }
}
