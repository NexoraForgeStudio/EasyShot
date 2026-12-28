import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as click from '../src/shared/recording-click.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { parseRecordingProject, parseRecordingProjectSetup, recordingProjectVersion } from '../src/shared/recording-project.ts';
import { RecordingProjectStore } from '../electron/recording-projects.ts';
import { recordingRenderGraph } from '../electron/recording-render.ts';

const appearance = { color: '#40c080', diameter: 32, shape: 'outline', animation: 'expand-fade' } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: true, shortcuts: false, zoom: false } as const;
const events = [{ at: 100, type: 'click', x: .25, y: .5 }, { at: 200, type: 'click', x: .75, y: .5 }, { at: 400, type: 'pointer-leave' },
  { at: 900, type: 'click', x: 1, y: 0 }] as const;
const timeline = { source: 'screen', segments: [{ start: 0, end: 1200 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: false, clicks: true, size: 24, color: '#ff0000' } } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-19T00:00:00.000Z', durationMs: 1200, video: { width: 320, height: 180, fps: 30 },
  assets: { master: asset, screen: asset }, events, edit: { trim: { start: 0, end: 1200 }, effects } };

test('click appearance strictly validates complete bounded settings even while effects are hidden', () => {
  assert.equal(typeof click.parseRecordingClickAppearance, 'function');
  assert.deepEqual(click.parseRecordingClickAppearance({ ...appearance, color: '#40C080' }), appearance);
  for (const diameter of [8, 128]) assert.equal(click.parseRecordingClickAppearance({ ...appearance, diameter }).diameter, diameter);
  for (const invalid of [null, [], {}, { ...appearance, color: '#fff' }, { ...appearance, diameter: 7 }, { ...appearance, diameter: 129 },
    { ...appearance, diameter: 8.5 }, { ...appearance, diameter: NaN }, { ...appearance, opacity: .5 }, { ...appearance, shape: 'square' }, { ...appearance, animation: 'none' }]) {
    assert.throws(() => click.parseRecordingClickAppearance(invalid), /点击/);
    assert.throws(() => parseRecordingTimeline({ ...timeline, clickAppearance: invalid, cursor: { ...timeline.cursor, clicks: false } }, 1200, false, [...events]), /点击/);
  }
});

test('explicit click settings require v8; old projects read without migration and new defaults propagate independently', () => {
  assert.equal(parseRecordingProject(project).version, 1);
  assert.equal(defaultRecordingTimeline(parseRecordingProject(project)).clickAppearance, undefined);
  const edit = { ...project.edit, effects: { ...effects, clickAppearance: appearance } };
  assert.equal(recordingProjectVersion(edit), 8);
  const parsed = parseRecordingProject({ ...project, version: 8, edit });
  assert.deepEqual(defaultRecordingTimeline(parsed).clickAppearance, appearance);
  assert.equal(defaultRecordingTimeline(parsed).cursor.color, '#ffd54a');
  assert.throws(() => parseRecordingProject({ ...project, edit }), /版本/);
  assert.throws(() => parseRecordingProject({ ...project, version: 8 }), /版本/);
  assert.deepEqual(parseRecordingProjectSetup({ ...project.video, effects: edit.effects }).effects.clickAppearance, appearance);
  assert.deepEqual(click.defaultRecordingClickAppearance(), { color: '#ffd54a', diameter: 32, shape: 'outline', animation: 'expand-fade' });
});

test('the latest click is exact, half-open, seekable and clears at pause or each reordered cut boundary', () => {
  assert.equal(typeof click.recordingClickPath, 'function');
  const path = click.recordingClickPath(events, timeline.segments);
  assert.equal(path(99), null);
  assert.deepEqual(path(100), { x: .25, y: .5, age: 0 });
  assert.deepEqual(path(399), { x: .75, y: .5, age: 199 });
  assert.equal(path(400), null);
  assert.deepEqual(path(900), { x: 1, y: 0, age: 0 });
  assert.deepEqual(path(200), { x: .75, y: .5, age: 0 });
  const clipped = click.recordingClickPath(events, [{ start: 1000, end: 1200 }, { start: 150, end: 300 }, { start: 0, end: 150 }]);
  assert.equal(clipped(1000), null);
  assert.equal(clipped(150), null);
  assert.deepEqual(clipped(200), { x: .75, y: .5, age: 0 });
  const duration = click.recordingClickPath([{ at: 0, type: 'click', x: .5, y: .5 }], [{ start: 0, end: 1000 }]);
  assert.ok(duration(649)); assert.equal(duration(650), null);
});

test('shared click rasters distinguish fill/outline, keep static pixels and expand/fade without changing their hotspot', () => {
  assert.equal(typeof click.recordingClickPixels, 'function');
  const at = (pixels: Uint8Array, x: number, y: number) => [...pixels.slice((y * 66 + x) * 4, (y * 66 + x + 1) * 4)];
  const filled = { ...appearance, shape: 'filled', animation: 'static' } as const;
  const start = click.recordingClickPixels(filled, 0);
  assert.deepEqual(at(start, 33, 33), [64, 192, 128, 255]);
  assert.deepEqual(at(start, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(start, click.recordingClickPixels(filled, 649));
  assert.ok(click.recordingClickPixels(filled, 650).every(value => value === 0));
  const outline = click.recordingClickPixels(appearance, 0), expanded = click.recordingClickPixels(appearance, 325);
  assert.equal(at(outline, 33, 33)[3], 0);
  assert.equal(at(outline, 48, 33)[3], 255);
  assert.equal(at(expanded, 48, 33)[3], 0);
  assert.equal(at(expanded, 56, 33)[3], 128);
});

test('atomic v8 persistence preserves both independent settings and rejects dropping them without touching assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-click-store-'));
  try {
    const store = new RecordingProjectStore(root), header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    const id = await store.begin({ ...project.video, effects: { ...effects, clickAppearance: appearance } });
    for (const role of ['master', 'screen'] as const) await store.append(id, role, header);
    await store.finish(id, 1200, [...events]);
    const loaded = await store.load(id);
    assert.equal(loaded.version, 8);
    const saved = await store.save(id, { ...loaded.edit, timeline: { ...timeline, clickAppearance: appearance } }, 0);
    assert.deepEqual((await new RecordingProjectStore(root).load(id)).edit, saved.edit);
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline } }, 1), /点击/);
    await assert.rejects(store.save(id, { ...saved.edit, effects }, 1), /点击/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    assert.deepEqual(await readFile(join(root, id, 'screen.webm')), Buffer.from(header));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('new click graph uses an independent circle sprite only when enabled, leaving master and off graphs exact', () => {
  const legacy = recordingRenderGraph(project.video, events, timeline, false);
  const active = recordingRenderGraph(project.video, events, { ...timeline, clickAppearance: appearance }, false);
  assert.match(active.graph, /overlay@click/);
  assert.doesNotMatch(active.graph, /drawbox@click/);
  assert.ok(active.clickCommands.length > 0);
  for (const source of ['screen', 'master'] as const) {
    const off = { ...timeline, source, cursor: { ...timeline.cursor, clicks: false } };
    const a = recordingRenderGraph(project.video, events, off, false), b = recordingRenderGraph(project.video, events, { ...off, clickAppearance: appearance }, false);
    assert.equal(a.graph, b.graph); assert.equal(a.commands, b.commands); assert.equal(b.clickCommands, '');
  }
  assert.match(legacy.graph, /drawbox@click/);
});
