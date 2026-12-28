import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ShortcutPreferences } from '../src/shared/shortcuts.ts';
import { migrateShortcutPreferences, parseShortcutPreferences, seedShortcutPreferences } from '../src/shared/shortcuts.ts';
import { writeAtomic } from './atomic-file.ts';

export interface ShortcutChange { commit(): void; rollback(): void }

export class ShortcutPreferenceStore {
  private value?: ShortcutPreferences;
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  private legacy: () => Promise<{ ocr: string; qr: string } | undefined>;
  constructor(root: string, legacy: () => Promise<{ ocr: string; qr: string } | undefined> = async () => undefined) {
    this.root = root;
    this.legacy = legacy;
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<ShortcutPreferences> {
    if (this.value) return this.value;
    const path = join(this.root, 'shortcut-preferences.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > 16 * 1024) throw new Error('快捷键文件超过 16 KiB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      let legacy: { ocr: string; qr: string } | undefined;
      try { legacy = await this.legacy(); } catch { /* Use all default shortcuts if recognition preferences cannot be read. */ }
      const seeded = seedShortcutPreferences(legacy);
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await writeAtomic(path, JSON.stringify({ version: 6, preferences: seeded }));
      this.value = seeded;
      return this.value;
    }
    if (bytes.length > 16 * 1024) throw new Error('快捷键文件超过 16 KiB');
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('快捷键文件损坏，请备份后修复 shortcut-preferences.json'); }
    if (!parsed || typeof parsed !== 'object') throw new Error('快捷键文件版本或格式无效');
    const { version, preferences } = parsed as { version: unknown; preferences: unknown };
    if (typeof version !== 'number' || ![1, 2, 3, 4, 5, 6].includes(version)) throw new Error('快捷键文件版本或格式无效');
    this.value = version === 6 ? parseShortcutPreferences(preferences) : migrateShortcutPreferences(preferences, version);
    return this.value;
  }
  get(): Promise<ShortcutPreferences> { return this.serialize(async () => structuredClone(await this.load())); }
  save(value: unknown, prepare: (next: ShortcutPreferences) => ShortcutChange): Promise<ShortcutPreferences> {
    return this.serialize(async () => {
      await this.load();
      const next = parseShortcutPreferences(value);
      const change = prepare(structuredClone(next));
      try {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        await writeAtomic(join(this.root, 'shortcut-preferences.json'), JSON.stringify({ version: 6, preferences: next }));
      } catch (error) { change.rollback(); throw error; }
      change.commit();
      this.value = next;
      return structuredClone(next);
    });
  }
}
