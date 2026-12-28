import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RecordingTimeline, RecordingZoom } from '../src/shared/model';

type Lane = typeof import('../src/shared/recording-zoom-lane.ts');
async function api(): Promise<Lane> { return import('../src/shared/recording-zoom-lane.ts'); }

const zoom = (over: Partial<RecordingZoom> = {}): RecordingZoom =>
  ({ start: 1000, end: 2000, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: false, ...over });
const timeline = (over: Partial<Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>> = {}): Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'> =>
  ({ segments: [{ start: 0, end: 3000 }], speed: 1, repeat: 1, reverse: false, ...over });

test('a range inside one forward segment lands on the output clock unchanged', async () => {
  const { recordingZoomSpans } = await api();
  assert.deepEqual(recordingZoomSpans(timeline(), [zoom()]), [
    { zoom: 0, sourceStart: 1000, sourceEnd: 2000, outputStart: 1000, outputEnd: 2000, speed: 1, reversed: false, limitStart: 0, limitEnd: 3000 },
  ]);
});

test('speed and repeat place the same source range on every pass it appears', async () => {
  const { recordingZoomSpans } = await api();
  const fast = recordingZoomSpans(timeline({ speed: 2 }), [zoom()]);
  assert.deepEqual(fast.map(span => [span.outputStart, span.outputEnd, span.speed]), [[500, 1000, 2]]);
  const twice = recordingZoomSpans(timeline({ repeat: 2 }), [zoom()]);
  assert.deepEqual(twice.map(span => [span.outputStart, span.outputEnd]), [[1000, 2000], [4000, 5000]]);
});

test('a range that crosses a cut becomes one span per retained piece', async () => {
  const { recordingZoomSpans } = await api();
  const spans = recordingZoomSpans(timeline({ segments: [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }] }), [zoom({ start: 500, end: 2500 })]);
  assert.deepEqual(spans.map(span => [span.sourceStart, span.sourceEnd, span.outputStart, span.outputEnd, span.limitStart, span.limitEnd]), [
    [500, 1000, 500, 1000, 0, 1000],
    [2000, 2500, 1000, 1500, 2000, 3000],
  ]);
});

test('ranges wholly inside a removed gap and switched-off ranges draw nothing', async () => {
  const { recordingZoomSpans } = await api();
  const cut = timeline({ segments: [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }] });
  assert.deepEqual(recordingZoomSpans(cut, [zoom({ start: 1200, end: 1800 })]), []);
  assert.deepEqual(recordingZoomSpans(timeline(), [zoom({ enabled: false })]), []);
});

test('a reversed timeline mirrors the span and reports the source running backwards', async () => {
  const { recordingZoomSpans } = await api();
  const spans = recordingZoomSpans(timeline({ reverse: true }), [zoom({ start: 500, end: 1500 })]);
  assert.deepEqual(spans.map(span => [span.outputStart, span.outputEnd, span.reversed]), [[1500, 2500, true]]);
  const forward = recordingZoomSpans(timeline(), [zoom({ start: 500, end: 1500 })]);
  assert.deepEqual(forward.map(span => [span.outputStart, span.outputEnd, span.reversed]), [[500, 1500, false]]);
});

test('dragging a span converts output movement back to the source clock of its own piece', async () => {
  const { recordingZoomMove } = await api();
  const spans = (await api()).recordingZoomSpans;
  const [span] = spans(timeline({ speed: 2 }), [zoom()]);
  // 400 output ms at 2× is 800 source ms, and the span may not leave its retained piece.
  assert.deepEqual(recordingZoomMove(span, 400), { sourceStart: 1800, sourceEnd: 2800 });
  assert.deepEqual(recordingZoomMove(span, 4000), { sourceStart: 2000, sourceEnd: 3000 });
  assert.deepEqual(recordingZoomMove(span, -4000), { sourceStart: 0, sourceEnd: 1000 });
  const [back] = spans(timeline({ reverse: true }), [zoom()]);
  // On a reversed pass, pushing the clip right on screen pulls the source backwards.
  assert.deepEqual(recordingZoomMove(back, 200), { sourceStart: 800, sourceEnd: 1800 });
});

test('resizing keeps the far edge and never drops a range below the parser minimum', async () => {
  const { recordingZoomResize } = await api();
  const [span] = (await api()).recordingZoomSpans(timeline(), [zoom()]);
  assert.deepEqual(recordingZoomResize(span, 300, 'start'), { sourceStart: 1300, sourceEnd: 2000 });
  assert.deepEqual(recordingZoomResize(span, 300, 'end'), { sourceStart: 1000, sourceEnd: 2300 });
  assert.deepEqual(recordingZoomResize(span, 2000, 'end'), { sourceStart: 1000, sourceEnd: 3000 });
  assert.deepEqual(recordingZoomResize(span, -1500, 'end'), { sourceStart: 1000, sourceEnd: 1100 });
});

test('a new range opens at the playhead and continues past the last one when that slot is taken', async () => {
  const { recordingZoomAdd } = await api();
  assert.deepEqual(recordingZoomAdd({ zooms: [], head: 0, durationMs: 3000 }),
    { start: 0, end: 1000, scale: 2, transition: 300, x: 0.5, y: 0.5, follow: false, enabled: true, followSpeed: 0.55, focusMargin: 0.45 });
  assert.deepEqual(recordingZoomAdd({ zooms: [zoom({ start: 0, end: 1000 })], head: 0, durationMs: 3000 }).start, 1000);
  // A playhead near the end only has room for a short range, and the ramp must fit inside it.
  assert.deepEqual(recordingZoomAdd({ zooms: [], head: 2623, durationMs: 3000 }),
    { start: 2623, end: 3000, scale: 2, transition: 188, x: 0.5, y: 0.5, follow: false, enabled: true, followSpeed: 0.55, focusMargin: 0.45 });
});
