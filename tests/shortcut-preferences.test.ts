import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

async function shared() {
  const path = new URL('../src/shared/shortcuts.ts', import.meta.url);
  assert.ok(existsSync(path), 'shortcut validation is missing');
  return import(path.href);
}
async function storage(root: string, legacy?: () => Promise<{ ocr: string; qr: string } | undefined>) {
  const path = new URL('../electron/shortcut-preferences.ts', import.meta.url);
  assert.ok(existsSync(path), 'shortcut preference store is missing');
  const { ShortcutPreferenceStore } = await import(path.href);
  return new ShortcutPreferenceStore(root, legacy);
}
const change = () => ({ commit() {}, rollback() {} });
const keyboard = (key: string, code: string | undefined, modifiers: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  key, code, metaKey: !!modifiers.meta, ctrlKey: !!modifiers.ctrl, altKey: !!modifiers.alt, shiftKey: !!modifiers.shift,
});

test('shortcut defaults bind only frequent actions with three left-hand keys', async () => {
  const api = await shared();
  const prefs = api.defaultShortcutPreferences();
  assert.deepEqual(Object.keys(prefs.shortcuts).sort(), [...api.shortcutActions].sort());
  assert.deepEqual(prefs.shortcuts, {
    region: 'CommandOrControl+Shift+2', fullscreen: 'CommandOrControl+Alt+F', activeWindow: 'CommandOrControl+Alt+S',
    repeat: 'CommandOrControl+Alt+R', scroll: 'CommandOrControl+Alt+X', show: 'CommandOrControl+Shift+1', sourcePicker: '',
    ocr: 'CommandOrControl+Alt+T', qr: 'CommandOrControl+Alt+B', annotate: '', whiteboard: 'CommandOrControl+Alt+W',
    combine: '', pickColor: 'CommandOrControl+Alt+C',
    recordBar: 'CommandOrControl+Alt+Z', editVideo: '', history: '', pinsToggle: '', pinsUnlock: '',
    pinsClose: '', quickRestore: '', recordScreen: '', recordWindow: '', recordRegion: '',
    recordPause: 'CommandOrControl+Alt+1', recordStop: 'CommandOrControl+Alt+2',
  });
  for (const accelerator of Object.values(prefs.shortcuts).filter(Boolean)) {
    assert.match(accelerator, /^CommandOrControl\+(?:Shift\+[12]|Alt\+[FSRXTBCZW12])$/);
    assert.equal(accelerator.split('+').length, 3);
  }
  assert.deepEqual(api.parseShortcutPreferences(prefs), prefs);
});

test('low-frequency menu actions stay bindable without occupying global keys by default', async () => {
  const api = await shared();
  const prefs = api.defaultShortcutPreferences();
  assert.deepEqual(
    ['history', 'annotate', 'combine', 'pickColor', 'sourcePicker', 'recordBar', 'editVideo', 'pinsToggle', 'pinsUnlock', 'pinsClose', 'quickRestore']
      .filter(action => !api.shortcutActions.includes(action)),
    [], 'the tool entries the menu offers are all bindable actions');
  assert.equal(api.shortcutActions.filter(action => !prefs.shortcuts[action]).length, 12);
  assert.deepEqual(api.shortcutActions.filter(action => api.systemReservedShortcut(prefs.shortcuts[action], true)), [],
    'no default asks macOS for its own screenshot combination');
  assert.deepEqual(api.shortcutActions.filter(action => api.systemReservedShortcut(prefs.shortcuts[action], false)), [],
    'no default asks Windows for one of its own combinations');
});

