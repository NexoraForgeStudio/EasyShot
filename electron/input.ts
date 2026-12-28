import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseRecordingInput } from '../src/shared/recording-effects.ts';
import type { RecordingInput } from '../src/shared/model.js';

export class InputCapture {
  private stopChild?: () => void;
  private binary: string;
  private prefixArgs: readonly string[];
  constructor(binary: string, prefixArgs: readonly string[] = []) { this.binary = binary; this.prefixArgs = [...prefixArgs]; }
  stop(): void { this.stopChild?.(); this.stopChild = undefined; }
  start(kind: 'screen' | 'window', id: string, emit: (event: RecordingInput) => void): Promise<void> {
    if (this.stopChild) return Promise.reject(new Error('输入监控已经开启'));
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, [...this.prefixArgs, kind,id], { stdio: ['ignore','pipe','pipe'], windowsHide: true });
      let ready = false, intentional = false, errors = '';
      const timer = setTimeout(() => fail(new Error('输入监控启动超时，请确认系统授权后重试')), 15000);
      const lines = createInterface({ input: child.stdout });
      const stop = () => {
        intentional = true; clearTimeout(timer); lines.close(); child.kill('SIGTERM');
        if (!ready) reject(new Error('输入监控启动已取消'));
      };
      this.stopChild = stop;
      const fail = (error: Error) => {
        if (ready) emit({ type:'error', error:error.message }); else reject(error);
        if (this.stopChild === stop) this.stopChild = undefined;
        stop();
      };
      child.stderr.on('data', (bytes: Buffer) => { errors = (errors + bytes.toString()).slice(-1000); });
      lines.on('line', line => {
        try {
          if (line.length > 2000) throw new Error('输入监控消息过长');
          const value: unknown = JSON.parse(line);
          if (value && typeof value === 'object' && 'type' in value && value.type === 'ready') {
            ready = true; clearTimeout(timer); resolve(); return;
          }
          const event = parseRecordingInput(value);
          if (event.type === 'error') throw new Error(event.error);
          if (ready) emit(event);
        } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      });
      child.on('error', error => fail(new Error(`无法启动本地输入辅助程序：${error.message}`)));
      child.on('exit', code => { if (!intentional) fail(new Error(`输入监控已退出（${code}）${errors}`)); });
    });
  }
}
