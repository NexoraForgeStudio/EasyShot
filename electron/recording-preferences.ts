import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecordingPreferences } from '../src/shared/model.js';
import { defaultRecordingPreferences, parseRecordingPreferences } from '../src/shared/recording-preferences.ts';
import { writeAtomic } from './atomic-file.ts';

export class RecordingPreferenceStore {
  private value?: RecordingPreferences;
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<RecordingPreferences> {
    if (this.value) return this.value;
    const path = join(this.root, 'recording-preferences.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > 16 * 1024) throw new Error('录屏偏好文件超过 16 KiB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.value = defaultRecordingPreferences(); return this.value;
    }
    if (bytes.length > 16 * 1024) throw new Error('录屏偏好文件超过 16 KiB');
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('录屏偏好文件损坏，请备份后修复 recording-preferences.json'); }
    if (!parsed || typeof parsed !== 'object' || !('version' in parsed) || parsed.version !== 1 || !('preferences' in parsed)) throw new Error('录屏偏好文件版本或格式无效');
    this.value = parseRecordingPreferences(parsed.preferences);
    return this.value;
  }
  get(): Promise<RecordingPreferences> { return this.serialize(async () => structuredClone(await this.load())); }
  save(value: unknown): Promise<RecordingPreferences> {
    return this.serialize(async () => {
      await this.load();
      const next = parseRecordingPreferences(value);
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await writeAtomic(join(this.root, 'recording-preferences.json'), JSON.stringify({ version: 1, preferences: next }));
      this.value = next;
      return structuredClone(next);
    });
  }
}
