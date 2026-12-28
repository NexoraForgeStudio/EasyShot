import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingCursorPixels } from '../src/shared/recording-cursor.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { parseRecordingProject } from '../src/shared/recording-project.ts';
import { recordingRenderGraph } from '../electron/recording-render.ts';

const events = [{ at: 0, type: 'pointer', x: .4, y: .5 }, { at: 500, type: 'click', x: .5, y: .5 }] as const;
const timeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: true, clicks: false, size: 24, color: '#f040a0', smoothing: 120 } } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 5, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-19T00:00:00.000Z', durationMs: 1000, video: { width: 320, height: 180, fps: 30 }, assets: { master: asset, screen: asset },
  cursorCapture: 'independent', events, edit: { trim: { start: 0, end: 1000 }, effects, timeline } };

test('dot and crosshair are distinct original transparent rasters with colored center hotspots', () => {
  const dot = recordingCursorPixels(24, '#f040a0', 'dot'), cross = recordingCursorPixels(24, '#f040a0', 'crosshair');
  const pixel = (rgba: Uint8Array, x: number, y: number) => [...rgba.slice((y * 24 + x) * 4, (y * 24 + x + 1) * 4)];
  for (const rgba of [dot, cross]) {
    assert.deepEqual(pixel(rgba, 0, 0), [0, 0, 0, 0]);
    assert.deepEqual(pixel(rgba, 12, 12), [240, 64, 160, 255]);
    assert.equal(rgba.length, 24 * 24 * 4);
  }
  assert.deepEqual(pixel(dot, 0, 12), [0, 0, 0, 0]);
  assert.deepEqual(pixel(cross, 0, 12), [0, 0, 0, 255]);
  assert.notDeepEqual(dot, cross);
  assert.deepEqual(recordingCursorPixels(24, '#ffffff'), recordingCursorPixels(24, '#ffffff', 'arrow'));
});

test('hotspots use the arrow tip or integer centers, and invalid shapes are rejected even when hidden', async () => {
  const api = await import('../src/shared/recording-cursor.ts');
  assert.equal(typeof api.recordingCursorHotspot, 'function');
  for (const size of [4, 23, 24, 96]) {
    assert.deepEqual(api.recordingCursorHotspot(size, 'arrow'), { x: 0, y: 0 });
    for (const shape of ['dot', 'crosshair'] as const) {
      assert.deepEqual(api.recordingCursorHotspot(size, shape), { x: Math.floor(size / 2), y: Math.floor(size / 2) });
      assert.equal(recordingCursorPixels(size, '#ffffff', shape).length, size * size * 4);
    }
  }
  for (const shape of ['native', '', null, {}, 1]) {
    assert.throws(() => Reflect.apply(recordingCursorPixels, undefined, [24, '#ffffff', shape]), /光标/);
    assert.throws(() => parseRecordingTimeline({ ...timeline, cursor: { ...timeline.cursor, visible: false, shape } }, 1000, false, events, 'independent'), /光标/);
  }
});

test('explicit appearances require v6 and proven independent capture; v5 default arrow does not migrate on read', () => {
  assert.equal(parseRecordingProject(project).version, 5);
  assert.equal(defaultRecordingTimeline(parseRecordingProject(project)).cursor.shape, undefined);
  for (const shape of ['arrow', 'dot', 'crosshair'] as const) {
    const edit = { ...project.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, shape } } };
    assert.doesNotThrow(() => parseRecordingProject({ ...project, version: 6, edit }));
    assert.equal(parseRecordingProject({ ...project, version: 6, edit }).edit.timeline?.cursor.shape, shape);
    assert.throws(() => parseRecordingProject({ ...project, edit }), /版本/);
    assert.throws(() => parseRecordingProject({ ...project, version: 6, cursorCapture: undefined, edit }), /光标/);
  }
  assert.throws(() => parseRecordingProject({ ...project, version: 6 }), /版本|光标/);
  const { smoothing: _, ...legacy } = timeline.cursor;
  assert.throws(() => parseRecordingTimeline({ ...timeline, cursor: { ...legacy, shape: 'dot' } }, 1000, false, events), /光标/);
});

test('centered styles subtract hotspots after zoom projection without changing the trajectory or click timing', () => {
  const composition = { enabled: false, aspect: 'native', width: 320,
    frame: { background: 'transparent', color: '#ffffff', colorEnd: '#ffffff', padding: 0, radius: 0, shadow: 'none' },
    zooms: [{ start: 0, end: 1000, scale: 2, transition: 0, x: .5, y: .5, follow: false }] } as const;
  for (const shape of ['dot', 'crosshair'] as const) {
    const result = recordingRenderGraph(project.video, events, { ...timeline, composition, cursor: { ...timeline.cursor, shape } }, false, undefined, 'independent');
    assert.match(result.graph, /overlay@cursor=x=84:y=78/);
    assert.match(result.cursorCommands, /0\.466 overlay@cursor x 148, overlay@cursor y 78;/);
    assert.doesNotMatch(result.graph, /drawbox@cursor/);
    assert.ok(result.graph.indexOf('crop@zoom') < result.graph.indexOf('overlay@cursor'));
  }
});

test('master source keeps an inactive appearance setting but never redraws its burned cursor', () => {
  const { smoothing: _, ...cursor } = timeline.cursor;
  const master = { ...timeline, source: 'master', cursor: { ...cursor, shape: 'dot' } } as const;
  assert.equal(parseRecordingTimeline(master, 1000, false, events, 'independent').cursor.shape, 'dot');
  const result = recordingRenderGraph(project.video, events, master, false, undefined, 'independent');
  assert.doesNotMatch(result.graph, /overlay@cursor|drawbox@cursor/);
  assert.equal(result.cursorCommands, '');
  assert.throws(() => recordingRenderGraph(project.video, events, master, false), /光标/);
});

test('center hotspots clip at source edges without shifting clicks inward and still hide across reversed cuts', () => {
  const edgeEvents = [{ at: 0, type: 'pointer', x: 0, y: 0 }, { at: 500, type: 'click', x: 1, y: 1 }, { at: 750, type: 'pointer-leave' }] as const;
  for (const shape of ['dot', 'crosshair'] as const) for (const size of [4, 23, 96]) {
    const half = Math.floor(size / 2);
    const result = recordingRenderGraph(project.video, edgeEvents, { ...timeline, segments: [{ start: 500, end: 1000 }, { start: 0, end: 500 }],
      cursor: { ...timeline.cursor, smoothing: 0, shape, size } }, false, undefined, 'independent');
    assert.ok(result.graph.includes(`overlay@cursor=x=${-half}:y=${-half}`));
    assert.ok(result.cursorCommands.includes(`0.466 overlay@cursor x ${319 - half}, overlay@cursor y ${179 - half};`));
    assert.match(result.cursorCommands, /0\.733 overlay@cursor x -10000, overlay@cursor y -10000;/);
    const hidden = recordingRenderGraph(project.video, edgeEvents, { ...timeline, cursor: { ...timeline.cursor, shape, size, visible: false } }, false, undefined, 'independent');
    assert.doesNotMatch(hidden.graph, /overlay@cursor|drawbox@cursor/);
    assert.equal(hidden.cursorCommands, '');
  }
});
