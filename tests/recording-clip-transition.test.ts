import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRecordingClipTransition } from '../src/shared/recording-clip-animation.ts';

const segments = [{ start: 0, end: 1000 }, { start: 1000, end: 1800 }];

test('dip-to-black transition modifies only adjacent segment ends and preserves order', () => {
  const result = applyRecordingClipTransition(segments, 0, 200);
  assert.deepEqual(result, [
    { start: 0, end: 1000, animation: { fadeIn: false, fadeOut: true, duration: 200 } },
    { start: 1000, end: 1800, animation: { fadeIn: true, fadeOut: false, duration: 200 } },
  ]);
  assert.deepEqual(segments, [{ start: 0, end: 1000 }, { start: 1000, end: 1800 }]);
});

test('transition retains unrelated fades and clamps the shared duration to both clips', () => {
  const decorated = [
    { start: 0, end: 500, animation: { fadeIn: true, fadeOut: false, duration: 100 } },
    { start: 500, end: 900, animation: { fadeIn: false, fadeOut: true, duration: 100 } },
  ];
  assert.deepEqual(applyRecordingClipTransition(decorated, 0, 500), [
    { start: 0, end: 500, animation: { fadeIn: true, fadeOut: true, duration: 250 } },
    { start: 500, end: 900, animation: { fadeIn: true, fadeOut: true, duration: 200 } },
  ]);
  assert.throws(() => applyRecordingClipTransition(segments, 1, 200), /下一片段/);
  assert.throws(() => applyRecordingClipTransition(segments, 0, 9), /时长/);
});
