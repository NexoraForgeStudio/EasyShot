import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

async function shared() {
  const path = new URL('../src/shared/recording-preferences.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording preference validation is missing');
  return import(path.href);
}
async function store(root: string) {
  const path = new URL('../electron/recording-preferences.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording preference store is missing');
  const { RecordingPreferenceStore } = await import(path.href);
  return new RecordingPreferenceStore(root);
}

test('recording defaults are a fresh object and remember no output quality by default', async () => {
  const api = await shared();
  const defaults = api.defaultRecordingPreferences();
  assert.deepEqual(defaults, {
    microphone: false, systemAudio: false, camera: false, cameraCorner: 'right', cameraShape: 'rounded', showCameraMonitor: true,
    clicks: false, clickAppearance: { color: '#ffd54a', diameter: 32, shape: 'outline', animation: 'expand-fade' },
    shortcuts: false, shortcutAppearance: { position: 'bottom-center', size: 24, theme: 'dark' },
    zoom: false, sizeMode: 'native', outputWidth: 1920, fps: 30, output: 'video', annotations: false,
    dimOutsideSelection: false, stopMotion: false, stopMotionInterval: 500, countdownSeconds: 3,
  });
  defaults.clickAppearance.diameter = 1;
  assert.equal(api.defaultRecordingPreferences().clickAppearance.diameter, 32);
  assert.equal(api.defaultRecordingPreferences().output, 'video');
  assert.equal(api.defaultRecordingPreferences().annotations, false);
  assert.equal(api.defaultRecordingPreferences().dimOutsideSelection, false);
});

test('recording preferences validate every remembered field and refuse missing, unknown or out-of-range values', async () => {
  const api = await shared(), base = api.defaultRecordingPreferences();
  assert.deepEqual(api.parseRecordingPreferences(base), base);
  const { output: _output, annotations: _annotations, dimOutsideSelection: _dim, ...legacy } = base;
  assert.deepEqual(api.parseRecordingPreferences(legacy), base);
  assert.deepEqual(api.parseRecordingPreferences({ ...base, quality: 'high', sizeMode: 'width', outputWidth: 1280, fps: 60, output: 'gif', annotations: true, dimOutsideSelection: true }), {
    ...base, quality: 'high', sizeMode: 'width', outputWidth: 1280, fps: 60, output: 'gif', annotations: true, dimOutsideSelection: true,
  });
  assert.throws(() => api.parseRecordingPreferences({ ...base, cameraShape: 'hexagon' }), /摄像头形状/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, stopMotionInterval: 50 }), /100–10000/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, fps: 24 }), /帧率/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, sizeMode: 'width', outputWidth: 1281 }), /偶数/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, quality: 'ultra' }), /质量/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, output: 'mov' }), /输出格式/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, annotations: 'yes' }), /实时标注/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, dimOutsideSelection: 1 }), /选区外压暗/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, microphone: 'on' }), /开或关/);
  assert.throws(() => api.parseRecordingPreferences(Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'fps'))), /缺少设置项：fps/);
  assert.throws(() => api.parseRecordingPreferences({ ...base, deviceId: 'camera-1' }), /未知设置项/);
  assert.throws(() => api.parseRecordingPreferences(null), /无效/);
});

test('recording countdown keeps the legacy three-second default and accepts only supported delays', async () => {
  const api = await shared(), base = api.defaultRecordingPreferences();
  assert.equal(base.countdownSeconds, 3);
  const legacy = { ...base };
  delete legacy.countdownSeconds;
  assert.equal(api.parseRecordingPreferences(legacy).countdownSeconds, 3);
  for (const seconds of [0, 3, 5, 10]) {
    assert.equal(api.parseRecordingPreferences({ ...base, countdownSeconds: seconds }).countdownSeconds, seconds);
  }
  for (const value of [-1, 1, 2, 4, 30, 3.5, '3', null]) {
    assert.throws(() => api.parseRecordingPreferences({ ...base, countdownSeconds: value }), /倒计时/);
  }
  const root = await mkdtemp(join(tmpdir(), 'easyshot-countdown-prefs-'));
  try {
    await (await store(root)).save({ ...base, countdownSeconds: 10 });
    assert.equal((await (await store(root)).get()).countdownSeconds, 10);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the remembered default appearances stay unset so a fresh recording keeps its older project version', async () => {
  const api = await shared(), project = await import(new URL('../src/shared/recording-project.ts', import.meta.url).href);
  const saved = api.defaultRecordingPreferences();
  assert.equal(api.isDefaultShortcutAppearance(saved.shortcutAppearance), true);
  assert.equal(api.isDefaultShortcutAppearance({ ...saved.shortcutAppearance, theme: 'light' }), false);
  const effects = { camera: false, cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false, clickAppearance: saved.clickAppearance };
  assert.equal(project.recordingProjectVersion({ trim: { start: 0, end: 1000 }, effects }), 8);
  assert.equal(project.recordingProjectVersion({ trim: { start: 0, end: 1000 }, effects: { ...effects, cameraShape: 'circle' } }), 10);
});

test('the recording preference file loads defaults when absent and round-trips as a versioned envelope', async () => {
  const api = await shared(), root = await mkdtemp(join(tmpdir(), 'easyshot-recording-prefs-'));
  const path = join(root, 'recording-preferences.json');
  try {
    const storage = await store(root);
    assert.deepEqual(await storage.get(), api.defaultRecordingPreferences());
    const next = { ...api.defaultRecordingPreferences(), fps: 15, microphone: true };
    assert.deepEqual(await storage.save(next), next);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 1, preferences: next });
    assert.deepEqual(await (await store(root)).get(), next);
    await assert.rejects(async () => (await store(root)).save({ ...next, fps: 90 }), /帧率/);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).preferences.fps, 15);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a damaged, newer or oversized recording preference file fails closed instead of overwriting user settings', async () => {
  const api = await shared(), root = await mkdtemp(join(tmpdir(), 'easyshot-recording-prefs-bad-'));
  const path = join(root, 'recording-preferences.json');
  const cases = [
    ['损坏的 JSON', '{not json'],
    ['更高版本', JSON.stringify({ version: 2, preferences: api.defaultRecordingPreferences() })],
    ['缺少设置项', JSON.stringify({ version: 1, preferences: Object.fromEntries(Object.entries(api.defaultRecordingPreferences()).filter(([key]) => key !== 'fps')) })],
  ] as const;
  try {
    for (const [label, content] of cases) {
      await writeFile(path, content);
      const storage = await store(root);
      await assert.rejects(() => storage.get(), /录屏偏好/, label);
      await assert.rejects(() => storage.save(api.defaultRecordingPreferences()), /录屏偏好/, `${label}保存`);
      assert.equal(await readFile(path, 'utf8'), content, `${label}必须保留原文件`);
    }
    await writeFile(path, JSON.stringify({ version: 1, preferences: { ...api.defaultRecordingPreferences(), deviceId: 'camera-1' } }));
    await assert.rejects(async () => (await store(root)).get(), /未知设置项/);
    await writeFile(path, 'x'.repeat(17 * 1024));
    await assert.rejects(async () => (await store(root)).get(), /16 KiB/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
