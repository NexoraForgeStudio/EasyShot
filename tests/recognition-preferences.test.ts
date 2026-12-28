import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

async function shared() {
  const path = new URL('../src/shared/recognition.ts', import.meta.url);
  assert.ok(existsSync(path), 'recognition preference validation is missing');
  return import(path.href);
}
async function storage(root: string) {
  const path = new URL('../electron/recognition-preferences.ts', import.meta.url);
  assert.ok(existsSync(path), 'recognition preference store is missing');
  const { RecognitionPreferenceStore } = await import(path.href);
  return new RecognitionPreferenceStore(root);
}
const change = () => ({ commit() {}, rollback() {} });
const prefs = { languages: ['eng', 'chi_sim'], ocrAction: 'review', qrAction: 'review' };

test('recognition defaults preserve bilingual review and leave shortcut registration to the shortcut store', async () => {
  const api = await shared();
  const defaults = api.defaultRecognitionPreferences();
  assert.deepEqual(defaults, prefs);
  defaults.languages.length = 0;
  assert.deepEqual(api.defaultRecognitionPreferences(), prefs);
});

test('recognition preferences accept all bundled languages and reject missing, duplicate or arbitrary model names', async () => {
  const api = await shared();
  assert.deepEqual(api.parseRecognitionPreferences({ ...prefs, languages: ['eng', 'chi_sim', 'jpn', 'kor', 'chi_tra'] }).languages, ['eng', 'chi_sim', 'jpn', 'kor', 'chi_tra']);
  for (const languages of [[], ['jpn', 'jpn'], ['../eng'], ['xyz'], 'eng', null, ['eng', 'chi_sim', 'jpn', 'kor', 'chi_tra', 'eng']]) {
    assert.throws(() => api.parseRecognitionPreferences({ ...prefs, languages }), /语言|模型/);
  }
  for (const value of [undefined, null, [], {}, { ...prefs, ocrAction: 'execute' }, { ...prefs, qrAction: 'open-url' }]) {
    assert.throws(() => api.parseRecognitionPreferences(value), /偏好|动作|识别/);
  }
});

test('legacy recognition shortcut choices are extracted once without narrowing the new shortcut file', async () => {
  const api = await shared();
  assert.deepEqual(api.legacyRecognitionShortcuts({ ...prefs, shortcuts: { ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Shift+4' } }), { ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Shift+4' });
  assert.deepEqual(api.legacyRecognitionShortcuts({ ...prefs, shortcuts: { ocr: 'CommandOrControl+Shift+3', qr: '' } }), { ocr: 'CommandOrControl+Shift+3', qr: '' });
  assert.equal(api.legacyRecognitionShortcuts({ ...prefs, shortcuts: { ocr: '', qr: '' } }), undefined);
  assert.equal(api.legacyRecognitionShortcuts(prefs), undefined);
  assert.equal(api.legacyRecognitionShortcuts({ ...prefs, shortcuts: { ocr: 'Backslash', qr: 'A' } }), undefined);
  assert.deepEqual(api.legacyRecognitionShortcuts({ ...prefs, shortcuts: { ocr: 'Shift+F6', qr: 'not a shortcut' } }), { ocr: 'Shift+F6', qr: '' });
  // New saves no longer carry the field, so a strict parse cannot resurrect or reject it.
  assert.deepEqual(api.parseRecognitionPreferences({ ...prefs, shortcuts: { ocr: 'A', qr: 'A' } }), prefs);
});

test('recognition preferences persist exact local values with private atomic files and defensive copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recognition-prefs-'));
  try {
    const store = await storage(root);
    assert.deepEqual(await store.get(), prefs);
    const next = { ...prefs, languages: ['jpn'], ocrAction: 'copy' };
    await store.save(next, change);
    const reopened = await storage(root);
    assert.deepEqual(await reopened.get(), next);
    const copy = await store.get(); copy.languages.push('kor');
    assert.deepEqual(await store.get(), next);
    assertPrivateMode((await stat(join(root, 'recognition-preferences.json'))).mode, 0o600, 'a stored recognition preference file');
    assert.deepEqual(await readdir(root), ['recognition-preferences.json']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('recognition preference write failure rolls back prepared changes and retains in-memory values; queue recovers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recognition-atomic-'));
  try {
    const store = await storage(root);
    await store.save(prefs, change);
    const path = join(root, 'recognition-preferences.json'), before = await readFile(path);
    await rm(path); await mkdir(path);
    let committed = false, rolledBack = false;
    await assert.rejects(store.save({ ...prefs, languages: ['kor'] }, () => ({
      commit() { committed = true; }, rollback() { rolledBack = true; },
    })));
    assert.equal(committed, false); assert.equal(rolledBack, true);
    assert.deepEqual(await store.get(), prefs);
    assert.deepEqual(await readdir(root), ['recognition-preferences.json']);
    await rm(path, { recursive: true }); await writeFile(path, before);
    await store.save({ ...prefs, languages: ['chi_tra'] }, change);
    assert.deepEqual((await store.get()).languages, ['chi_tra']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a legacy recognition file exposes its shortcut choices to the shortcut store until the next save', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recognition-legacy-'));
  try {
    await writeFile(join(root, 'recognition-preferences.json'), JSON.stringify({
      version: 1,
      preferences: { ...prefs, shortcuts: { ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Shift+4' } },
    }));
    const store = await storage(root);
    assert.deepEqual(await store.get(), prefs);
    assert.deepEqual(await store.legacyShortcuts(), { ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Shift+4' });
    await store.save({ ...prefs, qrAction: 'copy' }, change);
    assert.equal(await store.legacyShortcuts(), undefined);
    assert.equal(await (await storage(root)).legacyShortcuts(), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('preparation rejection and corrupt preferences never overwrite saved bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recognition-corrupt-'));
  try {
    const store = await storage(root);
    await store.save(prefs, change);
    const path = join(root, 'recognition-preferences.json'), before = await readFile(path);
    await assert.rejects(store.save({ ...prefs, qrAction: 'copy' }, () => { throw new Error('shortcut conflict'); }), /conflict/);
    assert.deepEqual(await readFile(path), before);
    for (const value of ['{bad', '{"version":9,"preferences":{}}', ' '.repeat(16 * 1024 + 1)]) {
      await writeFile(path, value);
      const corrupt = await storage(root);
      await assert.rejects(corrupt.get(), /偏好|16/);
      await assert.rejects(corrupt.save(prefs, change), /偏好|16/);
      assert.equal(await readFile(path, 'utf8'), value);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
