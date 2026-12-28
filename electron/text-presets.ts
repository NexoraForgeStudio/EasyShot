import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { maxTextPresets, parseTextStyle } from '../src/shared/text-style.ts';
import type { TextPreset } from '../src/shared/model.js';
import { writeAtomic } from './atomic-file.ts';

const maxBytes = 16 * 1024;
function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 40) throw new Error('文字预设名称必须为 1 至 40 个字符');
  return value.trim();
}
function parse(value: unknown): TextPreset[] {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 ||
      !('presets' in value) || !Array.isArray(value.presets) || value.presets.length > maxTextPresets) {
    throw new Error('文字预设文件格式无效，最多 20 个预设');
  }
  const ids = new Set<string>(), names = new Set<string>();
  return value.presets.map((p: unknown) => {
    if (!p || typeof p !== 'object' || !('id' in p) || !('name' in p) || !('style' in p) ||
        Object.keys(p).some(key => !['id', 'name', 'style'].includes(key)) ||
        typeof p.id !== 'string' || !/^[a-f0-9-]{36}$/.test(p.id) || ids.has(p.id)) {
      throw new Error('文字预设标识无效或重复');
    }
    const title = name(p.name);
    if (names.has(title)) throw new Error('文字预设名称重复');
    ids.add(p.id); names.add(title);
    return { id: p.id, name: title, style: parseTextStyle(p.style) };
  });
}

export class TextPresetStore {
  private entries?: TextPreset[];
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<TextPreset[]> {
    if (this.entries) return this.entries;
    const path = join(this.root, 'text-presets.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > maxBytes) throw new Error('文字预设文件超过 16 KB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.entries = []; return this.entries;
    }
    if (bytes.length > maxBytes) throw new Error('文字预设文件超过 16 KB');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('文字预设文件损坏，请备份后修复 text-presets.json'); }
    this.entries = parse(value);
    return this.entries;
  }
  list(): Promise<TextPreset[]> { return this.serialize(async () => structuredClone(await this.load())); }
  private async persist(entries: TextPreset[]): Promise<TextPreset[]> {
    const bytes = JSON.stringify({ version: 1, presets: entries });
    if (Buffer.byteLength(bytes) > maxBytes) throw new Error('文字预设总量超过 16 KB，请删除部分预设');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.root, 'text-presets.json'), bytes);
    this.entries = entries;
    return structuredClone(entries);
  }
  save(title: unknown, value: unknown): Promise<TextPreset[]> {
    return this.serialize(async () => {
      const entries = await this.load(), label = name(title), style = parseTextStyle(value);
      if (entries.some(p => p.name === label)) throw new Error('文字预设名称已存在，请先删除或使用不同名称');
      if (entries.length >= maxTextPresets) throw new Error('最多保存 20 个文字预设');
      return this.persist([...entries, { id: randomUUID(), name: label, style }]);
    });
  }
  remove(id: unknown): Promise<TextPreset[]> {
    return this.serialize(async () => {
      const entries = await this.load();
      if (typeof id !== 'string' || !entries.some(p => p.id === id)) throw new Error('文字预设不存在');
      return this.persist(entries.filter(p => p.id !== id));
    });
  }
}
