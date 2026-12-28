import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultRecordingMask, normalizeRecordingPicture, parseRecordingBeauty, parseRecordingKeying, parseRecordingMask, parseRecordingPicture,
  parseRecordingPictureTransform, recordingBeautySettings, recordingKeyingSettings, recordingKeyingStage, recordingPictureMaskRgba,
  recordingTransformContentFilters, recordingTransformPlacement,
} from '../src/shared/recording-picture.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { recordingProjectVersion } from '../src/shared/recording-project.ts';
import type { RecordingProject } from '../src/shared/model.ts';

const project: RecordingProject = {
  format: 'easyshot-recording', version: 1, id: '12345678-1234-4234-8234-123456789abc', revision: 0, createdAt: '2026-10-15T00:00:00.000Z',
  durationMs: 4000, video: { width: 320, height: 200, fps: 30 },
  assets: { master: { bytes: 4, sha256: 'a'.repeat(64) }, screen: { bytes: 4, sha256: 'a'.repeat(64) } },
  edit: { trim: { start: 0, end: 4000 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } }, events: [],
};
const alphaAt = (rgba: Uint8Array, width: number, x: number, y: number) => rgba[(y * width + x) * 4 + 3];

test('picture parsers accept the documented ranges and reject unknown fields or out-of-range values', () => {
  const transform = { x: -200, y: 200, scale: 400, rotation: -180 };
  assert.deepEqual(parseRecordingPictureTransform(transform), transform);
  for (const bad of [{ ...transform, x: -201 }, { ...transform, scale: 9 }, { ...transform, rotation: 181 }, { ...transform, x: 1.5 }, { ...transform, extra: 1 }])
    assert.throws(() => parseRecordingPictureTransform(bad), /画面/);

  const mask = { ...defaultRecordingMask, feather: 100, rotation: 180 };
  assert.deepEqual(parseRecordingMask(mask), mask);
  for (const bad of [{ ...mask, shape: 'heart' }, { ...mask, width: 0 }, { ...mask, feather: 101 }, { ...mask, invert: 'yes' }, { ...mask, x: 101 }])
    assert.throws(() => parseRecordingMask(bad), /蒙版/);

  assert.deepEqual(parseRecordingKeying({ color: '#00FF00', similarity: 1, smoothness: 0 }), { color: '#00ff00', similarity: 1, smoothness: 0 });
  for (const bad of [{ color: 'green', similarity: 30, smoothness: 20 }, { color: '#00ff00', similarity: 0, smoothness: 20 }, { color: '#00ff00', similarity: 30, smoothness: 101 }])
    assert.throws(() => parseRecordingKeying(bad), /抠图/);

  assert.deepEqual(parseRecordingBeauty({ smooth: 100, whiten: 0 }), { smooth: 100, whiten: 0 });
  assert.throws(() => parseRecordingBeauty({ smooth: 101, whiten: 0 }), /磨皮|美白/);
});

test('normalization drops neutral transform and beauty but keeps enabled keying and mask', () => {
  assert.equal(normalizeRecordingPicture(undefined), undefined);
  assert.equal(normalizeRecordingPicture({ transform: { x: 0, y: 0, scale: 100, rotation: 0 }, beauty: { smooth: 0, whiten: 0 } }), undefined);
  const picture = { transform: { x: 0, y: 0, scale: 100, rotation: 0 }, beauty: { smooth: 0, whiten: 0 } };
  assert.equal(normalizeRecordingPicture(picture), undefined);
  const active = { transform: { x: 10, y: 0, scale: 100, rotation: 0 }, keying: { color: '#00ff00', similarity: 30, smoothness: 20 }, mask: { ...defaultRecordingMask }, beauty: { smooth: 0, whiten: 25 } };
  assert.deepEqual(normalizeRecordingPicture(active), active);
  assert.deepEqual(parseRecordingPicture(active), active);
});

