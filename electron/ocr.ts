import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { OcrLanguage, OcrProgress, OcrResult, OcrTextLine } from '../src/shared/model.js';
import { parseOcrLanguages } from '../src/shared/recognition.ts';

function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('文字识别数值无效');
  return value;
}

function parseLine(value: unknown): OcrTextLine {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('文字识别行数据无效');
  const v = value as Record<string, unknown>;
  const x = finite(v.x), y = finite(v.y), width = finite(v.width), height = finite(v.height);
  const confidence = finite(v.confidence), angle = finite(v.angle);
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || confidence < 0 || confidence > 100 || Math.abs(angle) > 90)
    throw new Error('文字识别行范围或置信度无效');
  return { x, y, width, height, confidence, angle };
}

export class OcrService {
  private job?: { cancel: () => void };
  private warm?: { child: ChildProcess; promise: Promise<void> };
  private prefixArgs: readonly string[];
  private timeoutMs: number;
  constructor(prefixArgs: readonly string[] = [], timeoutMs = 180000) {
    this.prefixArgs = [...prefixArgs];
    this.timeoutMs = timeoutMs;
  }

  // Vision compiles its text models on the first recognition of a new helper signature: ~16 s for
  // any image, plus ~15 s more the first time an image actually contains text. Both stages stay
  // cached afterwards, so one synthetic text card in the background moves that wait off the first
  // real request. Failures are silent — a missing card only means the old cold path.
  prewarm(binary: string, image: Buffer, languages: OcrLanguage[] = ['eng', 'chi_sim']): Promise<void> | undefined {
    if (this.warm || this.job) return this.warm?.promise;
    let selected: OcrLanguage[];
    try { selected = parseOcrLanguages(languages); } catch { return; }
    if (!Buffer.isBuffer(image) || !image.length || image.length > 50 * 1024 * 1024) return;
    let child: ChildProcess;
    try { child = spawn(binary, [...this.prefixArgs, selected.join(',')], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }); }
    catch { return; }
    const promise = new Promise<void>(resolve => {
      const done = () => resolve();
      child.once('error', done); child.once('close', done);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(image);
    this.warm = { child, promise };
    void promise.then(() => { if (this.warm?.child === child) this.warm = undefined; });
    return promise;
  }

  async recognize(image: Buffer, binary: string, progress: (value: OcrProgress) => void, languages: OcrLanguage[] = ['eng', 'chi_sim'], layout = false): Promise<OcrResult> {
    if (this.job) throw new Error('已有文字识别任务正在进行');
    const selected = parseOcrLanguages(languages);
    if (!Buffer.isBuffer(image) || !image.length || image.length > 50 * 1024 * 1024) throw new Error('文字识别图片为空或超过 50 MiB');
    if (typeof layout !== 'boolean') throw new Error('文字识别布局选项无效');
    const child = spawn(binary, [...this.prefixArgs, selected.join(','), ...(layout ? ['layout'] : [])],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let closed = false, settled = false, result: OcrResult | undefined, errors = '', outputBytes = 0, pending = '';
    const decoder = new StringDecoder('utf8'), errorDecoder = new StringDecoder('utf8');
    let resolveJob!: (result: OcrResult) => void, rejectJob!: (error: Error) => void;
    const task = new Promise<OcrResult>((resolve, reject) => { resolveJob = resolve; rejectJob = reject; });
    // A synchronous cancel before the caller awaits must still have a rejection handler.
    task.catch(() => {});
    const fail = (error: Error) => {
      if (settled) return;
      settled = true; rejectJob(error);
      if (!closed) child.kill('SIGTERM');
    };
    const cancel = () => fail(new Error('文字识别已取消'));
    this.job = { cancel };
    const timer = setTimeout(() => fail(new Error('文字识别超过 3 分钟，请裁剪或缩小图片后重试')), this.timeoutMs);
    const parse = (line: string) => {
      if (settled || !line.trim()) return;
      if (line.length > 10_000_000) throw new Error('识别结果超出长度限制');
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('文字识别消息无效');
      const msg = value as Record<string, unknown>;
      if (result) throw new Error('文字识别结果重复或顺序无效');
      if (msg.type === 'progress') {
        progress({ status: typeof msg.status === 'string' ? msg.status : 'loading', progress: 0 });
      } else if (msg.type === 'result') {
        if (typeof msg.text !== 'string') throw new Error('文字识别文本无效');
        const confidence = finite(msg.confidence);
        if (confidence < 0 || confidence > 100) throw new Error('文字识别置信度无效');
        const parsed: OcrResult = { text: msg.text, confidence };
        if (layout) {
          if (!Array.isArray(msg.lines) || msg.lines.length > 10000) throw new Error('文字识别行列表无效');
          parsed.lines = msg.lines.map(parseLine);
        }
        result = parsed;
      } else if (msg.type === 'error' && typeof msg.message === 'string') {
        throw new Error(msg.message);
      } else { throw new Error('文字识别消息无效'); }
    };
    child.stdout.on('data', (bytes: Buffer) => {
      if (settled) return;
      try {
        outputBytes += bytes.length;
        if (outputBytes > 12 * 1024 * 1024) throw new Error('识别结果超出长度限制');
        pending += decoder.write(bytes);
        let index: number;
        while ((index = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, index); pending = pending.slice(index + 1); parse(line);
        }
        if (pending.length > 10_000_000) throw new Error('识别结果超出长度限制');
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    child.stderr.on('data', (bytes: Buffer) => { errors = (errors + errorDecoder.write(bytes)).slice(-1000); });
    child.on('error', error => fail(new Error(`无法启动文字识别引擎：${error.message}`)));
    child.stdin.on('error', error => fail(new Error(`文字识别通信失败：${error.message}`)));
    const exited = new Promise<void>(resolve => child.once('close', code => {
      closed = true;
      try {
        if (!settled) {
          pending += decoder.end(); parse(pending);
          if (code !== 0 || !result) throw new Error(`文字识别引擎已退出（${code ?? '?'}）${errors ? `：${errors}` : ''}`);
          settled = true; resolveJob(result);
        }
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      resolve();
    }));
    child.stdin.end(image);
    try { return await task; }
    finally {
      clearTimeout(timer);
      if (!closed) child.kill('SIGTERM');
      const force = setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 2000);
      await exited; clearTimeout(force);
      if (this.job?.cancel === cancel) this.job = undefined;
    }
  }

  cancel(): void { this.job?.cancel(); }

  dispose(): void {
    this.cancel();
    const warm = this.warm; this.warm = undefined;
    try { warm?.child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}
