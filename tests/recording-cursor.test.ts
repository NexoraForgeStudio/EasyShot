import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { RecordingProjectEvent } from '../src/shared/model.ts';
import { parseRecordingProjectSetup, parseRecordingProject } from '../src/shared/recording-project.ts';
import { parseRecordingTimeline, defaultRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { recordingRenderGraph } from '../electron/recording-render.ts';

async function api() {
  const path = new URL('../src/shared/recording-cursor.ts', import.meta.url);
  assert.ok(existsSync(path), 'Independent cursor trajectory smoothing is implemented');
  return import(path.href);
}
const events: RecordingProjectEvent[] = Array.from({ length: 21 }, (_, i) => ({ at: i * 50, type: 'pointer',
  x: .1 + i * .035, y: .5 + (i % 2 ? .025 : -.025) }));
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const timeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: true, clicks: false, size: 24, color: '#ffffff', smoothing: 120 } } as const;

test('smoothing measurably removes jitter, remains bounded and is deterministic under arbitrary seek order', async () => {
  const { recordingCursorPath } = await api(), path = recordingCursorPath(events, timeline.segments, 120);
  let rawError = 0, smoothError = 0;
  for (let i = 2; i < 19; i++) {
    const a = path(i * 50)!; rawError += .025 ** 2; smoothError += (a.y - .5) ** 2;
    assert.ok(a.x >= .1 && a.x <= .8 && a.y >= .475 && a.y <= .525);
    assert.deepEqual(path(i * 50), a);
  }
  assert.ok(smoothError < rawError * .3, `Jitter energy must fall by at least 70%: ${smoothError}/${rawError}`);
  assert.deepEqual(path(0), { x: .1, y: .475 });
  assert.deepEqual(path(1000), { x: .8, y: .475 });
  const late = path(733); path(25); assert.deepEqual(path(733), late);
});

test('disabled smoothing preserves held original samples exactly; clicks remain exact spatial anchors', async () => {
  const { recordingCursorPath } = await api();
  const clicked: RecordingProjectEvent[] = [...events.slice(0, 10), { at: 500, type: 'click', x: .8, y: .2 }, ...events.slice(11)];
  const raw = recordingCursorPath(clicked, timeline.segments, 0), smooth = recordingCursorPath(clicked, timeline.segments, 120);
  assert.deepEqual(raw(499), { x: events[9].type === 'pointer' ? events[9].x : 0, y: .525 });
  assert.deepEqual(smooth(500), { x: .8, y: .2 });
  assert.equal(raw(-1), null);
  assert.throws(() => recordingCursorPath(events, timeline.segments, NaN), /平滑/);
  assert.throws(() => recordingCursorPath(events, timeline.segments, 301), /平滑/);
});

test('leaves, recording pauses/gaps and reordered cuts never interpolate across a discontinuity', async () => {
  const { recordingCursorPath } = await api();
  const input: RecordingProjectEvent[] = [{ at: 0, type: 'pointer', x: .1, y: .2 },
    { at: 100, type: 'pointer-leave' }, { at: 200, type: 'pointer', x: .9, y: .8 },
    { at: 900, type: 'pointer', x: .2, y: .3 }, { at: 1000, type: 'pointer', x: .4, y: .5 }];
  const path = recordingCursorPath(input, [{ start: 900, end: 1000 }, { start: 0, end: 250 }], 120);
  assert.deepEqual(path(0), { x: .1, y: .2 });
  assert.equal(path(150), null);
  assert.deepEqual(path(200), { x: .9, y: .8 });
  assert.deepEqual(path(900), { x: .2, y: .3 });
  assert.equal(path(500), null);
});

