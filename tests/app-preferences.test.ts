import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppPreferenceStore } from '../electron/app-preferences.ts';
import { defaultAppPreferences, fileNameFor, parseAppPreferences, parseNamingTemplate } from '../src/shared/app-preferences.ts';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

const changed = (): ReturnType<typeof defaultAppPreferences> => ({
  naming: { template: '{kind}-{date}-{time}-{app}' },
  afterCapture: { copyToClipboard: true, saveAutomatically: true, showQuickAccess: false, openEditor: true },
  details: { format: 'jpeg', quality: 80 },
  historyDisplay: { filter: 'image', thumbnailSize: 'compact' },
  annotation: {
    tool: 'rectangle', color: '#3478d4', stroke: 10, arrowStyle: 'double', textVisual: 'plain', shapeFilled: true,
    highlightColor: '#ffe066', highlightOpacity: 60, redactionMode: 'pixelate', redactionStrength: 24,
  },
});

test('defaults describe the current capture flow and survive a parse untouched', () => {
  const defaults = defaultAppPreferences();
  assert.deepEqual(defaults, {
    naming: { template: 'EasyShot-{date}-{time}' },
    afterCapture: { copyToClipboard: false, saveAutomatically: false, showQuickAccess: true, openEditor: false },
    details: { format: 'png', quality: 92 },
    historyDisplay: { filter: 'all', thumbnailSize: 'comfortable' },
    annotation: {
      tool: 'arrow', color: '#ed5b45', stroke: 6, arrowStyle: 'solid', textVisual: 'plain', shapeFilled: false,
      highlightColor: '#ffe066', highlightOpacity: 35, redactionMode: 'opaque', redactionStrength: 12,
    },
  });
  assert.deepEqual(parseAppPreferences(defaults), defaults);
  assert.deepEqual(parseAppPreferences(changed()), changed());
  const parsed = parseAppPreferences(defaults);
  parsed.naming.template = 'mutated';
  assert.equal(defaultAppPreferences().naming.template, 'EasyShot-{date}-{time}');
});

test('every preference rejects unknown keys, wrong types and out-of-range numbers', () => {
  const base = defaultAppPreferences();
  const invalid: unknown[] = [
    null, [], {}, { ...base, extra: true }, { ...base, naming: {} }, { ...base, naming: undefined },
    { ...base, afterCapture: { ...base.afterCapture, copyToClipboard: 'yes' } },
    { ...base, afterCapture: { ...base.afterCapture, openEditor: 1 } },
    { ...base, details: { ...base.details, format: 'webp' } },
    { ...base, details: { ...base.details, quality: 69 } },
    { ...base, details: { ...base.details, quality: 101 } },
    { ...base, details: { ...base.details, quality: 90.5 } },
    { ...base, historyDisplay: { ...base.historyDisplay, filter: 'video' } },
    { ...base, historyDisplay: { ...base.historyDisplay, thumbnailSize: 'huge' } },
    { ...base, annotation: { ...base.annotation, tool: 'select' } },
    { ...base, annotation: { ...base.annotation, tool: 'crop' } },
    { ...base, annotation: { ...base.annotation, stroke: 1 } },
    { ...base, annotation: { ...base.annotation, stroke: 13 } },
    { ...base, annotation: { ...base.annotation, arrowStyle: 'dashed' } },
    { ...base, annotation: { ...base.annotation, shapeFilled: 0 } },
    { ...base, annotation: { ...base.annotation, highlightOpacity: 5 } },
    { ...base, annotation: { ...base.annotation, highlightOpacity: 81 } },
    { ...base, annotation: { ...base.annotation, redactionMode: 'mosaic' } },
    { ...base, annotation: { ...base.annotation, redactionStrength: 0 } },
    { ...base, annotation: { ...base.annotation, redactionStrength: 65 } },
    { ...base, annotation: { ...base.annotation, color: 'red' } },
  ];
  for (const value of invalid) assert.throws(() => parseAppPreferences(value), /偏好|命名|格式|必须|须为|无效/);
});

