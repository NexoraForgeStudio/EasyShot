import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, readFile, writeFile, rename, readdir, lstat, unlink, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseQuickAccessPreferences } from '../src/shared/quick-access.ts';
import type { QuickAccessPreferences } from '../src/shared/model.js';

const lifetime = 24 * 60 * 60 * 1000;
const maxBytes = 50 * 1024 * 1024;
const maxRecordingBytes = 1024 * 1024 * 1024;
const recordingName = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webm$/;
// One drag is one folder: the drop target reads the file names, so they carry what the library shows
// instead of the content hash the single-image path uses.
const maxDraggedFiles = 40;
const dragNameChars = 80;

function dragFileName(raw: string): string {
  const trimmed = raw.replace(/\.(png|jpe?g)$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[.\s]+/, '').trim().slice(0, dragNameChars).trim();
  return `${trimmed || 'screenshot'}.png`;
}

export class QuickAccessStore {
  private root: string;
  private active = false;
  private recordingActive = false;
  private currentPreferences = parseQuickAccessPreferences(undefined);
  private pending: Promise<unknown> = Promise.resolve();
  constructor(root: string) { this.root = root; }
  get enabled(): boolean { return this.active; }
  get recordingEnabled(): boolean { return this.recordingActive; }
  get preferences(): QuickAccessPreferences { return { ...this.currentPreferences }; }

