import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecognitionPreferences } from '../src/shared/model.js';
import { defaultRecognitionPreferences, legacyRecognitionShortcuts, parseRecognitionPreferences } from '../src/shared/recognition.ts';
import { writeAtomic } from './atomic-file.ts';

export interface ShortcutChange { commit(): void; rollback(): void }
const unchanged = () => ({ commit() {}, rollback() {} });

export class RecognitionPreferenceStore {
  private value?: RecognitionPreferences;
  private legacy?: { ocr: string; qr: string };
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private async load(): Promise<RecognitionPreferences> {
    if (this.value) return this.value;
    const path = join(this.root, 'recognition-preferences.json');
    let bytes: Buffer;
    try {
      if ((await stat(path)).size > 16 * 1024) throw new Error('识别偏好文件超过 16 KiB');
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      this.value = defaultRecognitionPreferences(); return this.value;
    }
    if (bytes.length > 16 * 1024) throw new Error('识别偏好文件超过 16 KiB');
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('识别偏好文件损坏，请备份后修复 recognition-preferences.json'); }
    if (!parsed || typeof parsed !== 'object' || !('version' in parsed) || parsed.version !== 1 || !('preferences' in parsed)) throw new Error('识别偏好文件版本或格式无效');
    this.legacy = legacyRecognitionShortcuts(parsed.preferences);
    this.value = parseRecognitionPreferences(parsed.preferences);
    return this.value;
  }
  get(): Promise<RecognitionPreferences> { return this.serialize(async () => structuredClone(await this.load())); }
  legacyShortcuts(): Promise<{ ocr: string; qr: string } | undefined> {
    return this.serialize(async () => { await this.load(); return this.legacy ? { ...this.legacy } : undefined; });
  }
  save(value: unknown, prepare: (next: RecognitionPreferences) => ShortcutChange = unchanged): Promise<RecognitionPreferences> {
    return this.serialize(async () => {
      await this.load();
      const next = parseRecognitionPreferences(value);
      const change = prepare(structuredClone(next));
      try {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        await writeAtomic(join(this.root, 'recognition-preferences.json'), JSON.stringify({ version: 1, preferences: next }));
      } catch (error) { change.rollback(); throw error; }
      change.commit();
      this.value = next;
      this.legacy = undefined;
      return structuredClone(next);
    });
  }
}
