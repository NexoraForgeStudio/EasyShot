import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { maxFavoriteColors, parseColor } from '../src/shared/colors.ts';
import { writeAtomic } from './atomic-file.ts';

const maxBytes = 4096;

function parse(value: unknown): string[] {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 ||
      !('colors' in value) || !Array.isArray(value.colors) || value.colors.length > maxFavoriteColors) {
    throw new Error('常用色板格式无效，最多 24 色');
  }
  const colors = value.colors.map(parseColor);
  if (new Set(colors).size !== colors.length) throw new Error('常用色板包含重复颜色');
  return colors;
}

export class ColorPaletteStore {
  private entries?: string[];
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<string[]> {
    if (this.entries) return this.entries;
    const path = join(this.root, 'color-palette.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > maxBytes) throw new Error('常用色板文件超过 4 KB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.entries = []; return this.entries;
    }
    if (bytes.length > maxBytes) throw new Error('常用色板文件超过 4 KB');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('常用色板文件损坏，请备份后修复 color-palette.json'); }
    this.entries = parse(value);
    return this.entries;
  }
  list(): Promise<string[]> { return this.serialize(async () => [...await this.load()]); }
  private async persist(colors: string[]): Promise<string[]> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.root, 'color-palette.json'), JSON.stringify({ version: 1, colors }));
    this.entries = colors;
    return [...colors];
  }
  save(value: unknown): Promise<string[]> {
    return this.serialize(async () => {
      const entries = await this.load(), color = parseColor(value);
      if (entries.includes(color)) return [...entries];
      if (entries.length >= maxFavoriteColors) throw new Error('最多收藏 24 色，请先删除部分颜色');
      return this.persist([...entries, color]);
    });
  }
  remove(value: unknown): Promise<string[]> {
    return this.serialize(async () => {
      const entries = await this.load(), color = parseColor(value);
      if (!entries.includes(color)) throw new Error('收藏颜色不存在');
      return this.persist(entries.filter(entry => entry !== color));
    });
  }
}