  async initialize(): Promise<void> {
    await mkdir(join(this.root, 'drag'), { recursive: true, mode: 0o700 });
    let text: string;
    try { text = await readFile(join(this.root, 'settings.json'), 'utf8'); }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      // A fresh install shows its captures in the bottom-right panel straight away, matching the
      // after-capture default. Explicitly turning it off writes settings.json and stays off.
      this.active = true; this.recordingActive = false;
      this.currentPreferences = parseQuickAccessPreferences(undefined);
      await this.writeAtomic(join(this.root, 'settings.json'), JSON.stringify({ enabled: true, recordingEnabled: false, preferences: this.currentPreferences }));
      await this.cleanup(new Set()); await this.cleanup(new Set(), true); this.pruneDragBatches(new Set()); return;
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error('快捷浮窗设置损坏，请备份后修复 settings.json'); }
    if (!value || typeof value !== 'object' || !('enabled' in value) || typeof value.enabled !== 'boolean') throw new Error('快捷浮窗设置格式无效');
    if ('recordingEnabled' in value && typeof value.recordingEnabled !== 'boolean') throw new Error('录屏快捷浮窗设置格式无效');
    const preferences = parseQuickAccessPreferences('preferences' in value ? value.preferences : undefined);
    this.active = value.enabled;
    this.recordingActive = 'recordingEnabled' in value && value.recordingEnabled === true;
    this.currentPreferences = preferences;
    await this.cleanup(new Set());
    await this.cleanup(new Set(), true);
    this.pruneDragBatches(new Set());
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  setEnabled(enabled: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.writeAtomic(join(this.root, 'settings.json'), JSON.stringify({ enabled, recordingEnabled: this.recordingActive, preferences: this.currentPreferences }));
      this.active = enabled;
    });
  }

  setRecordingEnabled(enabled: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.writeAtomic(join(this.root, 'settings.json'), JSON.stringify({ enabled: this.active, recordingEnabled: enabled, preferences: this.currentPreferences }));
      this.recordingActive = enabled;
    });
  }

  setPreferences(value: unknown): Promise<QuickAccessPreferences> {
    return this.serialize(async () => {
      if (value === undefined) throw new Error('快捷浮窗偏好缺失');
      const preferences = parseQuickAccessPreferences(value);
      await this.writeAtomic(join(this.root, 'settings.json'), JSON.stringify({ enabled: this.active, recordingEnabled: this.recordingActive, preferences }));
      this.currentPreferences = preferences;
      return this.preferences;
    });
  }

  private async writeAtomic(path: string, bytes: string | Buffer): Promise<void> {
    const temporary = join(dirname(path), `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }

  private path(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('无效的拖放图片标识');
    return join(this.root, 'drag', `${id}.png`);
  }

  private async cleanup(protectedIds: ReadonlySet<string>, recording = false): Promise<{ count: number; bytes: number }> {
    const root = join(this.root, recording ? 'video-drag' : 'drag');
    await mkdir(root, { recursive: true, mode: 0o700 });
    let count = 0, bytes = 0;
    for (const name of await readdir(root)) {
      if (!(recording ? recordingName : /^[a-f0-9]{64}\.png$/).test(name) && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/.test(name)) continue;
      const file = join(root, name), info = await lstat(file);
      if (!info.isFile()) throw new Error('拖放暂存包含无效文件，请检查应用数据目录');
      if (!protectedIds.has(name.slice(0, recording && name.endsWith('.webm') ? -5 : -4)) && Date.now() - info.mtimeMs >= lifetime) await unlink(file);
      else { count++; bytes += info.size; }
    }
    return { count, bytes };
  }

  prepare(png: Buffer, protectedIds: ReadonlySet<string> = new Set()): Promise<string> {
    return this.serialize(async () => {
      if (!png.length) throw new Error('无效的拖放图片');
      if (png.length > maxBytes) throw new Error('拖放图片超过 50 MB，请缩小后重试');
      const id = createHash('sha256').update(png).digest('hex');
      const usage = await this.cleanup(new Set([...protectedIds, id]));
      try {
        const info = await lstat(this.path(id));
        if (!info.isFile()) throw new Error('拖放图片不是普通文件');
        this.forDrag(id); return id;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      if (usage.count >= 128 || usage.bytes + png.length > 500 * 1024 * 1024) throw new Error('拖放暂存空间已满（128 张或 500 MB），请另存 PNG 或在过期清理后重试');
      await this.writeAtomic(this.path(id), png);
      return id;
    });
  }

  prepareSync(png: Buffer): string {
    if (!png.length) throw new Error('无效的拖放图片');
    if (png.length > maxBytes) throw new Error('拖放图片超过 50 MB，请缩小后重试');
    const id = createHash('sha256').update(png).digest('hex');
    try {
      const info = lstatSync(this.path(id));
      if (!info.isFile()) throw new Error('拖放图片不是普通文件');
      this.forDrag(id);
      return id;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    writeFileSync(this.path(id), png, { mode: 0o600, flag: 'wx' });
    return id;
  }

  forDrag(id: string): string {
    const path = this.path(id), now = new Date();
    // Refresh before handing the file to the OS, not on window dismissal or quit.
    utimesSync(path, now, now);
    return path;
  }

  private batchRoot(): string { return join(this.root, 'drag', 'batch'); }

  private uniqueFileName(name: string, used: Set<string>): string {
    if (!used.has(name)) { used.add(name); return name; }
    const stem = name.slice(0, -4);
    for (let index = 2; ; index++) {
      const candidate = `${stem} (${index}).png`;
      if (!used.has(candidate)) { used.add(candidate); return candidate; }
    }
  }

  // Drops batches the OS may still be reading: an old folder is removed only once its lifetime is up.
  private pruneDragBatches(keep: ReadonlySet<string>): void {
    let names: string[];
    try { names = readdirSync(this.batchRoot()); } catch { return; }
    for (const name of names) {
      const folder = join(this.batchRoot(), name);
      if (keep.has(folder)) continue;
      try { if (Date.now() - lstatSync(folder).mtimeMs >= lifetime) rmSync(folder, { recursive: true, force: true }); }
      catch { /* a batch the target application still holds open is retried on the next drag */ }
    }
  }

  /**
   * Copies the chosen history images into one folder and answers the paths the OS should drag, in the
   * given order. Synchronous on purpose: `startDrag` has to be called while the renderer's dragstart
   * is still on the stack, so nothing here may await.
   */
  prepareDragBatch(items: readonly { source: string; name: string }[]): string[] {
    if (!items.length) throw new Error('无效的拖拽图片数量');
    if (items.length > maxDraggedFiles) throw new Error(`一次最多拖出 ${maxDraggedFiles} 张截图，请减少选择后重试`);
    const folder = join(this.batchRoot(), randomUUID());
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const used = new Set<string>();
    const files = items.map(item => {
      // A capture deleted between the tick and the drop is reported as a bad drag, not an ENOENT.
      const info = (() => { try { return lstatSync(item.source); } catch { return undefined; } })();
      if (!info || !info.isFile() || info.size < 1 || info.size > maxBytes) throw new Error('拖拽图片无效或超过 50 MB');
      const file = join(folder, this.uniqueFileName(dragFileName(item.name), used));
      copyFileSync(item.source, file, constants.COPYFILE_EXCL);
      return file;
    });
    this.pruneDragBatches(new Set([folder]));
    return files;
  }

  read(id: string): Promise<Buffer> { return readFile(this.path(id)); }

  private recordingPath(id: string): string {
    if (!recordingName.test(`${id}.webm`)) throw new Error('无效的拖放录屏标识');
    return join(this.root, 'video-drag', `${id}.webm`);
  }

  prepareRecording(id: string, source: string, protectedIds: ReadonlySet<string> = new Set()): Promise<void> {
    return this.serialize(async () => {
      const destination = this.recordingPath(id);
      const info = await lstat(source);
      if (!info.isFile() || info.size < 5 || info.size > maxRecordingBytes) throw new Error('拖放录屏须为不超过 1 GB 的 WebM 普通文件');
      const usage = await this.cleanup(new Set([...protectedIds, id]), true);
      try { this.recordingForDrag(id); return; }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      if (usage.count >= 128 || usage.bytes + info.size > 2 * maxRecordingBytes) throw new Error('录屏拖放暂存空间已满（128 个或 2 GB），请另存 WebM 或在过期清理后重试');
      const temporary = join(dirname(destination), `${randomUUID()}.tmp`);
      try {
        await copyFile(source, temporary, constants.COPYFILE_EXCL);
        await chmod(temporary, 0o600);
        const file = await open(temporary, 'r');
        try {
          const header = Buffer.alloc(4);
          const { bytesRead } = await file.read(header, 0, 4, 0);
          if (bytesRead !== 4 || !header.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) || (await file.stat()).size !== info.size) throw new Error('无法暂存完整的 WebM 录屏');
        } finally { await file.close(); }
        await rename(temporary, destination);
      } finally { await rm(temporary, { force: true }); }
    });
  }

  recordingForDrag(id: string): string {
    const path = this.recordingPath(id), info = lstatSync(path);
    if (!info.isFile() || info.size < 5 || info.size > maxRecordingBytes) throw new Error('录屏拖放文件无效或超过 1 GB');
    const now = new Date(); utimesSync(path, now, now);
    return path;
  }
}
