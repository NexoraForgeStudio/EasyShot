import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, lstat, unlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaptureMeta, CapturePreferences, HistoryItem, HistoryMaintenance, HistoryStorage, RetentionPreview } from '../src/shared/model.js';
import { defaultCapturePreferences, parseCapturePreferences } from '../src/shared/history.ts';
import { writeAtomic } from './atomic-file.ts';

interface HistoryState { version: 2; preferences: CapturePreferences; entries: CaptureMeta[]; pendingDeletion: string[] }
interface Snapshot { state: HistoryState; signature: string; sizes: Map<string, number> }
const maxImageBytes = 50 * 1024 * 1024;

function validId(id: string): boolean {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
}

function isCapture(value: unknown): value is CaptureMeta {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.id === 'string' && validId(entry.id)
    && typeof entry.name === 'string' && entry.name.length > 0 && entry.name.length <= 300 && typeof entry.createdAt === 'string'
    && Number.isFinite(Date.parse(entry.createdAt))
    && typeof entry.width === 'number' && Number.isInteger(entry.width) && entry.width > 0
    && typeof entry.height === 'number' && Number.isInteger(entry.height) && entry.height > 0 && entry.width * entry.height <= 80_000_000;
}

export class CaptureStore {
  private root: string;
  private pending: Promise<unknown> = Promise.resolve();
  private clock: () => number;
  private preview?: { value: CapturePreferences; result: RetentionPreview; signature: string; time: number };
  private warning?: string;

  constructor(root: string, clock: () => number = () => Date.now()) { this.root = root; this.clock = clock; }

