import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, opendir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { clipboard, nativeImage } from 'electron';
import type { NativeImage } from 'electron';
import {
  baseName, clipboardByteLimit, clipboardImageEligible, clipboardPixelLimit,
  defaultInboxPreferences, inboxCaptureName, isScreenshotTag, parseInboxPreferences,
} from '../src/shared/inbox.js';
import type { InboxPreferences, InboxSystemStatus } from '../src/shared/model.js';
import { InboxWatcher } from './inbox-watcher.js';
import type { WatchFolder } from './inbox-watcher.js';
import { parseWindowsScreenshotFolder } from './windows-screenshot-folder.js';
import { writeAtomic } from './atomic-file.js';
import { t } from '../src/shared/messages/index.ts';

const exec = promisify(execFile);
const domain = 'com.apple.screencapture';
const preferenceKeys = ['location', 'location-screenshot', 'target', 'target-screenshot', 'show-thumbnail'] as const;
const maxFilePixels = 200_000_000;
const writeMemory = 10_000;

interface SystemBackup {
  version: 1;
  domain: string;
  folder: string;
  previous: Record<string, string | number | boolean>;
}

function run(command: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolvePromise(stdout) : reject(new Error(`${command} 失败（${code ?? '未知'}）：${stderr.trim()}`)));
    child.stdin.end(input ?? '');
  });
}

async function screenshotTag(path: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  try {
    const { stdout } = await exec('xattr', ['-px', 'com.apple.metadata:kMDItemIsScreenCapture', path]);
    return isScreenshotTag(stdout);
  } catch { return false; }
}

class InboxPreferenceStore {
  private path: string;
  constructor(root: string) { this.path = join(root, 'inbox.json'); }
  async load(): Promise<InboxPreferences> {
    let text: string;
    try { text = await readFile(this.path, 'utf8'); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return defaultInboxPreferences();
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error('收件箱设置损坏，请备份后修复 inbox.json'); }
    if (!value || typeof value !== 'object' || !('preferences' in value)) throw new Error('收件箱设置格式无效');
    return parseInboxPreferences(value.preferences);
  }
  async save(preferences: InboxPreferences): Promise<void> {
    await writeAtomic(this.path, JSON.stringify({ version: 1, preferences }));
  }
}

class SystemCaptureSettings {
  private backupPath: string;
  constructor(root: string) { this.backupPath = join(root, 'inbox-system-backup.json'); }

