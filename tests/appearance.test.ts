import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as appearance from '../src/shared/appearance.ts';
import * as preferences from '../electron/appearance-preferences.ts';

test('appearance choices are strict and system resolution never overrides explicit light or dark', () => {
  assert.equal(typeof appearance.parseAppearancePreference, 'function', 'strict appearance choice parser must exist');
  assert.equal(typeof appearance.resolveAppearance, 'function', 'shared appearance resolution must exist');
  for (const preference of ['system', 'light', 'dark'] as const) {
    assert.equal(appearance.parseAppearancePreference(preference), preference);
    for (const systemDark of [false, true]) {
      assert.equal(appearance.resolveAppearance(preference, systemDark), preference === 'system' ? systemDark ? 'dark' : 'light' : preference);
    }
  }
  for (const invalid of [undefined, null, '', 'auto', 'Dark', {}, [], true, 1]) {
    assert.throws(() => appearance.parseAppearancePreference(invalid), /外观/);
  }
});

test('first use follows system without writing, then each explicit choice reopens from an atomic local file', async () => {
  assert.equal(typeof preferences.AppearancePreferenceStore, 'function', 'local appearance store must exist');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-appearance-'));
  try {
    const store = new preferences.AppearancePreferenceStore(root);
    assert.equal(await store.get(), 'system'); assert.deepEqual(await readdir(root), []);
    for (const preference of ['light', 'dark', 'system'] as const) {
      assert.equal(await store.save(preference), preference);
      assert.equal(await new preferences.AppearancePreferenceStore(root).get(), preference);
      assert.deepEqual(JSON.parse(await readFile(join(root, 'appearance.json'), 'utf8')), { version: 1, preference });
      assert.deepEqual(await readdir(root), ['appearance.json']);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('concurrent appearance writes commit in order and callers cannot save invalid values', async () => {
  assert.equal(typeof preferences.AppearancePreferenceStore, 'function');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-appearance-queue-'));
  try {
    const store = new preferences.AppearancePreferenceStore(root);
    assert.deepEqual(await Promise.all([store.save('dark'), store.save('light'), store.save('system')]), ['dark', 'light', 'system']);
    const path = join(root, 'appearance.json'), before = await readFile(path);
    await assert.rejects(store.save('unknown'), /外观/);
    assert.ok((await readFile(path)).equals(before));
    assert.equal(await store.get(), 'system');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('failed atomic appearance writes preserve the last choice, clean temporary files and allow retry', async () => {
  assert.equal(typeof preferences.AppearancePreferenceStore, 'function');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-appearance-failure-'));
  try {
    const store = new preferences.AppearancePreferenceStore(root);
    await store.save('light');
    const path = join(root, 'appearance.json'), before = await readFile(path);
    await rm(path); await mkdir(path);
    await assert.rejects(store.save('dark'));
    assert.equal(await store.get(), 'light');
    assert.deepEqual(await readdir(root), ['appearance.json']);
    await rm(path, { recursive: true }); await writeFile(path, before);
    assert.equal(await store.save('dark'), 'dark');
    assert.equal(await new preferences.AppearancePreferenceStore(root).get(), 'dark');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corrupt, unsupported, oversized and unknown-key appearance files are explicit and never silently replaced', async () => {
  assert.equal(typeof preferences.AppearancePreferenceStore, 'function');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-appearance-corrupt-'));
  try {
    const path = join(root, 'appearance.json');
    for (const content of ['{', '{"version":2,"preference":"dark"}', '{"version":1,"preference":"auto"}',
      '{"version":1,"preference":"dark","hidden":true}', '{"version":1}', 'x'.repeat(1025)]) {
      await writeFile(path, content);
      const store = new preferences.AppearancePreferenceStore(root);
      await assert.rejects(store.get(), /外观/);
      await assert.rejects(store.save('light'), /外观/);
      assert.equal(await readFile(path, 'utf8'), content);
    }
    const store = new preferences.AppearancePreferenceStore(root);
    await assert.rejects(store.get(), /外观/);
    await writeFile(path, '{"version":1,"preference":"dark"}');
    assert.equal(await store.get(), 'dark');
  } finally { await rm(root, { recursive: true, force: true }); }
});
