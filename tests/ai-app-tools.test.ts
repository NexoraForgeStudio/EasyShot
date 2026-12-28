import assert from 'node:assert/strict';
import test from 'node:test';
import { ArtifactStore } from '../electron/ai-artifacts.ts';
import { createAppTools } from '../electron/ai-app-tools.ts';
import { defaultSettingsBundle } from '../src/shared/settings-bundle.ts';

function setup() {
  let settings = defaultSettingsBundle();
  let applied = 0, shown = 0, decoded = '';
  const starts: string[] = [];
  const dependencies = {
    getSettings: async () => settings,
    applySettings: async (value: unknown) => { settings = value as typeof settings; applied++; },
    listPresets: async () => ({ frame: [], text: [], colors: [] }),
    saveFramePreset: async () => [], removeFramePreset: async () => [],
    saveTextPreset: async () => [], removeTextPreset: async () => [],
    saveColor: async () => [], removeColor: async () => [],
    diagnostics: async () => ({ version: '1.0.10', platform: 'darwin', permissions: { screen: 'granted' } }),
    quickAccess: async () => ({ enabled: true, preferences: {} }),
    setQuickAccess: async () => { shown++; },
    showWindow: async () => { shown++; },
    startRecording: async mode => { starts.push(`recording:${mode}`); },
    startScroll: async () => { starts.push('scroll:automatic'); },
    decodeQr: async () => decoded,
  };
  const tools = createAppTools(dependencies);
  const call = (name: string, args: any = {}) => (tools.find(tool => tool.name === name)!.handler as any)(args, { signal: new AbortController().signal, progress: () => {} });
  return { dependencies, tools, call, starts, get applied() { return applied; }, get shown() { return shown; }, set decoded(value: string) { decoded = value; } };
}

test('app tools expose settings, presets, diagnostics and Quick Access without paths', async () => {
  const app = setup();
  const names = app.tools.map(tool => tool.name);
  assert.ok(names.includes('easyshot.settings.get'));
  assert.ok(names.includes('easyshot.presets.list'));
  assert.ok(names.includes('easyshot.diagnostics.get'));
  const settings = await app.call('easyshot.settings.get');
  assert.equal(settings.settings.format, 'easyshot-settings');
  assert.equal(settings.settings.path, undefined);
  assert.deepEqual(await app.call('easyshot.presets.list'), { frame: [], text: [], colors: [] });
  assert.equal((await app.call('easyshot.diagnostics.get')).permissions.screen, 'granted');
  assert.deepEqual(await app.call('easyshot.quick-access.get'), { enabled: true, preferences: {} });
  await app.call('easyshot.app.show');
  assert.equal(app.shown, 1);
});

test('recording and scrolling start through the confirmed desktop workflow', async () => {
  const app = setup();
  await assert.rejects(app.call('easyshot.recording.start', { mode: 'screen' }), /confirm/i);
  await assert.rejects(app.call('easyshot.scroll.start', {}), /confirm/i);
  assert.deepEqual(app.starts, []);
  await app.call('easyshot.recording.start', { mode: 'window', confirm: true });
  await app.call('easyshot.scroll.start', { confirm: true });
  assert.deepEqual(app.starts, ['recording:window', 'scroll:automatic']);
});

test('settings apply and Quick Access changes require confirmation and validate the bundle', async () => {
  const app = setup();
  await assert.rejects(app.call('easyshot.settings.apply', { settings: defaultSettingsBundle() }), /confirm/i);
  await assert.rejects(app.call('easyshot.settings.apply', { settings: { version: 99 }, confirm: true }), /版本|format|格式/i);
  assert.equal(app.applied, 0);
  await app.call('easyshot.settings.apply', { settings: defaultSettingsBundle(), confirm: true });
  assert.equal(app.applied, 1);
  await assert.rejects(app.call('easyshot.quick-access.set', { enabled: false }), /confirm/i);
  await app.call('easyshot.quick-access.set', { enabled: false, confirm: true });
  assert.equal(app.shown, 1);
});

test('app tools decode QR only from managed images and expose no quit action', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-app-tools-'));
  try {
    const artifacts = new ArtifactStore(root);
    const image = await artifacts.put('qr.png', Buffer.from('png'), 'image/png');
    const app = setup();
    const tools = createAppTools(app.dependencies, artifacts);
    const call = (name: string, args: any = {}) => (tools.find(tool => tool.name === name)!.handler as any)(args, { signal: new AbortController().signal, progress: () => {} });
    let bytes: Buffer | undefined;
    const original = app.dependencies.decodeQr;
    app.dependencies.decodeQr = async value => { bytes = value; return original(); };
    app.decoded = 'https://example.test/qr';
    assert.equal((await call('easyshot.qr.decode', { artifactId: image.id })).text, 'https://example.test/qr');
    assert.deepEqual(bytes, Buffer.from('png'));
    await assert.rejects(call('easyshot.qr.decode', { path: '/etc/passwd' }), /产物不存在/);
    assert.equal(tools.some(tool => tool.name === 'easyshot.app.quit'), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
