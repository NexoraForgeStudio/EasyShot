import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { RecordingProjectEvent, RecordingZoom } from '../src/shared/model.ts';

async function api() {
  const path = new URL('../src/shared/recording-composition.ts', import.meta.url);
  assert.ok(existsSync(path), 'the smooth-follow zoom engine is missing');
  return import(path.href);
}
const pointer = (at: number, x: number, y = 0.5): RecordingProjectEvent => ({ at, type: 'pointer', x, y });
// Ten samples a second keeps every smoothing number below checkable by hand.
const FPS = 10;
const smooth = (over: Partial<RecordingZoom> = {}): RecordingZoom => ({
  start: 0, end: 1000, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: true, followSpeed: 0.55, focusMargin: 0.2, ...over,
});

test('a smooth-follow interval eases from its own centre toward the cursor instead of snapping to it', async () => {
  const { recordingZoomFocusPath } = await api();
  const path = recordingZoomFocusPath(smooth(), [pointer(0, 0.9)], FPS);
  assert.equal(path.length, 11);
  assert.deepEqual(path.map(sample => sample.at), Array.from({ length: 11 }, (_, frame) => frame * 100));
  // A 2x crop can never be centred past 0.75, so the path chases that bound rather than the raw 0.9.
  assert.ok(path[0].x > 0.5 && path[0].x < 0.75, `first sample ${path[0].x} should lag behind the cursor`);
  assert.ok(path.every((sample, index) => !index || sample.x > path[index - 1].x), 'the centre must approach the cursor monotonically');
  assert.ok(Math.abs(path[10].x - 0.7) < 0.002, `settled centre ${path[10].x} should rest on the crop bound`);
  for (const sample of path) assert.equal(sample.y, 0.5);
});

test('the focus margin keeps the centre completely still while the cursor stays inside the safe area', async () => {
  const { recordingZoomFocusPath } = await api();
  const wide = recordingZoomFocusPath(smooth({ focusMargin: 0.8 }), [pointer(0, 0.65)], FPS);
  for (const sample of wide) assert.equal(sample.x, 0.5);
  const tight = recordingZoomFocusPath(smooth({ focusMargin: 0.2 }), [pointer(0, 0.65)], FPS);
  assert.ok(Math.abs(tight[10].x - 0.6) < 0.002, `settled centre ${tight[10].x} should rest one safe area short of the cursor`);
});

test('a higher follow speed converges sooner and the centre never slides past the crop bounds', async () => {
  const { recordingZoomFocusPath } = await api();
  const fast = recordingZoomFocusPath(smooth({ followSpeed: 1 }), [pointer(0, 0.9)], FPS);
  const slow = recordingZoomFocusPath(smooth({ followSpeed: 0.2 }), [pointer(0, 0.9)], FPS);
  assert.ok(fast[3].x > slow[3].x, `fast ${fast[3].x} should lead slow ${slow[3].x}`);
  // An interval authored on the very edge still has to open inside the crop it can produce.
  const extreme = recordingZoomFocusPath(smooth({ scale: 4, x: 1, y: 0 }), [pointer(0, 0.99, 0.99)], FPS);
  for (const sample of extreme) {
    assert.ok(sample.x >= 0.125 && sample.x <= 0.875, `centre ${sample.x} left the 4x crop bounds`);
    assert.ok(sample.y >= 0.125 && sample.y <= 0.875, `centre ${sample.y} left the 4x crop bounds`);
  }
});

test('the path is deterministic, follows the last retained cursor position and holds the centre without any position', async () => {
  const { recordingZoomFocusPath } = await api(), events = [pointer(0, 0.2), pointer(500, 0.6)];
  assert.deepEqual(recordingZoomFocusPath(smooth(), events, FPS), recordingZoomFocusPath(smooth(), events, FPS));
  const tracked = recordingZoomFocusPath(smooth({ focusMargin: 0 }), events, FPS);
  assert.ok(tracked[4].x < 0.3, `centre ${tracked[4].x} should still hold the first cursor position`);
  assert.ok(tracked[10].x > tracked[5].x && Math.abs(tracked[10].x - 0.6) < 0.01, `settled centre ${tracked[10].x} should reach the later cursor`);
  for (const sample of recordingZoomFocusPath(smooth(), [], FPS)) assert.equal(sample.x, 0.5);
});

test('manual and legacy follow intervals build no focus path, so saved projects keep instant cursor zooms', async () => {
  const { buildRecordingZoomFocusPaths } = await api();
  const legacy: RecordingZoom = { start: 0, end: 1000, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: true };
  const paths = buildRecordingZoomFocusPaths([smooth(), legacy, smooth({ follow: false, x: 0.2, y: 0.8 })], [pointer(0, 0.9)], FPS);
  assert.equal(paths.length, 3);
  assert.ok(paths[0].length === 11);
  assert.equal(paths[1], undefined);
  assert.equal(paths[2], undefined);
});

test('the centre bounds are exactly the range a crop of this scale can stay inside', async () => {
  const { recordingZoomCentreBounds } = await api();
  // A 1x crop is the whole frame, so its only legal centre is the middle; a 2x crop may reach a quarter in.
  assert.deepEqual(recordingZoomCentreBounds(1), { lo: 0.5, hi: 0.5 });
  assert.deepEqual(recordingZoomCentreBounds(2), { lo: 0.25, hi: 0.75 });
  assert.deepEqual(recordingZoomCentreBounds(4), { lo: 0.125, hi: 0.875 });
});

test('recordingZoomAt samples the precomputed path for smooth intervals and keeps the pointer for legacy ones', async () => {
  const { recordingZoomAt, buildRecordingZoomFocusPaths } = await api();
  const interval = smooth({ start: 200, end: 1800, transition: 400, focusMargin: 0 }), events = [pointer(200, 0.9, 0.1)];
  const paths = buildRecordingZoomFocusPaths([interval], events);
  const at = recordingZoomAt([interval], 200, undefined, paths);
  assert.equal(at.scale, 1);
  assert.ok(at.x > 0.5 && at.x < 0.75, `sampled centre ${at.x} should ease from 0.5`);
  assert.ok(at.y > 0.25 && at.y < 0.5, `sampled centre ${at.y} should ease from 0.5`);
  // The ramp still owns the scale, and a path outranks the raw pointer it replaced.
  assert.equal(recordingZoomAt([interval], 700, { x: 0.9, y: 0.1 }, paths).scale, 2);
  assert.notDeepEqual(recordingZoomAt([interval], 700, { x: 0.9, y: 0.1 }, paths), { scale: 2, x: 0.9, y: 0.1 });
  const legacy: RecordingZoom = { start: 200, end: 1800, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: true };
  assert.deepEqual(recordingZoomAt([legacy], 700, { x: 0.9, y: 0.1 }, buildRecordingZoomFocusPaths([legacy], events)), { scale: 2, x: 0.9, y: 0.1 });
});