test('each host warns only about the combinations that host keeps for itself', async () => {
  const api = await shared();
  for (const value of ['CommandOrControl+Shift+3', 'CommandOrControl+Shift+4', 'CommandOrControl+Shift+5']) {
    assert.equal(api.systemReservedShortcut(value, true), true, `${value} is macOS' own screenshot key`);
    assert.equal(api.systemReservedShortcut(value, false), false, `${value} is free on Windows`);
  }
  // Windows owns Alt+F4 for closing the focused window and Ctrl+Alt+Del for the secure attention
  // sequence, and every Win+… combination — which a hand-edited or imported file can still carry as Command+…
  // because the on-screen recorder cannot press the Start key.
  for (const value of ['Alt+F4', 'CommandOrControl+Alt+Delete', 'Control+Alt+Delete', 'Command+Shift+S', 'Command+G', 'Command+Alt+T']) {
    assert.equal(api.systemReservedShortcut(value, false), true, `${value} belongs to Windows`);
    assert.equal(api.systemReservedShortcut(value, true), false, `${value} is not one of macOS' screenshot keys`);
  }
  for (const value of ['CommandOrControl+Alt+T', 'CommandOrControl+Shift+2', 'Control+Shift+A', 'Alt+Space', 'F5',
    'CommandOrControl+Alt+F4', 'CommandOrControl+Delete', 'Alt+F3']) {
    assert.equal(api.systemReservedShortcut(value, false), false, `${value} is a free combination on Windows`);
  }
  for (const value of ['', 'CommandOrControl+Shift+2', 'Alt+T']) assert.equal(api.systemReservedShortcut(value, true), false);
});

test('shortcut parsing accepts recorded accelerators and rejects missing, unknown, unsafe or duplicate bindings', async () => {
  const api = await shared();
  const prefs = api.defaultShortcutPreferences();
  const withRegion = value => ({ shortcuts: { ...prefs.shortcuts, region: value } });
  assert.equal(api.parseShortcutPreferences(withRegion('CommandOrControl+Shift+3')).shortcuts.region, 'CommandOrControl+Shift+3');
  assert.equal(api.parseShortcutPreferences(withRegion('Shift+F5')).shortcuts.region, 'Shift+F5');
  assert.equal(api.parseShortcutPreferences(withRegion('Command+Alt+Shift+9')).shortcuts.region, 'Command+Alt+Shift+9');
  assert.equal(api.parseShortcutPreferences(withRegion('Alt+CommandOrControl+9')).shortcuts.region, 'CommandOrControl+Alt+9');
  for (const value of ['A', 'Shift+A', 'CommandOrControl', 'CommandOrControl+Shift+25', 'CommandOrControl+Backslash', 'CommandOrControl++A', '.', 'CommandOrControl+Control+Control+A']) {
    assert.throws(() => api.parseShortcutPreferences(withRegion(value)), /快捷键|格式/, value);
  }
  for (const shortcuts of [undefined, null, {}, [], 'CommandOrControl+Shift+2']) {
    assert.throws(() => api.parseShortcutPreferences({ shortcuts }), /快捷键/);
  }
  const unknown = { shortcuts: { ...prefs.shortcuts, launchMissiles: 'CommandOrControl+Shift+9' } };
  assert.throws(() => api.parseShortcutPreferences(unknown), /未知操作/);
  const duplicate = { shortcuts: { ...prefs.shortcuts, qr: prefs.shortcuts.region } };
  assert.throws(() => api.parseShortcutPreferences(duplicate), /同时使用/);
  const missing = { shortcuts: { ...prefs.shortcuts } };
  delete missing.shortcuts.qr;
  assert.throws(() => api.parseShortcutPreferences(missing), /缺少/);
});

