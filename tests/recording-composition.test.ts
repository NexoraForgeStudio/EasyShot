import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { defaultFrame } from '../src/shared/frame.ts';

async function api() {
  const path = new URL('../src/shared/recording-composition.ts', import.meta.url);
  assert.ok(existsSync(path), 'video composition and editable zoom model is missing');
  return import(path.href);
}
const frame = { ...defaultFrame, background: 'solid' as const, padding: 20, color: '#163c54' };
const zoom = { start: 200, end: 1800, scale: 2, transition: 400, x: 0.5, y: 0.5, follow: false };
const composition = { enabled: true, aspect: '1:1' as const, width: 320, frame, zooms: [zoom] };
const events = [{ at: 100, type: 'pointer' as const, x: 0.9, y: 0.1 }];

test('composition contain-fits unmodified source aspect into exact native, landscape, square and portrait output bounds', async () => {
  const { recordingCompositionLayout } = await api(), video = { width: 320, height: 180 };
  assert.deepEqual(recordingCompositionLayout(composition, video), { width: 320, height: 320, content: { x: 20, y: 81, width: 280, height: 158 }, radius: 0 });
  assert.deepEqual(recordingCompositionLayout({ ...composition, aspect: '16:9', width: 640 }, video).height, 360);
  assert.deepEqual(recordingCompositionLayout({ ...composition, aspect: '9:16', width: 360 }, video).height, 640);
  const native = recordingCompositionLayout({ ...composition, enabled: false }, video);
  assert.equal(native.width, 320);assert.equal(native.height, 180);
});

test('composition rejects invalid dimensions, excessive pixels, empty content and unbounded zoom metadata', async () => {
  const { parseRecordingComposition, recordingCompositionLayout } = await api();
  assert.deepEqual(parseRecordingComposition(composition, 2500, events), composition);
  for (const value of [
    { ...composition, width: 319 }, { ...composition, aspect: 'remote' }, { ...composition, path: '/private' },
    { ...composition, zooms: [{ ...zoom, scale: 4.01 }] }, { ...composition, zooms: [{ ...zoom, transition: 801 }] },
    { ...composition, zooms: [{ ...zoom, end: 299 }] }, { ...composition, zooms: [zoom, zoom] },
    { ...composition, zooms: [{ ...zoom, x: -0.1 }] }, { ...composition, zooms: [{ ...zoom, end: 10001 }] },
    { ...composition, zooms: Array.from({ length: 65 }, (_, i) => ({ ...zoom, start: i * 100, end: (i + 1) * 100, transition: 50 })) },
  ]) assert.throws(() => parseRecordingComposition(value, 10000, events));
  assert.throws(() => parseRecordingComposition({ ...composition, zooms: [{ ...zoom, follow: true }] }, 2500, []), /位置|鼠标/);
  const maximum = Array.from({ length: 64 }, (_, i) => ({ ...zoom, start: i * 100, end: (i + 1) * 100, transition: 0 }));
  assert.equal(parseRecordingComposition({ ...composition, zooms: maximum }, 6400, []).zooms.length, 64);
  assert.throws(() => recordingCompositionLayout({ ...composition, width: 4002 }, { width: 320, height: 180 }), /1600|像素/);
  assert.doesNotThrow(() => recordingCompositionLayout({ ...composition, width: 4000 }, { width: 320, height: 180 }));
  assert.throws(() => recordingCompositionLayout({ ...composition, frame: { ...frame, padding: 160 } }, { width: 320, height: 180 }), /留白|内容/);
});

test('zoom intervals interpolate exact source-clock endpoints, cubic ramp quarters and plateau without overshoot', async () => {
  const { recordingZoomAt } = await api();
  for (const at of [0, 200, 1800, 2400]) assert.equal(recordingZoomAt([zoom], at).scale, 1);
  assert.equal(recordingZoomAt([zoom], 300).scale, 1.0625);
  assert.equal(recordingZoomAt([zoom], 400).scale, 1.5);
  assert.equal(recordingZoomAt([zoom], 500).scale, 1.9375);
  assert.equal(recordingZoomAt([zoom], 600).scale, 2);
  assert.equal(recordingZoomAt([zoom], 1000).scale, 2);
  assert.equal(recordingZoomAt([zoom], 1500).scale, 1.9375);
  assert.equal(recordingZoomAt([zoom], 1600).scale, 1.5);
  assert.equal(recordingZoomAt([zoom], 1000).x, 0.5);
});

test('a disabled zoom interval contributes no crop and stays out of the ramp', async () => {
  const { recordingZoomAt } = await api();
  assert.deepEqual(recordingZoomAt([{ ...zoom, enabled: false }], 1000), { scale: 1, x: 0.5, y: 0.5 });
  assert.deepEqual(recordingZoomAt([{ ...zoom, enabled: true }], 1000), { scale: 2, x: 0.5, y: 0.5 });
});

test('follow-cursor uses only bounded retained positions and manual coordinates remain a deterministic fallback', async () => {
  const { recordingZoomAt, recordingZoomViewport } = await api();
  const following = [{ ...zoom, follow: true }];
  assert.deepEqual(recordingZoomAt(following, 1000), { scale: 2, x: 0.5, y: 0.5 });
  assert.deepEqual(recordingZoomAt(following, 1000, { x: 0.9, y: 0.1 }), { scale: 2, x: 0.9, y: 0.1 });
  assert.deepEqual(recordingZoomViewport({ width: 320, height: 180 }, { scale: 2, x: 1, y: 0 }), { x: 160, y: 0, width: 160, height: 90 });
});

test('the parser round-trips the optional zoom enable and smooth-follow fields and leaves legacy intervals untouched', async () => {
  const { parseRecordingComposition } = await api();
  const smooth = { ...zoom, enabled: true, followSpeed: 0.55, focusMargin: 0.45 };
  assert.deepEqual(parseRecordingComposition({ ...composition, zooms: [smooth] }, 2500, events), { ...composition, zooms: [smooth] });
  assert.deepEqual(parseRecordingComposition({ ...composition, zooms: [{ ...zoom, enabled: false }] }, 2500, events).zooms,
    [{ ...zoom, enabled: false }]);
  assert.deepEqual(Object.keys(parseRecordingComposition(composition, 2500, events).zooms[0]).sort(),
    ['end', 'follow', 'scale', 'start', 'transition', 'x', 'y']);
});

test('the parser rejects out-of-range enable flags, follow speeds and focus margins', async () => {
  const { parseRecordingComposition } = await api();
  for (const value of [
    { ...zoom, enabled: 'yes' }, { ...zoom, enabled: 1 },
    { ...zoom, followSpeed: 0.19 }, { ...zoom, followSpeed: 1.01 },
    { ...zoom, focusMargin: 0.19 }, { ...zoom, focusMargin: 0.91 },
  ]) assert.throws(() => parseRecordingComposition({ ...composition, zooms: [value] }, 2500, events), /范围|无效/);
  assert.doesNotThrow(() => parseRecordingComposition({ ...composition, zooms: [{ ...zoom, followSpeed: 0.2, focusMargin: 0.9 }] }, 2500, events));
});
