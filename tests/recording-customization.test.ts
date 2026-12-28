import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as shortcut from '../src/shared/recording-shortcut.ts';
import * as camera from '../src/shared/recording-camera.ts';
import * as quality from '../src/shared/recording-quality.ts';
import { parseRecordingProject, parseRecordingProjectSetup, recordingProjectVersion } from '../src/shared/recording-project.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { RecordingProjectStore } from '../electron/recording-projects.ts';
import { validateExport } from '../electron/conversion.ts';
import { recordingClickPath } from '../src/shared/recording-click.ts';
import { recordingCursorPath } from '../src/shared/recording-cursor.ts';
import { recordingCursorState } from '../src/shared/recording-timeline.ts';

const shortcutAppearance = { position: 'top-right', size: 24, theme: 'light' } as const;
const effects = { camera: true, cameraCorner: 'right', clicks: false, shortcuts: true, zoom: false } as const;
const events = [{ at: 100, type: 'shortcut', label: 'Cmd+S' }, { at: 200, type: 'shortcut', label: 'Ctrl+Shift+Space' }, { at: 400, type: 'pause' },
  { at: 900, type: 'shortcut', label: 'Alt+Tab' }] as const;
const timeline = { source: 'screen', segments: [{ start: 0, end: 2000 }], camera: { visible: true, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const legacy = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-20T00:00:00.000Z', durationMs: 2000, video: { width: 320, height: 180, fps: 30 },
  assets: { master: asset, screen: asset, camera: asset }, events: [], edit: { trim: { start: 0, end: 2000 }, effects } };

test('shortcut appearance validates six anchors, 12–64 integer fonts and dark/light without admitting ordinary text', () => {
  assert.equal(typeof shortcut.parseRecordingShortcutAppearance, 'function');
  assert.deepEqual(shortcut.parseRecordingShortcutAppearance(shortcutAppearance), shortcutAppearance);
  for (const position of ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right']) {
    for (const size of [12, 64]) for (const theme of ['dark', 'light']) assert.doesNotThrow(() => shortcut.parseRecordingShortcutAppearance({ position, size, theme }));
  }
  for (const value of [null, {}, { ...shortcutAppearance, size: 11 }, { ...shortcutAppearance, size: 65 }, { ...shortcutAppearance, size: 12.5 },
    { ...shortcutAppearance, position: 'center' }, { ...shortcutAppearance, theme: 'system' }, { ...shortcutAppearance, text: 'private' }]) {
    assert.throws(() => shortcut.parseRecordingShortcutAppearance(value), /快捷键/);
  }
  assert.deepEqual(shortcut.recordingShortcutLabels(events), ['Cmd+S', 'Ctrl+Shift+Space', 'Alt+Tab']);
  assert.throws(() => shortcut.recordingShortcutLabels([{ at: 0, type: 'shortcut', label: 'ordinary-private-input' }]), /输入|快捷键/);
});

test('shortcut badges stay within their chosen anchor and reject impossible font geometry', () => {
  assert.equal(typeof shortcut.recordingShortcutBox, 'function');
  assert.deepEqual(shortcut.recordingShortcutBox({ width: 320, height: 180 }, shortcutAppearance, 100), { x: 188, y: 8, width: 124, height: 44 });
  assert.deepEqual(shortcut.recordingShortcutBox({ width: 320, height: 180 }, { ...shortcutAppearance, position: 'bottom-center' }, 100), { x: 98, y: 128, width: 124, height: 44 });
  assert.equal(shortcut.recordingShortcutBox({ width: 320, height: 180 }, shortcutAppearance, 1000).width, 304);
  assert.throws(() => shortcut.recordingShortcutBox({ width: 320, height: 20 }, shortcutAppearance, 100), /快捷键/);
});

test('latest shortcut lasts 1600 ms, clears only on pause rather than pointer exit, and never crosses a cut', () => {
  assert.equal(typeof shortcut.recordingShortcutPath, 'function');
  const path = shortcut.recordingShortcutPath([...events, { at: 1000, type: 'pointer-leave' }], timeline.segments);
  assert.equal(path(99), null); assert.equal(path(100), 'Cmd+S'); assert.equal(path(399), 'Ctrl+Shift+Space'); assert.equal(path(400), null);
  assert.equal(path(1001), 'Alt+Tab'); assert.equal(path(200), 'Ctrl+Shift+Space');
  const cut = shortcut.recordingShortcutPath(events, [{ start: 1000, end: 2000 }, { start: 200, end: 300 }]);
  assert.equal(cut(1000), null); assert.equal(cut(200), 'Ctrl+Shift+Space');
  const expiry = shortcut.recordingShortcutPath([{ at: 0, type: 'shortcut', label: 'Cmd+S' }], timeline.segments);
  assert.equal(expiry(1599), 'Cmd+S'); assert.equal(expiry(1600), null);
});

test('camera shapes strictly select original rectangle/rounded/circle masks with centered, non-stretched crops', () => {
  assert.equal(typeof camera.parseRecordingCameraShape, 'function');
  for (const shape of ['rectangle', 'rounded', 'circle']) assert.equal(camera.parseRecordingCameraShape(shape), shape);
  for (const value of [null, 'ellipse', '', 1, {}]) assert.throws(() => camera.parseRecordingCameraShape(value), /摄像头/);
  const box = { x: 10, y: 20, width: 80, height: 60 }, source = { width: 160, height: 90 };
  assert.deepEqual(camera.recordingCameraLayout(box, source, 'circle'), { box: { x: 20, y: 20, width: 60, height: 60 }, crop: { x: 35, y: 0, width: 90, height: 90 } });
  assert.deepEqual(camera.recordingCameraLayout(box, source, 'rounded'), { box: { x: 10, y: 28, width: 80, height: 45 }, crop: { x: 0, y: 0, width: 160, height: 90 } });
  for (const shape of ['rectangle', 'rounded', 'circle'] as const) {
    const mask = camera.recordingCameraMask(60, 60, shape);
    assert.equal(mask.length, 60 * 60 * 4);
    assert.equal(mask[3], 255);
    assert.equal(mask[0], shape === 'rectangle' ? 255 : 0);
    assert.equal(mask[(30 * 60 + 30) * 4], 255);
  }
});

test('the explicit pause boundary resets every retained pointer and click view', () => {
  const events = [{ at: 100, type: 'click', x: .5, y: .5 }, { at: 200, type: 'pause' }] as const;
  assert.ok(recordingClickPath(events, timeline.segments)(199));
  assert.equal(recordingClickPath(events, timeline.segments)(200), null);
  assert.ok(recordingCursorPath(events, timeline.segments, 0)(199));
  assert.equal(recordingCursorPath(events, timeline.segments, 0)(200), null);
  assert.deepEqual(recordingCursorState(events, 200), { pointer: null, click: null });
});

test('quality presets retain exact standard settings while mapping bounded low/high encoding and GIF profiles', () => {
  assert.equal(typeof quality.recordingQualityPreset, 'function');
  assert.deepEqual(quality.recordingQualityPreset(), { bitsPerSecond: 6_000_000, mp4Bitrate: '6000k', gifFps: 12, gifWidth: 960, gifColors: 256 });
  assert.equal(quality.recordingQualityPreset('low').bitsPerSecond, 2_000_000);
  assert.equal(quality.recordingQualityPreset('high').bitsPerSecond, 12_000_000);
  for (const value of [null, 'best', '', 1, {}]) assert.throws(() => quality.parseRecordingQuality(value), /质量/);
  for (const value of ['low', 'standard', 'high'] as const) {
    assert.deepEqual(validateExport({ format: 'mp4', quality: value }, 1000), { format: 'mp4', quality: value });
    assert.deepEqual(validateExport({ format: 'gif', start: 0, duration: 1, quality: value }, 1000), { format: 'gif', start: 0, duration: 1, quality: value });
  }
  assert.throws(() => validateExport({ format: 'mp4', quality: 'best' }, 1000), /质量/);
});

test('new optional metadata uses v9/v10/v11 precedence without migrating v1–v8 or admitting unversioned pause events', () => {
  const original = parseRecordingProject(legacy); assert.equal(original.version, 1);
  assert.equal(defaultRecordingTimeline(original).shortcutAppearance, undefined);
  const variants = [
    { version: 9, effects: { ...effects, shortcutAppearance } },
    { version: 10, effects: { ...effects, cameraShape: 'circle' } },
  ];
  for (const value of variants) {
    const edit = { ...legacy.edit, effects: value.effects };
    assert.equal(recordingProjectVersion(edit), value.version);
    assert.doesNotThrow(() => parseRecordingProject({ ...legacy, version: value.version, edit }));
    assert.throws(() => parseRecordingProject({ ...legacy, edit }), /版本/);
  }
  const setup = parseRecordingProjectSetup({ ...legacy.video, effects: { ...effects, shortcutAppearance, cameraShape: 'circle' }, quality: 'high' });
  assert.equal(setup.quality, 'high');
  const upgraded = parseRecordingProject({ ...legacy, version: 11, video: { ...legacy.video, quality: 'high' },
    events, edit: { ...legacy.edit, effects: { ...effects, shortcutAppearance, cameraShape: 'circle' } } });
  const initial = defaultRecordingTimeline(upgraded);
  assert.deepEqual(initial.shortcutAppearance, shortcutAppearance); assert.equal(initial.shortcuts, true); assert.equal(initial.camera.shape, 'circle'); assert.equal(initial.quality, 'high');
  assert.throws(() => parseRecordingProject({ ...legacy, events: [{ at: 0, type: 'pause' }] }), /版本|暂停/);
});

test('inactive timeline fields still validate, and missing shortcut events cannot be reconstructed', () => {
  const styled = { ...timeline, shortcuts: true, shortcutAppearance, camera: { ...timeline.camera, shape: 'circle' }, quality: 'low' };
  assert.doesNotThrow(() => parseRecordingTimeline(styled, 2000, true, [...events]));
  assert.throws(() => parseRecordingTimeline(styled, 2000, true, []), /快捷键/);
  assert.throws(() => parseRecordingTimeline({ ...styled, shortcuts: false, shortcutAppearance: {} }, 2000, true, []), /快捷键/);
  assert.throws(() => parseRecordingTimeline({ ...styled, camera: { ...styled.camera, shape: 'ellipse' } }, 2000, true, [...events]), /摄像头/);
  assert.throws(() => parseRecordingTimeline({ ...styled, quality: 'best' }, 2000, true, [...events]), /质量/);
});

test('atomic batch persistence reopens all fields and refuses stale clients stripping each configured layer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-customization-store-'));
  try {
    const store = new RecordingProjectStore(root), bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    const id = await store.begin({ ...legacy.video, effects: { ...effects, shortcutAppearance, cameraShape: 'circle' }, quality: 'high' });
    for (const role of ['master', 'screen', 'camera'] as const) await store.append(id, role, bytes);
    await store.finish(id, 2000, [...events]);
    const project = await store.load(id); assert.equal(project.version, 11);
    const defaults = defaultRecordingTimeline(project), original = await readFile(join(root, id, 'project.json'));
    for (const key of ['shortcutAppearance', 'shortcuts', 'quality'] as const) {
      await assert.rejects(store.save(id, { ...project.edit, timeline: { ...defaults, [key]: undefined } }, 0), /快捷键|质量/);
    }
    await assert.rejects(store.save(id, { ...project.edit, timeline: { ...defaults, camera: { ...defaults.camera, shape: undefined } } }, 0), /摄像头/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), original);
    const saved = await store.save(id, { ...project.edit, timeline: defaultRecordingTimeline(project) }, 0);
    assert.deepEqual((await new RecordingProjectStore(root).load(id)).edit, saved.edit);
    const before = await readFile(join(root, id, 'project.json'));
    for (const key of ['shortcutAppearance', 'quality'] as const) {
      await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...saved.edit.timeline, [key]: undefined } }, 1), /快捷键|质量/);
    }
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...saved.edit.timeline, camera: { ...saved.edit.timeline!.camera, shape: undefined } } }, 1), /摄像头/);
    await assert.rejects(store.save(id, { ...saved.edit, effects }, 1), /快捷键|摄像头/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    assert.deepEqual(await readFile(join(root, id, 'master.webm')), Buffer.from(bytes));
  } finally { await rm(root, { recursive: true, force: true }); }
});