test('keyboard capture uses physical keys, keeps modifiers canonical and requires a real modifier or function key', async () => {
  const api = await shared();
  assert.equal(api.acceleratorFromKeyboard(keyboard('!', 'Digit1', { meta: true, shift: true }), true), 'CommandOrControl+Shift+1');
  assert.equal(api.acceleratorFromKeyboard(keyboard('R', 'KeyR', { ctrl: true, shift: true }), true), 'Control+Shift+R');
  assert.equal(api.acceleratorFromKeyboard(keyboard('R', 'KeyR', { meta: true, ctrl: true }), true), 'CommandOrControl+Control+R');
  assert.equal(api.acceleratorFromKeyboard(keyboard('r', 'KeyR', { ctrl: true }), false), 'CommandOrControl+R');
  assert.equal(api.acceleratorFromKeyboard(keyboard('F5', 'F5', {}) , true), 'F5');
  assert.equal(api.acceleratorFromKeyboard(keyboard('F5', 'F5', { shift: true }), false), 'Shift+F5');
  assert.equal(api.acceleratorFromKeyboard(keyboard('Control', undefined, { ctrl: true }), true), undefined);
  assert.equal(api.acceleratorFromKeyboard(keyboard('Shift', undefined, { shift: true }), true), undefined);
  assert.equal(api.acceleratorFromKeyboard(keyboard('a', 'KeyA', { shift: true }), true), undefined);
  assert.equal(api.acceleratorFromKeyboard(keyboard('®', 'KeyR', { alt: true, shift: true }), true), undefined);
  assert.equal(api.acceleratorFromKeyboard(keyboard('a', 'KeyA', { meta: true }), false), undefined);
  assert.equal(api.acceleratorFromKeyboard(keyboard('Escape', 'Escape', { meta: true }), true), undefined);
});

test('legacy recognition shortcuts seed the new store only where they do not collide with recording defaults', async () => {
  const api = await shared();
  const seeded = api.seedShortcutPreferences({ ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Alt+1' });
  assert.equal(seeded.shortcuts.ocr, 'CommandOrControl+Shift+3');
  assert.equal(seeded.shortcuts.qr, 'CommandOrControl+Alt+1');
  assert.equal(seeded.shortcuts.recordPause, '', 'the old recognition key wins over the new pause default');
  assert.equal(seeded.shortcuts.recordStop, 'CommandOrControl+Alt+2');
  assert.deepEqual(api.parseShortcutPreferences(seeded), seeded, 'seeded preferences must be valid');
  const empty = api.seedShortcutPreferences();
  assert.deepEqual(empty, api.defaultShortcutPreferences());
  assert.deepEqual(api.seedShortcutPreferences({ ocr: 'CommandOrControl+Shift+3', qr: 'CommandOrControl+Shift+3' }).shortcuts.qr,
    api.defaultShortcutPreferences().shortcuts.qr, 'a legacy duplicate keeps the OCR binding and leaves QR on its own default');
  assert.equal(api.seedShortcutPreferences({ ocr: 'A', qr: '' }).shortcuts.ocr, api.defaultShortcutPreferences().shortcuts.ocr,
    'an unusable legacy value is discarded, and the action keeps the default rather than a bare row');
});

test('shortcut preferences persist atomically with private files, defensive copies and migration bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcuts-'));
  try {
    const store = await storage(root, async () => ({ ocr: 'CommandOrControl+Shift+3', qr: '' }));
    const first = await store.get();
    assert.equal(first.shortcuts.ocr, 'CommandOrControl+Shift+3');
    const path = join(root, 'shortcut-preferences.json');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 6, preferences: first });
    assertPrivateMode((await stat(path)).mode, 0o600, 'a stored shortcut file');
    assert.deepEqual(await readdir(root), ['shortcut-preferences.json']);
    const reopened = await storage(root);
    assert.deepEqual(await reopened.get(), first, 'the migrated file answers instead of re-reading recognition preferences');
    const next = { shortcuts: { ...first.shortcuts, region: 'CommandOrControl+Shift+9' } };
    await reopened.save(next, change);
    const saved = await storage(root);
    assert.deepEqual(await saved.get(), next);
    const copy = await saved.get(); copy.shortcuts.region = '';
    assert.equal((await saved.get()).shortcuts.region, 'CommandOrControl+Shift+9');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// The shipped defaults at each stored version, frozen on purpose: they are what a file the owner never
