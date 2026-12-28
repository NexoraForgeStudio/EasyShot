import { randomUUID } from 'node:crypto';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobContext {
  signal: AbortSignal;
  progress: (fraction: number, message?: string) => void;
}

export interface JobRecord {
  id: string;
  tool: string;
  status: JobStatus;
  progress: number;
  message?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: string;
}

interface JobEntry extends JobRecord {
  argsFingerprint: string;
  controller: AbortController;
  work?: (context: JobContext) => unknown | Promise<unknown>;
}

export interface EnqueueOptions {
  tool: string;
  args: unknown;
  key?: string;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export class JobManager {
  private readonly jobs = new Map<string, JobEntry>();
  private readonly idempotency = new Map<string, { id: string; fingerprint: string }>();
  private readonly maxJobs: number;
  private closed = false;

  constructor(options: { maxJobs?: number } = {}) {
    this.maxJobs = Math.max(1, Math.floor(options.maxJobs ?? 200));
  }

  enqueue(options: EnqueueOptions, work: (context: JobContext) => unknown | Promise<unknown>): { jobId: string } {
    if (this.closed) throw new Error('Job manager is closed');
    const fingerprint = stable(options.args);
    const idempotencyKey = options.key ? `${options.tool}:${options.key}` : undefined;
    if (idempotencyKey) {
      const existing = this.idempotency.get(idempotencyKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Idempotency key was already used with different arguments');
        return { jobId: existing.id };
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const entry: JobEntry = {
      id, tool: options.tool, status: 'queued', progress: 0, createdAt: now,
      argsFingerprint: fingerprint, controller: new AbortController(), work,
    };
    this.jobs.set(id, entry);
    if (idempotencyKey) this.idempotency.set(idempotencyKey, { id, fingerprint });
    setImmediate(() => { void this.run(entry); });
    this.prune();
    return { jobId: id };
  }

  get(id: string): JobRecord | undefined {
    const entry = this.jobs.get(id);
    if (!entry) return undefined;
    const { argsFingerprint: _argsFingerprint, controller: _controller, work: _work, ...record } = entry;
    return record;
  }

  list(): JobRecord[] {
    return Array.from(this.jobs.keys()).reverse().map(id => this.get(id)!);
  }

  cancel(id: string): JobRecord {
    const entry = this.jobs.get(id);
    if (!entry) throw new Error('Job not found');
    if (!['queued', 'running'].includes(entry.status)) return this.get(id)!;
    entry.status = 'cancelled';
    entry.finishedAt = new Date().toISOString();
    entry.controller.abort();
    this.prune();
    return this.get(id)!;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const id of Array.from(this.jobs.keys())) {
      if (['queued', 'running'].includes(this.jobs.get(id)!.status)) this.cancel(id);
    }
  }

  private async run(entry: JobEntry): Promise<void> {
    if (entry.status !== 'queued' || this.closed) return;
    entry.status = 'running';
    entry.startedAt = new Date().toISOString();
    try {
      const value = await entry.work?.({
        signal: entry.controller.signal,
        progress: (fraction, message) => {
          if (!['queued', 'running'].includes(entry.status)) return;
          entry.progress = Math.max(0, Math.min(1, fraction));
          if (message !== undefined) entry.message = message;
        },
      });
      if (entry.status !== 'running') return;
      entry.status = 'succeeded';
      entry.progress = 1;
      entry.result = value;
    } catch (error) {
      if (entry.status !== 'running') return;
      entry.status = 'failed';
      entry.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!entry.finishedAt) entry.finishedAt = new Date().toISOString();
      entry.work = undefined;
      this.prune();
    }
  }

  private prune(): void {
    for (const [id, entry] of this.jobs) {
      if (this.jobs.size <= this.maxJobs) break;
      if (!['queued', 'running'].includes(entry.status)) {
        this.jobs.delete(id);
        for (const [key, value] of this.idempotency) if (value.id === id) this.idempotency.delete(key);
      }
    }
  }
}