  private now(): number {
    const value = this.clock();
    if (!Number.isFinite(value) || value < 0 || value > 8.64e15) throw new Error('历史清理时钟无效');
    return value;
  }
  private async load(): Promise<HistoryState> {
    let text: string;
    try {
      const path = join(this.root, 'index.json'), file = await lstat(path);
      if (!file.isFile()) throw new Error('历史索引必须是普通文件，不能是链接或目录');
      if (file.size > 2 * 1024 * 1024) throw new Error('历史索引超过 2 MiB');
      text = await readFile(path, 'utf8');
      if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('历史索引超过 2 MiB');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { version: 2, preferences: defaultCapturePreferences(), entries: [], pendingDeletion: [] };
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error('历史记录索引损坏，请备份应用数据目录后修复 index.json'); }
    let preferences = defaultCapturePreferences(), entries: unknown, pendingDeletion: unknown = [];
    if (Array.isArray(value)) entries = value;
    else if (value && typeof value === 'object' && 'version' in value && value.version === 2 && 'entries' in value && 'preferences' in value && 'pendingDeletion' in value) {
      entries = value.entries; pendingDeletion = value.pendingDeletion;
      try { preferences = parseCapturePreferences(value.preferences); }
      catch (error) { throw new Error(`历史偏好格式无效：${error instanceof Error ? error.message : String(error)}`); }
    } else throw new Error('历史记录索引版本或格式无效，请备份后修复 index.json');
    if (!Array.isArray(entries) || entries.length > 500 || !entries.every(isCapture)
      || new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('历史记录格式无效或存在重复标识');
    if (!Array.isArray(pendingDeletion) || pendingDeletion.length > 1000
      || !pendingDeletion.every(id => typeof id === 'string' && validId(id))
      || new Set(pendingDeletion).size !== pendingDeletion.length
      || pendingDeletion.some(id => entries.some(item => item.id === id))) throw new Error('历史待删除索引无效或包含活动记录');
    return { version: 2, preferences, entries, pendingDeletion };
  }

  private imagePath(id: string): string {
    if (!validId(id)) throw new Error('无效的截图标识');
    return join(this.root, `${id}.png`);
  }

  private async imageInfo(id: string) {
    const file = await lstat(this.imagePath(id));
    if (!file.isFile()) throw new Error('历史图片必须是普通文件，不能是链接或目录');
    if (file.size < 1 || file.size > maxImageBytes) throw new Error('历史图片无效或超过 50 MB');
    return file;
  }
  list(): Promise<CaptureMeta[]> { return this.serialize(async () => (await this.load()).entries); }
  preferences(): Promise<CapturePreferences> { return this.serialize(async () => (await this.load()).preferences); }
  status(): Promise<{ pendingCount: number; warning?: string }> {
    return this.serialize(async () => ({ pendingCount: (await this.load()).pendingDeletion.length, warning: this.warning }));
  }
  open(id: string): Promise<{ record: CaptureMeta; bytes: Buffer }> {
    return this.serialize(async () => {
      this.imagePath(id);
      const record = (await this.load()).entries.find(item => item.id === id);
      if (!record) throw new Error('截图不存在或已删除');
      await this.imageInfo(id);
      return { record, bytes: await readFile(this.imagePath(id)) };
    });
  }
  async read(id: string): Promise<Buffer> { return (await this.open(id)).bytes; }
  /** The stored PNG, for callers that hand the file itself to the OS — a multi-file drag, say. */
  imageFile(id: string): string { return this.imagePath(id); }
  history(thumbnail: (bytes: Buffer) => string): Promise<HistoryItem[]> {
    return this.serialize(async () => {
      const results: HistoryItem[] = [];
      for (const record of (await this.load()).entries) {
        await this.imageInfo(record.id);
        results.push({ ...record, thumbnail: thumbnail(await readFile(this.imagePath(record.id))) });
      }
      return results;
    });
  }
  storage(): Promise<HistoryStorage> {
    return this.serialize(async () => {
      const state = await this.load();
      let bytes = 0;
      for (const entry of state.entries) {
        try { bytes += (await this.imageInfo(entry.id)).size; }
        catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
          throw error;
        }
      }
      return { count: state.entries.length, bytes };
    });
  }
  clear(): Promise<{ removedCount: number; removedBytes: number; pendingCount: number; warning?: string }> {
    return this.serialize(async () => {
      const snapshot = await this.snapshot();
      if (!snapshot.state.entries.length) return { removedCount: 0, removedBytes: 0, ...await this.drain(snapshot.state) };
      const plan = {
        remove: snapshot.state.entries,
        bytes: snapshot.state.entries.reduce((sum, entry) => sum + snapshot.sizes.get(entry.id)!, 0),
        remainingCount: 0,
      };
      const result = await this.commit(snapshot.state, snapshot.state.preferences, plan);
      return { removedCount: result.removedCount, removedBytes: result.removedBytes, pendingCount: result.pendingCount, ...(result.warning ? { warning: result.warning } : {}) };
    });
  }
  private async writeState(state: HistoryState): Promise<void> {
    if (state.pendingDeletion.length > 1000) throw new Error('历史副本清理积压，请先修复清理错误并重试');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.root, 'index.json'), JSON.stringify(state));
  }
  private async snapshot(): Promise<Snapshot> {
    const state = await this.load(), images = [], sizes = new Map<string, number>();
    for (const entry of state.entries) {
      const file = await this.imageInfo(entry.id);
      images.push({ id: entry.id, size: file.size, mtime: file.mtimeMs, ino: file.ino, dev: file.dev });
      sizes.set(entry.id, file.size);
    }
    return { state, sizes, signature: createHash('sha256').update(JSON.stringify({ state, images })).digest('hex') };
  }
  private plan(snapshot: Snapshot, value: CapturePreferences, now: number): Omit<RetentionPreview, 'token'> {
    const { maxCount, maxAgeDays } = value.retention;
    const remove: CaptureMeta[] = []; let count = 0, bytes = 0;
    for (const item of snapshot.state.entries) {
      if ((maxAgeDays > 0 && Date.parse(item.createdAt) <= now - maxAgeDays * 86400000) || count >= maxCount) {
        remove.push(item); bytes += snapshot.sizes.get(item.id)!;
      } else count++;
    }
    return { remove, bytes, remainingCount: count };
  }
  previewPreferences(value: unknown): Promise<RetentionPreview> {
    return this.serialize(async () => {
      const next = parseCapturePreferences(value), snapshot = await this.snapshot(), now = this.now();
      const result = { ...this.plan(snapshot, next, now), token: randomUUID() };
      this.preview = { value: next, signature: snapshot.signature, result, time: now };
      return structuredClone(result);
    });
  }
  savePreferences(value: unknown, token: unknown): Promise<HistoryMaintenance> {
    return this.serialize(async () => {
      const next = parseCapturePreferences(value), preview = this.preview, now = this.now();
      if (!preview || token !== preview.result.token || now < preview.time || now - preview.time >= 5 * 60 * 1000
        || JSON.stringify(next) !== JSON.stringify(preview.value)) throw new Error('清理预览已过期或设置已变化，请重新预览后确认');
      const snapshot = await this.snapshot();
      if (snapshot.signature !== preview.signature) throw new Error('历史或图片已变化，请重新预览后确认');
      const result = await this.commit(snapshot.state, next, preview.result);
      this.preview = undefined;
      return result;
    });
  }
  private async commit(state: HistoryState, preferences: CapturePreferences, plan: Omit<RetentionPreview, 'token'>): Promise<HistoryMaintenance> {
    const removed = new Set(plan.remove.map(item => item.id));
    const next: HistoryState = { version: 2, preferences, entries: state.entries.filter(item => !removed.has(item.id)), pendingDeletion: [...new Set([...state.pendingDeletion, ...removed])] };
    await this.writeState(next);
    const cleanup = await this.drain(next);
    return { preferences: structuredClone(preferences), removedCount: removed.size, removedBytes: plan.bytes, ...cleanup };
  }
  private async drain(state: HistoryState): Promise<{ pendingCount: number; warning?: string }> {
    const pending: string[] = [], errors: string[] = [];
    for (const id of state.pendingDeletion) {
      try {
        await this.imageInfo(id);
        await unlink(this.imagePath(id));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
        pending.push(id); errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (pending.length !== state.pendingDeletion.length) {
      try { await this.writeState({ ...state, pendingDeletion: pending }); }
      catch (error) {
        const warning = `历史已更新，但清理日志保存失败；下次会重试：${error instanceof Error ? error.message : String(error)}`;
        console.error('[EasyShot:history-cleanup]', warning); this.warning = warning;
        return { pendingCount: state.pendingDeletion.length, warning };
      }
    }
    this.warning = errors.length ? `历史已更新，仍有 ${pending.length} 个副本清理失败，可重试：${errors[0]}` : undefined;
    if (this.warning) console.error('[EasyShot:history-cleanup]', this.warning);
    return { pendingCount: pending.length, warning: this.warning };
  }
  maintain(): Promise<HistoryMaintenance> {
    return this.serialize(async () => {
      const snapshot = await this.snapshot(), plan = this.plan(snapshot, snapshot.state.preferences, this.now());
      if (plan.remove.length) return this.commit(snapshot.state, snapshot.state.preferences, plan);
      return { preferences: snapshot.state.preferences, removedCount: 0, removedBytes: 0, ...await this.drain(snapshot.state) };
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    // Each caller receives its own failure; keep later independent writes usable.
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  add(bytes: Buffer, details: { name: string; width: number; height: number }): Promise<CaptureMeta & { historyWarning?: string }> {
    return this.serialize(async () => {
      if (!bytes.length || bytes.length > maxImageBytes) throw new Error('历史图片无效或超过 50 MB');
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const snapshot = await this.snapshot(), now = this.now();
      const record = { ...details, id: randomUUID(), createdAt: new Date(now).toISOString() };
      if (!isCapture(record)) throw new Error('无效的历史截图信息');
      snapshot.state.entries.unshift(record); snapshot.sizes.set(record.id, bytes.length);
      await writeAtomic(this.imagePath(record.id), bytes);
      let result: HistoryMaintenance;
      try { result = await this.commit(snapshot.state, snapshot.state.preferences, this.plan(snapshot, snapshot.state.preferences, now)); }
      catch (error) {
        try { await rm(this.imagePath(record.id)); }
        catch (cleanupError) { throw new AggregateError([error, cleanupError], '历史保存失败，新副本回滚失败，请检查应用日志和历史目录'); }
        throw error;
      }
      return { ...record, ...(result.warning ? { historyWarning: result.warning } : {}) };
    });
  }

  remove(id: string, trash?: (path: string) => Promise<void>): Promise<void> {
    return this.serialize(async () => {
      const path = this.imagePath(id);
      const snapshot = await this.snapshot(), record = snapshot.state.entries.find(item => item.id === id);
      if (!record) throw new Error('截图不存在或已删除');
      if (trash) {
        const bytes = await readFile(path);
        await trash(path);
        try { await this.writeState({ ...snapshot.state, entries: snapshot.state.entries.filter(item => item.id !== id) }); }
        catch (error) {
          try { await writeAtomic(path, bytes); }
          catch (restoreError) { throw new AggregateError([error, restoreError], '历史保存失败，原图已移入系统废纸篓，请从废纸篓恢复'); }
          throw error;
        }
        return;
      }
      const result = await this.commit(snapshot.state, snapshot.state.preferences, { remove: [record], bytes: snapshot.sizes.get(id)!, remainingCount: snapshot.state.entries.length - 1 });
      if (result.warning) throw new Error(result.warning);
    });
  }
}
