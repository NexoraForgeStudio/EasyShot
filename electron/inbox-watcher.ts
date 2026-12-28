import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { acceptsInboxFile } from '../src/shared/inbox.ts';
import type { InboxFolderKind } from '../src/shared/inbox.ts';

export interface WatchFolder { path: string; kind: InboxFolderKind }

export function uniqueWatchFolders(folders: WatchFolder[], platform = process.platform): WatchFolder[] {
  const unique = new Map<string, WatchFolder>();
  for (const folder of folders) {
    const resolved = resolve(folder.path);
    const key = platform === 'win32' ? resolved.toLowerCase() : resolved;
    const previous = unique.get(key);
    // Explicit user folders keep their source files and accept all images.
    if (!previous || folder.kind === 'folder') unique.set(key, { ...folder, path: resolved });
  }
  return [...unique.values()];
}

export class InboxWatcher {
  private watchers: FSWatcher[] = [];
  private seen = new Map<string, string>();
  private pending = new Map<string, string>();
  private attempts = new Map<string, number>();
  private debounce?: NodeJS.Timeout;
  private interval?: NodeJS.Timeout;
  private generation = 0;
  private stopped = true;
  private activeScan?: Promise<void>;
  private folders: () => WatchFolder[];
  private deliver: (folder: WatchFolder, path: string, name: string) => Promise<void>;
  private ignore: (path: string) => boolean;
  private screenshotTag: (path: string) => Promise<boolean>;
  private report: (error: unknown) => void;

  constructor(
    folders: () => WatchFolder[],
    deliver: (folder: WatchFolder, path: string, name: string) => Promise<void>,
    ignore: (path: string) => boolean,
    screenshotTag: (path: string) => Promise<boolean> = async () => false,
    report: (error: unknown) => void = error => console.error('[EasyShot:inbox-watch]', error),
  ) {
    this.folders = folders; this.deliver = deliver; this.ignore = ignore;
    this.screenshotTag = screenshotTag; this.report = report;
  }

  async start(): Promise<void> {
    this.stop();
    const generation = this.generation;
    this.stopped = false;
    await this.settled();
    if (!this.current(generation)) return;
    for (const folder of uniqueWatchFolders(this.folders())) {
      try {
        const entries = await readdir(folder.path, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || entry.name.startsWith('.')) continue;
          try {
            const info = await stat(join(folder.path, entry.name));
            if (!this.current(generation)) return;
            this.seen.set(this.key(folder.path, entry.name), this.signature(info));
          } catch { /* vanished */ }
        }
      } catch (error) {
        if (!this.missing(error)) this.report(error);
      }
      if (!this.current(generation)) return;
      try {
        const watcher = watch(folder.path, () => this.schedule(generation));
        watcher.on('error', error => this.report(error));
        this.watchers.push(watcher);
      } catch (error) {
        // The Windows screenshot directory may not exist until its first save.
        // The interval below also sees directories created after enabling.
        if (!this.missing(error)) this.report(error);
      }
    }
    if (!this.current(generation)) return;
    this.interval = setInterval(() => this.scan(generation), 1500);
    this.interval.unref();
  }

  stop(): void {
    this.stopped = true; this.generation++;
    clearTimeout(this.debounce); this.debounce = undefined;
    clearInterval(this.interval); this.interval = undefined;
    for (const watcher of this.watchers) { try { watcher.close(); } catch { /* already closed */ } }
    this.watchers = [];
    this.seen.clear(); this.pending.clear(); this.attempts.clear();
  }

  async settled(): Promise<void> { await this.activeScan; }
  private current(generation: number): boolean { return !this.stopped && generation === this.generation; }
  private key(folder: string, name: string): string { return `${folder}\0${name}`; }
  private signature(info: { mtimeMs: number; size: number }): string { return `${info.mtimeMs}:${info.size}`; }
  private missing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
  }

  private schedule(generation: number, delay = 200): void {
    if (!this.current(generation)) return;
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.scan(generation), delay);
    this.debounce.unref();
  }

  private scan(generation: number): void {
    if (!this.current(generation) || this.activeScan) return;
    const task = this.scanFolders(generation).catch(error => this.report(error));
    this.activeScan = task;
    void task.finally(() => { if (this.activeScan === task) this.activeScan = undefined; });
  }

  private async scanFolders(generation: number): Promise<void> {
    let needsConfirmation = false;
    for (const folder of uniqueWatchFolders(this.folders())) {
      if (!this.current(generation)) return;
      let entries;
      try { entries = await readdir(folder.path, { withFileTypes: true }); }
      catch (error) { if (!this.missing(error)) this.report(error); continue; }
      for (const entry of entries) {
        if (!this.current(generation)) return;
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const path = join(folder.path, entry.name);
        let info;
        try { info = await stat(path); } catch { continue; }
        if (!this.current(generation)) return;
        if (!info.isFile() || !info.size) continue;
        const key = this.key(folder.path, entry.name), signature = this.signature(info);
        if (this.seen.get(key) === signature) continue;
        if (info.size > 50 * 1024 * 1024 || this.ignore(path)) {
          this.seen.set(key, signature); this.pending.delete(key); continue;
        }
        if (this.pending.get(key) !== signature || Date.now() - info.mtimeMs < 300) {
          this.pending.set(key, signature); needsConfirmation = true; continue;
        }
        if (!acceptsInboxFile(folder.kind, entry.name, folder.kind === 'desktop' ? await this.screenshotTag(path) : true)) {
          this.seen.set(key, signature); this.pending.delete(key); continue;
        }
        if (!this.current(generation)) return;
        try {
          await this.deliver(folder, path, entry.name);
          if (!this.current(generation)) return;
          this.seen.set(key, signature); this.pending.delete(key); this.attempts.delete(key);
        } catch (error) {
          if (!this.current(generation)) return;
          const attempts = (this.attempts.get(key) ?? 0) + 1;
          this.attempts.set(key, attempts);
          if (attempts >= 5) { this.seen.set(key, signature); this.pending.delete(key); this.report(error); }
        }
      }
    }
    if (needsConfirmation) this.schedule(generation, 350);
  }
}