  private async readDomain(): Promise<Record<string, unknown>> {
    try {
      const plist = await run('defaults', ['export', domain, '-']);
      if (!plist.trim()) return {};
      const json = await run('plutil', ['-convert', 'json', '-o', '-', '--', '-'], plist);
      const parsed: unknown = JSON.parse(json || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch { return {}; }
  }

  private async loadBackup(): Promise<SystemBackup | undefined> {
    try {
      const value: unknown = JSON.parse(await readFile(this.backupPath, 'utf8'));
      if (!value || typeof value !== 'object' || !('previous' in value) || !value.previous || typeof value.previous !== 'object') throw new Error('收件箱系统设置备份格式无效');
      return value as SystemBackup;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      console.error('[EasyShot:inbox-system-backup]', error);
      return undefined;
    }
  }

  private async writeKey(key: string, value: string | number | boolean): Promise<void> {
    const args = ['write', domain, key];
    if (typeof value === 'boolean') args.push('-bool', value ? 'true' : 'false');
    else if (typeof value === 'number') args.push(Number.isInteger(value) ? '-int' : '-float', String(value));
    else args.push(value);
    await run('defaults', args);
  }

  private async saveBackup(current: Record<string, unknown>, folder: string): Promise<void> {
    const previous: SystemBackup['previous'] = {};
    for (const key of preferenceKeys) {
      const value = current[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') previous[key] = value;
    }
    await writeAtomic(this.backupPath, JSON.stringify({ version: 1, domain, folder, previous } satisfies SystemBackup));
  }

  async apply(folder: string): Promise<void> {
    if (process.platform !== 'darwin') return;
    const current = await this.readDomain();
    // Only remember values that are not ours, or a second launch would save our own takeover as the thing to restore.
    if (current.location !== folder || current.target !== 'file') await this.saveBackup(current, folder);
    await this.writeKey('location', folder);
    await this.writeKey('location-screenshot', folder);
    await this.writeKey('target', 'file');
    await this.writeKey('target-screenshot', 'file');
    await this.writeKey('show-thumbnail', false);
  }

  async restore(): Promise<void> {
    if (process.platform !== 'darwin') return;
    const backup = await this.loadBackup();
    if (!backup) return;
    for (const key of preferenceKeys) {
      try {
        if (backup.previous[key] === undefined) await run('defaults', ['delete', domain, key]);
        else await this.writeKey(key, backup.previous[key]);
      } catch (error) {
        console.error('[EasyShot:inbox-system-restore]', key, error);
      }
    }
    await rm(this.backupPath, { force: true });
  }

  reconcile(enabled: boolean, folder: string): Promise<void> {
    return enabled ? this.apply(folder) : this.restore();
  }
}

interface ClipboardImage { image: NativeImage; png: Buffer; hash: string }

class ClipboardWatcher {
  private timer?: NodeJS.Timeout;
  private priming = true;
  private lastHash = '';
  private skipUntil = 0;
  private suppressUntil = 0;
  private suppressed = new Set<string>();
  private reported = false;
  constructor(private deliver: (png: Buffer, name: string) => Promise<void>) {}

  start(): void {
    if (this.timer) return;
    // Whatever is already on the clipboard when watching starts is old news; only later copies count.
    this.priming = true;
    void this.read().then(value => { this.lastHash = value?.hash ?? ''; })
      .catch(error => console.error('[EasyShot:inbox-clipboard]', error))
      .finally(() => { this.priming = false; });
    this.timer = setInterval(() => void this.poll(), 600);
    this.timer.unref();
  }

  stop(): void { clearInterval(this.timer); this.timer = undefined; }

  markCopy(png: Buffer): void {
    const hash = createHash('sha256').update(png).digest('hex');
    this.suppressed.add(hash);
    this.lastHash = hash;
    this.skipUntil = Date.now() + 2500;
    this.suppressUntil = Date.now() + 1200;
    setTimeout(() => this.suppressed.delete(hash), 5000).unref();
  }

  private async read(): Promise<ClipboardImage | undefined> {
    const items = await clipboard.read();
    const formats = items.flatMap(item => item.types);
    if (!clipboardImageEligible(formats)) return undefined;
    for (const item of items) for (const type of item.types) {
      if (!/^image\//i.test(type) && !/osclipboard;format="public\.(?:tiff|png|jpeg)"/i.test(type)) continue;
      try {
        const blob = await item.getType(type);
        if (!(blob instanceof Blob)) continue;
        const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
        if (image.isEmpty()) continue;
        const png = image.toPNG();
        if (!png.length) continue;
        return { image, png, hash: createHash('sha256').update(png).digest('hex') };
      } catch { /* this representation is unreadable; try the next one */ }
    }
    return undefined;
  }

  private async poll(): Promise<void> {
    if (this.priming) return;
    try {
      const value = await this.read();
      if (!value) return;
      if (value.hash === this.lastHash) return;
      this.lastHash = value.hash;
      if (Date.now() < this.suppressUntil || this.suppressed.has(value.hash)) return;
      // Our own copy, possibly re-encoded by the system; it must not come back as new.
      if (Date.now() < this.skipUntil) return;
      const size = value.image.getSize();
      if (value.png.length > clipboardByteLimit || size.width * size.height > clipboardPixelLimit) {
        if (!this.reported) { this.reported = true; console.error('[EasyShot:inbox-clipboard]', t('剪贴板图片超过 64 MB 或 8000 万像素，已跳过')); }
        return;
      }
      await this.deliver(value.png, inboxCaptureName(t('剪贴板图片'), new Date()));
    } catch (error) { console.error('[EasyShot:inbox-clipboard]', error); }
  }
}

export interface InboxOptions {
  root: string;
  desktop: string;
  systemScreenshotFolder?: () => Promise<string>;
  ingest: (png: Buffer, name: string) => Promise<void>;
  onChange?: (preferences: InboxPreferences) => void;
}

export class Inbox {
  readonly folder: string;
  private store: InboxPreferenceStore;
  private systemCapture: SystemCaptureSettings;
  private preferences = defaultInboxPreferences();
  private watcher: InboxWatcher;
  private clipboardWatcher: ClipboardWatcher;
  private writes = new Map<string, number>();
  private recent = new Map<string, number>();
  private windowsFolder?: string;
  private systemWarning?: string;
  private options: InboxOptions;
  private preferenceUpdate: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: InboxOptions) {
    this.options = options;
    this.folder = join(options.root, 'inbox');
    this.store = new InboxPreferenceStore(options.root);
    this.systemCapture = new SystemCaptureSettings(options.root);
    this.watcher = new InboxWatcher(() => this.watchFolders(), (folder, path, name) => this.importFile(folder, path, name), path => this.isOwnWrite(path), screenshotTag);
    this.clipboardWatcher = new ClipboardWatcher((png, name) => this.deliver(png, name));
  }

  get current(): InboxPreferences { return { ...this.preferences, folders: [...this.preferences.folders] }; }

  async systemStatus(): Promise<InboxSystemStatus> {
    const mode = process.platform === 'darwin' ? 'mac-takeover'
      : process.platform === 'win32' ? 'windows-folder' : 'unsupported';
    if (mode === 'unsupported') return { mode, supported: false, exists: false };
    try {
      const folder = mode === 'mac-takeover' ? this.folder
        : this.preferences.systemCapture && this.windowsFolder ? this.windowsFolder : await this.readWindowsFolder();
      let exists = false;
      try {
        const info = await stat(folder);
        if (!info.isDirectory()) throw new Error('系统截图保存位置不是文件夹，请手动添加截图保存文件夹');
        await (await opendir(folder)).close();
        exists = true;
      }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      return { mode, supported: true, folder, exists, ...(this.systemWarning ? { warning: this.systemWarning } : {}) };
    } catch (error) {
      return { mode, supported: false, exists: false, warning: error instanceof Error ? error.message : String(error) };
    }
  }

  private async readWindowsFolder(): Promise<string> {
    if (!this.options.systemScreenshotFolder) throw new Error('无法读取 Windows 系统截图目录，请手动添加截图保存文件夹');
    return parseWindowsScreenshotFolder({ path: await this.options.systemScreenshotFolder() });
  }

  private async validatedWindowsFolder(): Promise<string> {
    const folder = await this.readWindowsFolder();
    try {
      if (!(await stat(folder)).isDirectory()) throw new Error('系统截图保存位置不是文件夹');
      await (await opendir(folder)).close();
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    return folder;
  }

  async initialize(): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    this.preferences = await this.store.load();
    if (process.platform !== 'darwin') this.preferences.watchDesktop = false;
    if (process.platform === 'win32' && this.preferences.systemCapture) {
      try { this.windowsFolder = await this.validatedWindowsFolder(); }
      catch (error) { this.systemWarning = error instanceof Error ? error.message : String(error); console.error('[EasyShot:inbox-system-folder]', error); }
    }
    await this.systemCapture.reconcile(this.preferences.systemCapture, this.folder);
    await this.watcher.start();
    if (this.preferences.clipboard) this.clipboardWatcher.start();
  }

  setPreferences(value: unknown): Promise<InboxPreferences> {
    const update = this.preferenceUpdate.then(() => this.applyPreferences(value));
    this.preferenceUpdate = update.then(() => undefined, () => undefined);
    return update;
  }

  private async applyPreferences(value: unknown): Promise<InboxPreferences> {
    if (this.disposed) throw new Error('收件箱已停止');
    const next = parseInboxPreferences(value);
    if (process.platform !== 'darwin' && next.watchDesktop) throw new Error('当前系统不支持桌面截图标记，请添加截图保存文件夹');
    let windowsFolder = this.windowsFolder;
    if (next.systemCapture) {
      if (process.platform === 'win32') windowsFolder = await this.validatedWindowsFolder();
      else if (process.platform !== 'darwin') throw new Error('当前系统不支持系统截图自动接收');
    }
    await this.systemCapture.reconcile(next.systemCapture, this.folder);
    if (this.disposed) throw new Error('收件箱已停止');
    const restart = next.systemCapture !== this.preferences.systemCapture || next.watchDesktop !== this.preferences.watchDesktop
      || JSON.stringify(next.folders) !== JSON.stringify(this.preferences.folders) || windowsFolder !== this.windowsFolder
      || Boolean(next.systemCapture && this.systemWarning);
    if (restart) { this.watcher.stop(); await this.watcher.settled(); }
    try { await this.store.save(next); }
    catch (error) {
      if (restart && !this.disposed) await this.watcher.start();
      throw error;
    }
    this.preferences = next;
    this.windowsFolder = windowsFolder;
    this.systemWarning = undefined;
    if (this.disposed) return this.current;
    if (restart) await this.watcher.start();
    if (next.clipboard) this.clipboardWatcher.start(); else this.clipboardWatcher.stop();
    this.options.onChange?.(this.current);
    return this.current;
  }

  markOwnCopy(png: Buffer): void { this.clipboardWatcher.markCopy(png); }

  markOwnWrite(path: string): void {
    const now = Date.now();
    for (const [key, expires] of this.writes) if (expires <= now) this.writes.delete(key);
    this.writes.set(this.writeKey(path), now + writeMemory);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.preferenceUpdate;
    this.watcher.stop();
    this.clipboardWatcher.stop();
    await this.watcher.settled();
    await this.systemCapture.restore();
  }

  private watchFolders(): WatchFolder[] {
    const folders: WatchFolder[] = [];
    if (this.preferences.systemCapture) {
      if (process.platform === 'darwin') folders.push({ path: this.folder, kind: 'inbox' });
      else if (process.platform === 'win32' && this.windowsFolder && !this.systemWarning) folders.push({ path: this.windowsFolder, kind: 'system' });
    }
    if (process.platform === 'darwin' && this.preferences.watchDesktop && this.options.desktop) folders.push({ path: this.options.desktop, kind: 'desktop' });
    for (const path of this.preferences.folders) folders.push({ path, kind: 'folder' });
    return folders;
  }

  private isOwnWrite(path: string): boolean {
    const key = this.writeKey(path);
    const expires = this.writes.get(key);
    if (expires === undefined) return false;
    if (expires <= Date.now()) { this.writes.delete(key); return false; }
    return true;
  }

  private writeKey(path: string): string {
    const key = resolve(path);
    return process.platform === 'win32' ? key.toLowerCase() : key;
  }

  private async importFile(folder: WatchFolder, path: string, name: string): Promise<void> {
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) throw new Error(`无法读取图片：${name}`);
    const size = image.getSize();
    if (size.width * size.height > maxFilePixels) {
      console.error('[EasyShot:inbox-import]', path, t('图片超过 8000 万像素，已跳过'));
      return;
    }
    await this.deliver(image.toPNG(), baseName(name));
    // The inbox is ours: the history copy replaces the file. Anywhere else the file stays.
    if (folder.kind === 'inbox') await rm(path, { force: true });
  }

  private async deliver(png: Buffer, name: string): Promise<void> {
    const hash = createHash('sha256').update(png).digest('hex'), now = Date.now();
    for (const [key, expires] of this.recent) if (expires <= now) this.recent.delete(key);
    if ((this.recent.get(hash) ?? 0) > now) return;
    this.recent.set(hash, now + 5000);
    try { await this.options.ingest(png, name); }
    catch (error) { this.recent.delete(hash); throw error; }
  }
}