test('independent arrow raster has a transparent background, dark outline and configured fill rather than a hint box', async () => {
  const { recordingCursorPixels } = await api();
  const pixels = recordingCursorPixels(24, '#ffffff');
  const pixel = (x: number, y: number) => [...pixels.slice((y * 24 + x) * 4, (y * 24 + x + 1) * 4)];
  assert.equal(pixels.length, 24 * 24 * 4);
  assert.deepEqual(pixel(23, 23), [0, 0, 0, 0]);
  assert.deepEqual(pixel(2, 6), [255, 255, 255, 255]);
  assert.equal(pixel(0, 6)[0], 0);
  assert.ok(pixel(0, 6)[3] > 0);
  assert.throws(() => recordingCursorPixels(0, '#ffffff'), /光标/);
});
test('new provenance and smoothing require version 5 and old projects retain their exact timeline defaults', () => {
  assert.equal(parseRecordingProjectSetup({ width: 320, height: 180, fps: 30, effects, cursorCapture: 'independent' }).cursorCapture, 'independent');
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const project = { format: 'easyshot-recording', version: 5, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-19T00:00:00.000Z', durationMs: 1000, video: { width: 320, height: 180, fps: 30 }, assets: { master: asset, screen: asset },
    cursorCapture: 'independent', events, edit: { trim: { start: 0, end: 1000 }, effects, timeline } };
  assert.equal(parseRecordingProject(project).cursorCapture, 'independent');
  assert.throws(() => parseRecordingProject({ ...project, version: 4 }), /版本/);
  assert.throws(() => parseRecordingProject({ ...project, cursorCapture: undefined }), /光标|平滑/);
  assert.throws(() => parseRecordingProject({ ...project, events: [], edit: { trim: { start: 0, end: 1000 }, effects } }), /轨迹/);
  assert.throws(() => parseRecordingTimeline(timeline, 1000, false, events), /光标|平滑/);
  const parsed = parseRecordingProject(project);
  assert.deepEqual(defaultRecordingTimeline({ ...parsed, edit: { ...parsed.edit, timeline: undefined } }).cursor.smoothing, 120);
  const legacy = parseRecordingProject({ ...project, version: 1, cursorCapture: undefined, edit: { trim: { start: 0, end: 1000 }, effects } });
  assert.equal(defaultRecordingTimeline(legacy).source, 'master');
  assert.equal(defaultRecordingTimeline(legacy).cursor.smoothing, undefined);
});

test('smooth arrow commands run per source frame, never replace legacy hints and reject unprovenance smoothing', () => {
  const video = { width: 320, height: 180, fps: 30 };
  assert.throws(() => recordingRenderGraph(video, events, timeline, false), /光标|平滑/);
  const result = recordingRenderGraph(video, events, timeline, false, undefined, 'independent');
  assert.match(result.graph, /overlay@cursor/);
  assert.doesNotMatch(result.graph, /drawbox@cursor/);
  assert.ok(result.cursorCommands.split('\n').length > 21);
  assert.match(result.graph, /fps=30/);
});

test('independent cursor composites after zoom and projects its hotspot into the current viewport', () => {
  const result = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [{ at: 0, type: 'pointer', x: .4, y: .5 }], {
    ...timeline, cursor: { ...timeline.cursor, smoothing: 0 },
    composition: { enabled: false, aspect: 'native', width: 320,
      frame: { background: 'transparent', color: '#ffffff', colorEnd: '#ffffff', padding: 0, radius: 0, shadow: 'none' },
      zooms: [{ start: 0, end: 1000, scale: 2, transition: 0, x: .5, y: .5, follow: false }] },
  }, false, undefined, 'independent');
  assert.ok(result.graph.indexOf('crop@zoom') < result.graph.indexOf('overlay@cursor'), 'Zoom must consume its source frame before cursor framesync');
  assert.match(result.graph, /overlay@cursor=x=96:y=90/);
});

test('maximum retained events and a 30-minute 60-FPS timeline keep command count and bytes bounded', () => {
  const noisy: RecordingProjectEvent[] = Array.from({ length: 30000 }, (_, i) => ({ at: i * 60, type: 'pointer', x: (i % 20) / 20, y: .5 }));
  const result = recordingRenderGraph({ width: 1920, height: 1080, fps: 60 }, noisy, {
    ...timeline, segments: [{ start: 0, end: 1800000 }],
  }, false, undefined, 'independent');
  assert.ok(result.cursorCommands.split('\n').length <= 108000);
  assert.ok(Buffer.byteLength(result.cursorCommands) < 16 * 1024 * 1024);
});
