import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-layer-timeline.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording overlay timeline geometry is missing');
  return import(path.href);
}

const text = { id: 'caption', start: 500, end: 1500, text: 'Caption' };
const element = { id: 'shape', start: 0, end: 800, color: '#ffffff' };

test('overlay spans move within the output clock without changing their duration', async () => {
  const { moveRecordingLayer } = await api();
  assert.deepEqual(moveRecordingLayer(text, 400, 2600), { ...text, start: 900, end: 1900 });
  assert.deepEqual(moveRecordingLayer(text, 5000, 2600), { ...text, start: 1600, end: 2600 });
  assert.deepEqual(moveRecordingLayer(text, -5000, 2600), { ...text, start: 0, end: 1000 });
  assert.deepEqual(text, { id: 'caption', start: 500, end: 1500, text: 'Caption' });
});

test('overlay handles clamp to output bounds and retain the 100ms minimum span', async () => {
  const { trimRecordingLayer } = await api();
  assert.deepEqual(trimRecordingLayer(text, 'start', 1000, 2600), { ...text, start: 1000, end: 1500 });
  assert.deepEqual(trimRecordingLayer(text, 'end', 2400, 2600), { ...text, start: 500, end: 2400 });
  assert.deepEqual(trimRecordingLayer(text, 'start', -300, 2600), { ...text, start: 0, end: 1500 });
  assert.deepEqual(trimRecordingLayer(text, 'end', 9000, 2600), { ...text, start: 500, end: 2600 });
  assert.deepEqual(trimRecordingLayer(text, 'start', 1550, 2600), { ...text, start: 1400, end: 1500 });
  assert.deepEqual(trimRecordingLayer(text, 'end', 300, 2600), { ...text, start: 500, end: 600 });
});

test('layer order moves by one slot, preserves identity and rejects an invalid index', async () => {
  const { reorderRecordingLayers } = await api();
  const layers = [text, element];
  assert.deepEqual(reorderRecordingLayers(layers, 1, -1), [element, text]);
  assert.deepEqual(reorderRecordingLayers(layers, 0, 1), [element, text]);
  assert.deepEqual(reorderRecordingLayers(layers, 0, -1), layers);
  assert.deepEqual(layers, [text, element]);
  assert.throws(() => reorderRecordingLayers(layers, 2, -1), /图层/);
});

test('lane packing keeps one track free of overlapping spans', async () => {
  const { packRecordingLayerLanes } = await api();
  const first = { id: 'first', start: 0, end: 4000 }, second = { id: 'second', start: 2000, end: 6000 }, third = { id: 'third', start: 7000, end: 9000 };
  assert.deepEqual(packRecordingLayerLanes([]), []);
  assert.deepEqual(packRecordingLayerLanes([first, third]), [[first, third]]);
  assert.deepEqual(packRecordingLayerLanes([first, second, third]), [[first, third], [second]]);
  // Pack clips in insertion order regardless of duration or start time.
  assert.deepEqual(packRecordingLayerLanes([second, first, third]), [[second, third], [first]]);
  // Adjacent intervals do not overlap.
  assert.deepEqual(packRecordingLayerLanes([{ id: 'left', start: 0, end: 1000 }, { id: 'right', start: 1000, end: 2000 }]),
    [[{ id: 'left', start: 0, end: 1000 }, { id: 'right', start: 1000, end: 2000 }]]);
});

test('a recorded lane keeps its row and a clash falls back to the lowest free row', async () => {
  const { packRecordingLayerLanes } = await api();
  const ids = (lanes: { id: string }[][]) => lanes.map(lane => lane.map(span => span.id));
  const a = { id: 'a', start: 0, end: 1000 }, b = { id: 'b', start: 500, end: 1500 };
  // Explicit lane assignments take priority even when they appear later in the array.
  assert.deepEqual(ids(packRecordingLayerLanes([b, { ...a, lane: 0 }])), [['a'], ['b']]);
  // The first clip keeps its requested lane. Place the conflicting clip in the first free lane.
  assert.deepEqual(ids(packRecordingLayerLanes([{ ...a, lane: 1 }, { ...b, lane: 1 }])), [['b'], ['a']]);
  // Keep gaps before explicitly requested lanes and fill them from the top with unassigned clips.
  assert.deepEqual(ids(packRecordingLayerLanes([{ ...a, lane: 2 }, { id: 'c', start: 3000, end: 4000 }])), [['c'], [], ['a']]);
  // Fall back to the first free lane without displacing neighbors. Unassigned clips still use automatic placement.
  const lanes = packRecordingLayerLanes([
    { id: 'x', start: 0, end: 1000, lane: 0 }, { id: 'y', start: 500, end: 1500, lane: 0 }, { id: 'z', start: 2000, end: 3000 },
  ]);
  assert.deepEqual(ids(lanes), [['x', 'z'], ['y']]);
  // Repacking resolved lane indices must produce the same layout.
  const again = packRecordingLayerLanes(lanes.flatMap((lane, index) => lane.map(span => ({ ...span, lane: index }))));
  assert.deepEqual(ids(again), [['x', 'z'], ['y']]);
});

test('lane packing covers every span once and never stacks a conflict', async () => {
  const { packRecordingLayerLanes } = await api();
  const spans = [
    { id: 'a', start: 0, end: 10000 }, { id: 'b', start: 0, end: 10000 }, { id: 'c', start: 0, end: 10000 },
    { id: 'd', start: 1500, end: 2000 }, { id: 'e', start: 20000, end: 21000 },
  ];
  const lanes = packRecordingLayerLanes(spans);
  assert.deepEqual(lanes.flat().map(span => span.id).sort(), spans.map(span => span.id).sort());
  // Clips a, b and c overlap. Clip d falls inside all three and fills the fourth lane. Clip e fits back into the first.
  assert.deepEqual(lanes.map(lane => lane.map(span => span.id)), [['a', 'e'], ['b'], ['c'], ['d']]);
  for (const lane of lanes) for (let i = 0; i < lane.length; i++) for (let j = i + 1; j < lane.length; j++) {
    const [left, right] = lane[i].start <= lane[j].start ? [lane[i], lane[j]] : [lane[j], lane[i]];
    assert.ok(left.end <= right.start, `${left.id} 与 ${right.id} 不应同轨`);
  }
});
