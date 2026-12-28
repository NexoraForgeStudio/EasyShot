import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-timeline.ts', import.meta.url);
  assert.ok(existsSync(path), 'non-destructive multi-segment recording timeline is missing');
  return import(path.href);
}
const events = [
  { at: 100, type: 'pointer', x: 0.25, y: 0.5 },
  { at: 300, type: 'click', x: 0.4, y: 0.6 },
  { at: 800, type: 'pointer-leave' },
  { at: 1200, type: 'pointer', x: 0.75, y: 0.5 },
] as const;
const timeline = {
  source: 'screen', segments: [{ start: 0, end: 600 }, { start: 1600, end: 2200 }],
  camera: { visible: true, x: 0.02, y: 0.65, width: 0.23, height: 0.32 },
  cursor: { visible: true, clicks: true, size: 20, color: '#ffd54a' },
};

test('source and output clocks round-trip reordered segments with speed and reversal', async () => {
  const { timelineSourceTime, recordingOutputTime } = await api();
  for (const reverse of [false, true]) {
    const reordered = { segments: [{ start: 1600, end: 2200 }, { start: 0, end: 600 }], speed: 2, reverse };
    for (const output of [0, 100, 299, 301, 400, 599]) {
      assert.equal(recordingOutputTime(reordered, timelineSourceTime(reordered, output)), output);
    }
  }
});

test('timeline validates ordered output, at most 64 disjoint source ranges and exact 100ms minimums', async () => {
  const { parseRecordingTimeline, timelineDuration } = await api();
  assert.deepEqual(parseRecordingTimeline(timeline, 3000, true, [...events]), timeline);
  assert.equal(timelineDuration(timeline), 1200);
  const reversed = { ...timeline, segments: [...timeline.segments].reverse() };
  assert.deepEqual(parseRecordingTimeline(reversed, 3000, true, [...events]).segments, reversed.segments);
  assert.doesNotThrow(() => parseRecordingTimeline({ ...timeline, segments: [{ start: 0, end: 100 }] }, 3000, true, [...events]));
  for (const segments of [
    [], [{ start: 0, end: 99 }], [{ start: -1, end: 100 }], [{ start: 0, end: 10001 }],
    [{ start: 0, end: 500 }, { start: 400, end: 600 }],
    Array.from({ length: 65 }, (_, i) => ({ start: i * 100, end: (i + 1) * 100 })),
  ]) assert.throws(() => parseRecordingTimeline({ ...timeline, segments }, 10000, true, [...events]));
  assert.doesNotThrow(() => parseRecordingTimeline({ ...timeline, segments: Array.from({ length: 64 }, (_, i) => ({ start: i * 100, end: (i + 1) * 100 })) }, 10000, true, [...events]));
});

test('timeline settings reject missing sources, unrecorded cursor data, invalid colors, unknown fields and out-of-frame camera boxes', async () => {
  const { parseRecordingTimeline } = await api();
  assert.throws(() => parseRecordingTimeline(timeline, 3000, false, [...events]), /摄像头/);
  assert.throws(() => parseRecordingTimeline(timeline, 3000, true, []), /鼠标|光标|事件/);
  for (const value of [
    { ...timeline, source: '../master' }, { ...timeline, path: '/private/asset' },
    { ...timeline, camera: { ...timeline.camera, x: 0.9 } },
    { ...timeline, cursor: { ...timeline.cursor, color: 'red;movie=/private/file' } },
    { ...timeline, cursor: { ...timeline.cursor, size: 97 } },
  ]) assert.throws(() => parseRecordingTimeline(value, 3000, true, [...events]));
});

test('split/delete/reorder preserve exact source coordinates without mutating the original ranges', async () => {
  const { splitRecordingSegment, removeRecordingSegment, moveRecordingSegment } = await api();
  const original = [{ start: 0, end: 1000 }];
  const split = splitRecordingSegment(original, 0, 400);
  assert.deepEqual(split, [{ start: 0, end: 400 }, { start: 400, end: 1000 }]);
  assert.deepEqual(original, [{ start: 0, end: 1000 }]);
  assert.throws(() => splitRecordingSegment(original, 0, 99), /100/);
  assert.deepEqual(moveRecordingSegment(split, 0, 1), [...split].reverse());
  assert.deepEqual(removeRecordingSegment(split, 0), [{ start: 400, end: 1000 }]);
  assert.throws(() => removeRecordingSegment(original, 0), /至少|最后/);
});

test('output-to-source mapping uses half-open ranges and preserves exact cut boundaries and user order', async () => {
  const { timelineSourceTime } = await api();
  assert.equal(timelineSourceTime(timeline, 0), 0);
  assert.equal(timelineSourceTime(timeline, 599), 599);
  assert.equal(timelineSourceTime(timeline, 600), 1600);
  assert.equal(timelineSourceTime(timeline, 1199), 2199);
  assert.equal(timelineSourceTime(timeline, 1200), 2200);
  assert.throws(() => timelineSourceTime(timeline, 1201));
});

test('cursor replay retains prior state across cuts, respects pointer exits and expires click effects on the source clock', async () => {
  const { recordingCursorState } = await api();
  assert.deepEqual(recordingCursorState([...events], 50), { pointer: null, click: null });
  assert.deepEqual(recordingCursorState([...events], 400), { pointer: { x: 0.4, y: 0.6 }, click: { x: 0.4, y: 0.6 } });
  assert.deepEqual(recordingCursorState([...events], 900), { pointer: null, click: { x: 0.4, y: 0.6 } });
  assert.deepEqual(recordingCursorState([...events], 1000), { pointer: null, click: null });
  assert.deepEqual(recordingCursorState([...events], 1500), { pointer: { x: 0.75, y: 0.5 }, click: null });
});