// rebound looks like, which is the only evidence a migration may adopt new keys from.
const v1Defaults = {
  region: 'CommandOrControl+Shift+2', repeat: '', scroll: 'CommandOrControl+Shift+0', show: 'CommandOrControl+Shift+1', ocr: '', qr: '',
  recordRegion: 'Control+Shift+4', recordScreen: 'Control+Shift+5', recordWindow: 'Control+Shift+6', recordPause: 'CommandOrControl+Shift+7', recordStop: 'CommandOrControl+Shift+8',
};
const v2Defaults = { ...v1Defaults, fullscreen: '', activeWindow: '' };
const v3Defaults = {
  region: 'CommandOrControl+Shift+2', fullscreen: 'Command+Control+Shift+F', activeWindow: 'Command+Control+Shift+W',
  repeat: 'Command+Control+Shift+P', scroll: 'CommandOrControl+Shift+0', show: 'CommandOrControl+Shift+1',
  sourcePicker: 'Command+Control+Shift+S', ocr: 'Command+Control+Shift+T', qr: 'Command+Control+Shift+B',
  annotate: 'Command+Control+Shift+A', combine: 'Command+Control+Shift+M', pickColor: 'Command+Control+Shift+C',
  recordBar: 'Command+Control+Shift+R', editVideo: 'Command+Control+Shift+V', history: 'Command+Control+Shift+H',
  pinsToggle: 'Command+Control+Shift+I', pinsUnlock: 'Command+Control+Shift+L', pinsClose: 'Command+Control+Shift+X',
  quickRestore: 'Command+Control+Shift+U', recordScreen: 'Control+Shift+5', recordWindow: 'Control+Shift+6',
  recordRegion: 'Control+Shift+4', recordPause: 'CommandOrControl+Shift+7', recordStop: 'CommandOrControl+Shift+8',
};
const v4Defaults = {
  region: 'Control+Shift+A', fullscreen: 'Control+Shift+D', activeWindow: 'Control+Shift+S',
  repeat: 'Control+Shift+R', scroll: 'Control+Shift+W', show: 'Control+Shift+Q', sourcePicker: '',
  ocr: 'Control+Shift+E', qr: '', annotate: '', combine: '', pickColor: 'Control+Shift+C',
  recordBar: 'Control+Shift+Z', editVideo: '', history: '', pinsToggle: '', pinsUnlock: '',
  pinsClose: '', quickRestore: '', recordScreen: '', recordWindow: '', recordRegion: '',
  recordPause: 'Control+Shift+1', recordStop: 'Control+Shift+2',
};
// Version 5 shipped before the whiteboard existed, so its row is the one set that legitimately has no
// `whiteboard` entry at all.
const v5Defaults = {
  region: 'CommandOrControl+Shift+2', fullscreen: 'CommandOrControl+Alt+F', activeWindow: 'CommandOrControl+Alt+S',
  repeat: 'CommandOrControl+Alt+R', scroll: 'CommandOrControl+Alt+X', show: 'CommandOrControl+Shift+1', sourcePicker: '',
  ocr: 'CommandOrControl+Alt+T', qr: 'CommandOrControl+Alt+B', annotate: '', combine: '', pickColor: 'CommandOrControl+Alt+C',
  recordBar: 'CommandOrControl+Alt+Z', editVideo: '', history: '', pinsToggle: '', pinsUnlock: '',
  pinsClose: '', quickRestore: '', recordScreen: '', recordWindow: '', recordRegion: '',
  recordPause: 'CommandOrControl+Alt+1', recordStop: 'CommandOrControl+Alt+2',
};

