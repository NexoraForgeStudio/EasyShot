import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFrameStyle } from '../src/shared/frame.ts';
import type { FramePreset } from '../src/shared/model.js';
import { writeAtomic } from './atomic-file.ts';

const maxBytes = 32 * 1024 * 1024;
function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 40) throw new Error('预设名称必须为 1 至 40 个字符');
  return value.trim();
}
function parse(value: unknown): FramePreset[] {
  if (!value || typeof value !== 'object' || !('version' in value) || (value.version !== 1 && value.version !== 2 && value.version !== 3) ||
      !('presets' in value) || !Array.isArray(value.presets) || value.presets.length > 20) throw new Error('背景预设文件格式无效，最多 20 个预设');
  const version = value.version;
  const ids = new Set<string>(), names = new Set<string>();
  return value.presets.map(p => {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[a-f0-9-]{36}$/.test(p.id) || ids.has(p.id)) throw new Error('背景预设标识无效或重复');
    const title = name(p.name);
    if (names.has(title)) throw new Error('背景预设名称重复');
    names.add(title); ids.add(p.id);
    const frame = parseFrameStyle(p.frame);
    if (version < 2 && frame.layout !== undefined) throw new Error('图片构图背景预设需要版本 2');
    if (version < 3 && frame.background === 'blurred') throw new Error('模糊背景预设需要版本 3');
    return { id: p.id, name: title, frame };
  });
}

export class FramePresetStore {
  private entries?: FramePreset[];
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<FramePreset[]> {
    if (this.entries) return this.entries;
    const path = join(this.root, 'frame-presets.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > maxBytes) throw new Error('背景预设文件超过 32 MB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.entries = []; return this.entries;
    }
    if (bytes.length > maxBytes) throw new Error('背景预设文件超过 32 MB');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('背景预设文件损坏，请备份后修复 frame-presets.json'); }
    this.entries = parse(value);
    return this.entries;
  }
  list(): Promise<FramePreset[]> { return this.serialize(async () => structuredClone(await this.load())); }
  private async persist(entries: FramePreset[]): Promise<FramePreset[]> {
    const bytes = JSON.stringify({ version: entries.some(p => p.frame.background === 'blurred') ? 3 : entries.some(p => p.frame.layout !== undefined) ? 2 : 1, presets: entries });
    if (Buffer.byteLength(bytes) > maxBytes) throw new Error('背景预设总量超过 32 MB，请删除部分预设');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.root, 'frame-presets.json'), bytes);
    this.entries = entries;
    return structuredClone(entries);
  }
  save(title: unknown, value: unknown): Promise<FramePreset[]> {
    return this.serialize(async () => {
      const entries = await this.load(), label = name(title), frame = parseFrameStyle(value);
      if (entries.some(p => p.name === label)) throw new Error('预设名称已存在，请先删除或使用不同名称');
      if (entries.length >= 20) throw new Error('最多保存 20 个背景预设');
      return this.persist([...entries, { id: randomUUID(), name: label, frame }]);
    });
  }
  remove(id: unknown): Promise<FramePreset[]> {
    return this.serialize(async () => {
      const entries = await this.load();
      if (typeof id !== 'string' || !entries.some(p => p.id === id)) throw new Error('背景预设不存在');
      return this.persist(entries.filter(p => p.id !== id));
    });
  }
}