test('keying and beauty map one UI value to the same bounded FFmpeg parameters as the preview', () => {
  assert.deepEqual(recordingKeyingSettings({ color: '#00FF00', similarity: 30, smoothness: 20 }), { color: [0, 255, 0], similarity: 0.1507, blend: 0.1 });
  assert.deepEqual(recordingKeyingSettings({ color: '#00ff00', similarity: 1, smoothness: 0 }), { color: [0, 255, 0], similarity: 0.006, blend: 0 });
  assert.equal(recordingKeyingStage(undefined), undefined);
  assert.equal(recordingKeyingStage({ color: '#00FF00', similarity: 30, smoothness: 20 }), 'format=rgba,colorkey=color=0x00ff00:similarity=0.1507:blend=0.1');
  assert.deepEqual(recordingBeautySettings({ smooth: 50, whiten: 50 }), { sigma: 4.5, opacity: 0.375, gain: 1.175 });
  assert.equal(recordingBeautySettings({ smooth: 0, whiten: 0 }), undefined);
});

test('transform placement and content filters size the rotated bounding box before canvas placement', () => {
  assert.deepEqual(recordingTransformPlacement({ x: 10, y: -5, scale: 150, rotation: 30 }, { width: 320, height: 200 }),
    { scale: 1.5, rotation: 30, offsetX: 32, offsetY: -10 });
  assert.deepEqual(recordingTransformContentFilters(undefined, { width: 320, height: 200 }), []);
  assert.deepEqual(recordingTransformContentFilters({ x: 0, y: 0, scale: 150, rotation: 30 }, { width: 320, height: 200 }),
    ['scale=w=480:h=300:flags=bicubic', 'format=rgba', 'rotate=a=30*PI/180:ow=566:oh=500:c=black@0', 'format=rgba']);
  assert.deepEqual(recordingTransformContentFilters({ x: 0, y: 0, scale: 100, rotation: 0 }, { width: 320, height: 200 }), []);
});

test('mask rasterizer keeps the selected shapes inside their geometric bounds and complements on invert', () => {
  const rectangle = recordingPictureMaskRgba(10, 10, { ...defaultRecordingMask, shape: 'rectangle', width: 60, height: 60, feather: 0 });
  assert.equal(alphaAt(rectangle, 10, 5, 5), 255);
  assert.equal(alphaAt(rectangle, 10, 0, 5), 0);
  assert.equal(alphaAt(rectangle, 10, 9, 9), 0);
  const ellipse = recordingPictureMaskRgba(10, 10, { ...defaultRecordingMask, shape: 'ellipse', width: 100, height: 100, feather: 0 });
  assert.equal(alphaAt(ellipse, 10, 5, 5), 255);
  assert.equal(alphaAt(ellipse, 10, 0, 0), 0);
  const linear = recordingPictureMaskRgba(10, 10, { ...defaultRecordingMask, shape: 'linear', height: 100, feather: 0 });
  assert.equal(alphaAt(linear, 10, 5, 1), 255);
  assert.equal(alphaAt(linear, 10, 5, 8), 0);
  const mirror = recordingPictureMaskRgba(10, 10, { ...defaultRecordingMask, shape: 'mirror', width: 20, height: 60, feather: 0 });
  assert.equal(alphaAt(mirror, 10, 0, 5), 255);
  assert.equal(alphaAt(mirror, 10, 5, 0), 0);
  const inverted = recordingPictureMaskRgba(10, 10, { ...defaultRecordingMask, shape: 'rectangle', width: 60, height: 60, feather: 0, invert: true });
  assert.equal(alphaAt(inverted, 10, 5, 5), 0);
  assert.equal(alphaAt(inverted, 10, 0, 5), 255);
});

test('timeline roundtrips picture settings and marks the project as schema v36', () => {
  const timeline = { ...defaultRecordingTimeline(project), picture: {
    transform: { x: 12, y: -8, scale: 140, rotation: 45 },
    keying: { color: '#00ff00', similarity: 40, smoothness: 25 },
    mask: { ...defaultRecordingMask, shape: 'rectangle' as const, width: 70, height: 40, feather: 20, invert: true },
    beauty: { smooth: 35, whiten: 15 },
  } };
  assert.deepEqual(parseRecordingTimeline(timeline, 4000, false, []), timeline);
  assert.equal(recordingProjectVersion({ ...project.edit, timeline }, undefined, undefined, false, false), 36);
  assert.throws(() => parseRecordingTimeline({ ...timeline, picture: { ...timeline.picture, blend: 1 } } as never, 4000, false, []), /画面效果/);
});
