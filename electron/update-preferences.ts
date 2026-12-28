import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { UpdatePreferences } from '../src/shared/updates.js';
import { defaultUpdatePreferences, parseCheckedAt, parseUpdatePreferences } from '../src/shared/updates.ts';
import { writeAtomic } from './atomic-file.ts';

export interface UpdateSettings {
  preferences: UpdatePreferences;
  lastCheckedAt?: string;
}

export class UpdatePreferenceStore {
  private value?: UpdateSettings;
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<UpdateSettings> {
    if (this.value) return this.value;
    const path = join(this.root, 'update-preferences.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > 4096) throw new Error('更新设置文件超过 4 KiB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.value = { preferences: defaultUpdatePreferences() }; return this.value;
    }
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>; }
    catch { throw new Error('更新设置文件损坏，请备份后修复 update-preferences.json'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1
      || !('preferences' in parsed)
      || Object.keys(parsed).some(key => key !== 'version' && key !== 'preferences' && key !== 'lastCheckedAt')) {
      throw new Error('更新设置文件版本或格式无效');
    }
    this.value = { preferences: parseUpdatePreferences(parsed.preferences), lastCheckedAt: parseCheckedAt(parsed.lastCheckedAt) };
    return this.value;
  }
  private async write(next: UpdateSettings): Promise<UpdateSettings> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.root, 'update-preferences.json'), JSON.stringify({ version: 1, ...next }));
    this.value = next;
    return structuredClone(next);
  }
  get(): Promise<UpdateSettings> { return this.serialize(async () => structuredClone(await this.load())); }
  save(value: unknown): Promise<UpdateSettings> {
    return this.serialize(async () => {
      const current = await this.load();
      return this.write({ preferences: parseUpdatePreferences(value), lastCheckedAt: current.lastCheckedAt });
    });
  }
  markChecked(at = new Date()): Promise<UpdateSettings> {
    return this.serialize(async () => {
      const current = await this.load();
      return this.write({ preferences: current.preferences, lastCheckedAt: at.toISOString() });
    });
  }
}