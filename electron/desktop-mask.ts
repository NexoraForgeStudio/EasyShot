import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export class DesktopMask {
  private binary: string;
  private prefixArgs: readonly string[];
  private stopCurrent?: () => Promise<void>;
  private stopping?: Promise<void>;
  constructor(binary: string, prefixArgs: readonly string[] = []) { this.binary = binary; this.prefixArgs = [...prefixArgs]; }

  async capture<T>(take: () => Promise<T>): Promise<T> {
    if (this.stopCurrent || this.stopping) throw new Error('已有桌面遮蔽截图正在进行');
    const child = spawn(this.binary, [...this.prefixArgs, '--mask-desktop'], { windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    let intentional = false, closed = false, ready = false, stderr = '';
    let resolveReady!: () => void, rejectReady!: (error: Error) => void, rejectFailure!: (error: Error) => void;
    const startup = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const failure = new Promise<never>((_resolve, reject) => { rejectFailure = reject; });
    const exited = new Promise<void>(resolve => child.once('close', () => { closed = true; resolve(); }));
    const fail = (error: Error) => { rejectReady(error); rejectFailure(error); };
    child.stderr.on('data', bytes => { stderr = (stderr + bytes.toString()).slice(-1000); });
    child.on('error', error => fail(new Error(`无法启动桌面遮蔽：${error.message}`)));
    child.stdin.on('error', error => { if (!intentional) fail(new Error(`桌面遮蔽通信失败：${error.message}`)); });
    child.on('close', code => { lines.close(); if (!intentional) fail(new Error(`桌面遮蔽辅助程序已退出（${code}）${stderr}`)); });
    lines.on('line', line => {
      try {
        if (line.length > 2000) throw new Error('桌面遮蔽消息过长');
        const message: unknown = JSON.parse(line);
        if (!message || typeof message !== 'object' || !('type' in message)) throw new Error('无效的桌面遮蔽消息');
        if (message.type === 'error' && 'error' in message && typeof message.error === 'string') throw new Error(message.error);
        if (message.type !== 'ready' || ready) throw new Error('桌面遮蔽响应顺序无效');
        ready = true; resolveReady();
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    this.stopCurrent = async () => {
      intentional = true; fail(new Error('桌面遮蔽已停止或取消'));
      if (!closed && !child.stdin.destroyed) child.stdin.end('stop\n');
      const terminate = setTimeout(() => { if (!closed) child.kill('SIGTERM'); }, 500);
      const force = setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 2000);
      await exited; clearTimeout(terminate); clearTimeout(force);
    };
    const timeout = setTimeout(() => fail(new Error('桌面遮蔽截图超过 9 秒，已取消并恢复桌面')), 9000);
    try { return await Promise.race([startup.then(take), failure]); }
    finally { clearTimeout(timeout); await this.stop(); }
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const stop = this.stopCurrent; this.stopCurrent = undefined;
    if (!stop) return;
    this.stopping = stop();
    try { await this.stopping; } finally { this.stopping = undefined; }
  }
}
