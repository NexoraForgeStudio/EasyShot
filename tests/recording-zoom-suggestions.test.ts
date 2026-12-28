import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { RecordingProjectEvent, RecordingTimeline } from '../src/shared/model.ts';
import { defaultRecordingComposition, parseRecordingComposition } from '../src/shared/recording-composition.ts';

async function api() {
  const path = new URL('../src/shared/recording-zoom-suggestions.ts', import.meta.url);
  assert.ok(existsSync(path), 'deterministic zoom suggestions are missing');
  const module = await import(path.href);
  return module.suggestRecordingZooms;
}
const timeline: RecordingTimeline = {
  source: 'screen', segments: [{ start: 0, end: 10000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 },
  cursor: { visible: false, clicks: false, size: 20, color: '#ffffff' },
};
const click = (at: number, x = 0.25, y = 0.5): RecordingProjectEvent => ({ at, type: 'click', x, y });

test('suggestions are deterministic bounded manual intervals derived only from retained clicks', async () => {
  const suggest = await api(), events: RecordingProjectEvent[] = [
    { at: 0, type: 'pointer', x: 1, y: 1 }, { at: 100, type: 'shortcut', label: 'Cmd+Q' },
    { at: 200, type: 'zoom' }, click(1000), { at: 3000, type: 'pointer-leave' },
  ];
  const before = JSON.stringify({ timeline, events });
  const expected = [{ start: 600, end: 2200, scale: 2, transition: 300, x: 0.25, y: 0.5, follow: false }];
  assert.deepEqual(suggest(timeline, 10000, events), expected);
  assert.deepEqual(suggest(timeline, 10000, events), expected);
  assert.deepEqual(suggest(timeline, 10000, events.filter(e => e.type !== 'click')), []);
  assert.equal(JSON.stringify({ timeline, events }), before);
  assert.deepEqual(suggest({ ...timeline, source: 'master' }, 10000, events), []);
});

test('nearby click bursts merge without exceeding four seconds or following a far-away target', async () => {
  const suggest = await api();
  const result = suggest(timeline, 10000, [click(1000), click(1500, 0.3), click(1800, 0.9), click(5000, 1, 0)]);
  assert.deepEqual(result.map(z => [z.start, z.end, z.x]), [[600, 2700, 0.25], [2700, 3000, 0.9], [4600, 6200, 1]]);
  const burst = suggest(timeline, 10000, Array.from({ length: 19 }, (_, i) => click(500 + i * 500)));
  assert.ok(burst.length > 1);assert.ok(burst.every(z => z.end - z.start <= 4000));
  assert.ok(burst.every((z, i) => !i || z.start >= burst[i - 1].end));
});

test('suggestions clip to retained source ranges, ignore removed clicks and do not depend on output order', async () => {
  const suggest = await api(), segments = [{ start: 0, end: 300 }, { start: 1000, end: 2500 }];
  const events = [click(0, 0, 0), click(500), click(2400, 1, 1), click(2500)];
  const result = suggest({ ...timeline, segments }, 10000, events);
  assert.deepEqual(result.map(z => [z.start, z.end, z.transition]), [[0, 300, 150], [2000, 2500, 250]]);
  assert.deepEqual(suggest({ ...timeline, segments: [...segments].reverse() }, 10000, events), result);
  assert.deepEqual(suggest({ ...timeline, segments: [{ start: 0, end: 100 }] }, 10000, [click(99)]).map(z => [z.start, z.end, z.transition]), [[0, 100, 50]]);
});

test('manual intervals are never replaced and suggested intervals are idempotent after accepting', async () => {
  const suggest = await api(), composition = defaultRecordingComposition({ width: 320, height: 180 });
  const manual = { start: 500, end: 2300, scale: 3, transition: 200, x: 0.1, y: 0.8, follow: false };
  const draft = { ...timeline, composition: { ...composition, zooms: [manual] } };
  const events = [click(1000), click(5000)], result = suggest(draft, 10000, events);
  assert.deepEqual(result.map(z => [z.start, z.end]), [[4600, 6200]]);
  assert.deepEqual(draft.composition.zooms, [manual]);
  assert.deepEqual(suggest({ ...draft, composition: { ...composition, zooms: [manual, ...result] } }, 10000, events), []);
});

test('suggestions respect the combined 64-interval budget and pass the existing composition parser', async () => {
  const suggest = await api(), composition = defaultRecordingComposition({ width: 320, height: 180 });
  const events = Array.from({ length: 100 }, (_, i) => click(i * 5000 + 1000));
  const full = { ...timeline, segments: [{ start: 0, end: 500000 }] };
  const result = suggest(full, 500000, events);
  assert.equal(result.length, 64);assert.doesNotThrow(() => parseRecordingComposition({ ...composition, zooms: result }, 500000, events));
  const draft = { ...full, composition: { ...composition, zooms: result.slice(0, 63) } };
  assert.equal(suggest(draft, 500000, events).length, 1);
  assert.deepEqual(suggest({ ...full, composition: { ...composition, zooms: result } }, 500000, events), []);
});

test('invalid timeline drafts surface validation errors rather than generating plausible suggestions', async () => {
  const suggest = await api();
  assert.throws(() => suggest({ ...timeline, segments: [{ start: 500, end: 550 }] }, 10000, [click(525)]), /100/);
  assert.throws(() => suggest({ ...timeline, segments: [{ start: 0, end: 20000 }] }, 10000, [click(1000)]), /范围/);
});
