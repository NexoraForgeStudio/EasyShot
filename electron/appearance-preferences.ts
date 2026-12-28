import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppearancePreference } from '../src/shared/model.js';
import { parseAppearancePreference } from '../src/shared/appearance.ts';
import { writeAtomic } from './atomic-file.ts';

export class AppearancePreferenceStore {
  private value?: AppearancePreference;
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<AppearancePreference> {
    if (this.value !== undefined) return this.value;
    const path = join(this.root, 'appearance.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > 1024) throw new Error('外观设置文件超过 1 KiB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.value = 'system'; return this.value;
    }
    if (bytes.length > 1024) throw new Error('外观设置文件超过 1 KiB');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('外观设置文件损坏，请备份后修复 appearance.json，再重新读取'); }
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('version' in value) ||
        value.version !== 1 || !('preference' in value) ||
        Object.keys(value).some(key => key !== 'version' && key !== 'preference')) throw new Error('外观设置文件版本或格式无效');
    this.value = parseAppearancePreference(value.preference);
    return this.value;
  }
  get(): Promise<AppearancePreference> { return this.serialize(() => this.load()); }
  save(value: unknown): Promise<AppearancePreference> {
    return this.serialize(async () => {
      await this.load();
      const next = parseAppearancePreference(value);
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await writeAtomic(join(this.root, 'appearance.json'), JSON.stringify({ version: 1, preference: next }));
      this.value = next; return next;
    });
  }
}