test('naming templates accept only the four tokens and stay a single legal file name', () => {
  for (const template of ['EasyShot-{date}-{time}', '{kind} {date} {time}', 'shot-{app}', '  padded  ', '中文-{kind}']) {
    assert.equal(parseNamingTemplate(template), template.trim());
  }
  // A trailing space is trimmed rather than rejected, so a stray keystroke cannot block saving.
  assert.equal(parseNamingTemplate('EasyShot '), 'EasyShot');
  for (const template of ['', '   ', 'a'.repeat(81), 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', '.hidden',
    'trailing.', 'tab\tname', '{unknown}', '{Date}', '{date', 'date}', '{{date}}']) {
    assert.throws(() => parseNamingTemplate(template), /命名模板/);
  }
  assert.throws(() => parseNamingTemplate(1), /命名模板/);
});

test('file names expand tokens, strip forbidden characters and fall back when nothing is left', () => {
  const at = new Date(2026, 9, 29, 8, 5, 3);
  const labels = { image: '截图', recording: '录屏' };
  assert.equal(fileNameFor('EasyShot-{date}-{time}', 'image', labels, at), 'EasyShot-2026-10-29-08.05.03');
  assert.equal(fileNameFor('{kind}-{app}', 'recording', labels, at), '录屏-EasyShot');
  // Slashes or colons introduced by a localized kind label are replaced, not rejected.
  assert.equal(fileNameFor('{kind}-{date}', 'image', { image: 'a/b:c', recording: 'r' }, at), 'a-b-c-2026-10-29');
  assert.equal(fileNameFor('x'.repeat(60) + '{kind}', 'image', { image: 'y'.repeat(80), recording: 'r' }, at).length, 120);
  assert.throws(() => fileNameFor('{nope}', 'image', labels, at), /命名模板/);
});

test('the preference store writes atomically, survives a reopen and refuses corrupt files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-app-pref-'));
  try {
    const store = new AppPreferenceStore(root);
    assert.deepEqual(await store.get(), defaultAppPreferences());
    await store.save(changed());
    assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.tmp')), []);
    assertPrivateMode((await stat(join(root, 'app-preferences.json'))).mode, 0o600, 'a stored app preference file');
    const saved = JSON.parse(await readFile(join(root, 'app-preferences.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved), ['version', 'preferences']);
    assert.equal(saved.version, 1);
    const reopened = new AppPreferenceStore(root);
    assert.deepEqual(await reopened.get(), changed());
    // A failed save keeps the previous value and leaves no temporary file behind.
    await rm(join(root, 'app-preferences.json')); await mkdir(join(root, 'app-preferences.json'));
    await assert.rejects(reopened.save(defaultAppPreferences()));
    assert.deepEqual(await reopened.get(), changed());
    assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.tmp')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the preference store rejects damaged, oversized and unknown-version files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-app-pref-bad-'));
  try {
    const path = join(root, 'app-preferences.json');
    for (const bytes of ['not json', '{"version":2,"preferences":{}}', '{"version":1}', '{"version":1,"preferences":{},"extra":1}']) {
      await writeFile(path, bytes);
      await assert.rejects(new AppPreferenceStore(root).get(), /应用偏好|偏好/);
    }
    await writeFile(path, JSON.stringify({ version: 1, preferences: defaultAppPreferences() }));
    await truncate(path, 16 * 1024 + 1);
    await assert.rejects(new AppPreferenceStore(root).get(), /16 KiB/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('reset restores the defaults on disk and in memory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-app-pref-reset-'));
  try {
    const store = new AppPreferenceStore(root);
    await store.save(changed());
    assert.deepEqual(await store.reset(), defaultAppPreferences());
    const reopened = new AppPreferenceStore(root);
    assert.deepEqual(await reopened.get(), defaultAppPreferences());
  } finally { await rm(root, { recursive: true, force: true }); }
});
