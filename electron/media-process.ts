import { spawn } from 'node:child_process';

export interface MediaProcessControl {
  cancelled: () => boolean;
  terminate: (terminate: (() => void) | undefined) => void;
}
export function runMediaProcess(binary: string, args: string[], control: MediaProcessControl, options: { input?: string; consume?: (data: Buffer) => void; cwd?: string; seconds?: number; progress?: (fraction: number) => void; timeout?: number } = {}): Promise<string> {
  return new Promise((accept, reject) => {
    const child = spawn(binary, args, { cwd: options.cwd, stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let streamError: Error | undefined;
    let errors = '', lines = '', output = '', timedOut = false, overflow = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      child.kill('SIGTERM');
      escalation ??= setTimeout(() => child.kill('SIGKILL'), 3000);
    };
    control.terminate(terminate);
    const timer = setTimeout(() => { timedOut = true;terminate(); }, options.timeout ?? 60 * 60 * 1000);
    child.stdout!.on('data', (data: Buffer) => {
      if (options.consume) {
        if (streamError) return;
        try { options.consume(data); }
        catch (error) { streamError = error instanceof Error ? error : Error(String(error)); terminate(); }
        return;
      }
      if (options.seconds === undefined) {
        if (output.length + data.length > 1024 * 1024) { overflow = true;terminate();return; }
        output += data.toString();return;
      }
      lines += data.toString();
      const parts = lines.split('\n');lines = parts.pop() ?? '';
      if (lines.length > 65536) { overflow = true;terminate();return; }
      for (const line of parts) {
        if (!line.startsWith('out_time_us=')) continue;
        const time = Number(line.slice(12));
        if (Number.isFinite(time)) options.progress?.(Math.max(0, Math.min(0.99, time / 1_000_000 / options.seconds)));
      }
    });
    child.stderr!.on('data', (data: Buffer) => { errors = (errors + data.toString()).slice(-6000); });
    const clear = () => { clearTimeout(timer);clearTimeout(escalation);control.terminate(undefined); };
    child.on('error', error => { clear();reject(new Error(`转换引擎无法启动：${error.message}`)); });
    child.on('close', code => {
      clear();
      if (control.cancelled()) reject(new Error('视频转换已取消'));
      else if (timedOut) reject(new Error('视频转换或素材检查超时，已停止'));
      else if (streamError) reject(streamError);
      else if (overflow) reject(new Error('转换引擎输出超过安全上限'));
      else if (code !== 0) reject(new Error(`视频转换失败：${errors.trim() || `引擎退出码 ${code}`}`));
      else accept(output);
    });
    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => { streamError = new Error('Could not deliver local media request'); terminate(); });
      child.stdin.end(options.input, 'utf8');
    }
    if (control.cancelled()) terminate();
  });
}