test('a file that still holds the shipped defaults adopts the new keys; a rebound file keeps its own choices', async () => {
  const api = await shared();
  const defaults = api.defaultShortcutPreferences().shortcuts;
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcuts-migrate-'));
  try {
    const path = join(root, 'shortcut-preferences.json');
    for (const [version, stored] of [[1, v1Defaults], [2, v2Defaults], [3, v3Defaults], [4, v4Defaults], [5, v5Defaults]] as const) {
      await writeFile(path, JSON.stringify({ version, preferences: { shortcuts: stored } }));
      const migrated = await (await storage(root)).get();
      assert.deepEqual(migrated.shortcuts, defaults, `a version ${version} file that was never edited adopts the current defaults`);
      await (await storage(root)).save(migrated, change);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 6, 'an adopted file is written at the current version');
      await writeFile(path, JSON.stringify({ version, preferences: { shortcuts: stored } }));
    }
    const edited = { ...v1Defaults, ocr: 'Shift+F7', scroll: '' };
    await writeFile(path, JSON.stringify({ version: 1, preferences: { shortcuts: edited } }));
    const kept = await (await storage(root)).get();
    assert.equal(kept.shortcuts.ocr, 'Shift+F7', 'a key the owner moved stays moved');
    assert.equal(kept.shortcuts.scroll, '', 'a key the owner cleared stays cleared');
    assert.equal(kept.shortcuts.region, v1Defaults.region);
    assert.equal(kept.shortcuts.history, defaults.history, 'actions the file never carried get their default');
    assert.equal(kept.shortcuts.fullscreen, defaults.fullscreen);
    assert.deepEqual(api.parseShortcutPreferences(kept), kept, 'a migrated file is valid at the current parser');

    const customized = { ...v3Defaults, ocr: 'Control+Shift+A', history: '' };
    await writeFile(path, JSON.stringify({ version: 3, preferences: { shortcuts: customized } }));
    const preserved = await (await storage(root)).get();
    assert.deepEqual(preserved.shortcuts, { ...customized, whiteboard: defaults.whiteboard },
      'a customized v3 file keeps every binding and cleared action, and only gains the action it predates');
    await (await storage(root)).save(preserved, change);
    assert.deepEqual(await (await storage(root)).get(), preserved);

    const customizedV4 = { ...v4Defaults, ocr: 'CommandOrControl+Alt+T', region: '' };
    await writeFile(path, JSON.stringify({ version: 4, preferences: { shortcuts: customizedV4 } }));
    assert.deepEqual((await (await storage(root)).get()).shortcuts, { ...customizedV4, whiteboard: defaults.whiteboard });

    // A v5 file is the newest one that predates the whiteboard: a rebound file keeps its keys, and the
    // new action arrives on its default rather than leaving a blank row behind.
    const customizedV5 = { ...v5Defaults, region: 'CommandOrControl+Shift+9' };
    await writeFile(path, JSON.stringify({ version: 5, preferences: { shortcuts: customizedV5 } }));
    assert.deepEqual((await (await storage(root)).get()).shortcuts, { ...customizedV5, whiteboard: defaults.whiteboard });

    const partial = { ...defaults } as Record<string, string>; delete partial.qr;
    await writeFile(path, JSON.stringify({ version: 6, preferences: { shortcuts: partial } }));
    await assert.rejects(storage(root).then(open => open.get()), /缺少/, 'the current version must still carry every action');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('shortcut write and preparation failures roll back without rewriting saved bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcuts-atomic-'));
  try {
    const store = await storage(root);
    const prefs = await store.get();
    const path = join(root, 'shortcut-preferences.json'), before = await readFile(path);
    let committed = false, rolledBack = false;
    // Replace the file with an unwritable directory to force the atomic write to fail.
    await rm(path); await mkdir(path);
    await assert.rejects(store.save({ shortcuts: { ...prefs.shortcuts, region: 'CommandOrControl+Shift+9' } }, () => ({
      commit() { committed = true; }, rollback() { rolledBack = true; },
    })));
    assert.equal(committed, false); assert.equal(rolledBack, true);
    assert.deepEqual(await store.get(), prefs);
    await rm(path, { recursive: true }); await writeFile(path, before);
    await assert.rejects(store.save(prefs, () => { throw new Error('shortcut conflict'); }), /conflict/);
    assert.deepEqual(await readFile(path), before);
    await store.save({ shortcuts: { ...prefs.shortcuts, region: 'CommandOrControl+Shift+9' } }, change);
    assert.deepEqual((await store.get()).shortcuts.region, 'CommandOrControl+Shift+9');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corrupt shortcut files stay byte-identical and are never replaced by defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcuts-corrupt-'));
  try {
    const path = join(root, 'shortcut-preferences.json');
    for (const value of ['{bad', '{"version":9,"preferences":{}}', ' '.repeat(16 * 1024 + 1)]) {
      await writeFile(path, value);
      const store = await storage(root);
      await assert.rejects(store.get(), /快捷键|16/);
      await assert.rejects(store.save({}, change), /快捷键|16/);
      assert.equal(await readFile(path, 'utf8'), value);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
