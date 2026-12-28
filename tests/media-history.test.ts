import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as history from '../src/shared/history.ts';
import type { HistoryItem, RecordingClip } from '../src/shared/model.ts';

const image = (id: string, createdAt: string): HistoryItem => ({ id, createdAt, name: '录屏.mp4', width: 100, height: 80, thumbnail: 'image' });
const clip = (id: string, createdAt: string): RecordingClip => ({ id, createdAt, durationMs: 1000, bytes: 100 });

test('media history interleaves images and recordings by actual timestamp, not name or timestamp text', () => {
  assert.equal(typeof history.mediaHistory, 'function');
  const result = history.mediaHistory(
    [image('old', '2026-01-01T10:00:00Z'), image('new', '2026-01-01T12:00:00Z')],
    [clip('middle', '2026-01-01T20:00:00+09:00')],
  );
  assert.deepEqual(result.map(entry => [entry.kind, entry.item.id]), [['image', 'new'], ['recording', 'middle'], ['image', 'old']]);
});

test('media history preserves equal IDs in separate stores and resolves timestamp ties deterministically', () => {
  const at = '2026-01-01T12:00:00Z';
  const first = history.mediaHistory([image('b', at), image('a', at)], [clip('a', at)]);
  const second = history.mediaHistory([image('a', at), image('b', at)], [clip('a', at)]);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map(entry => `${entry.kind}:${entry.item.id}`), ['image:a', 'image:b', 'recording:a']);
});

test('media history does not mutate sources, infer origin or truncate records', () => {
  const images = Object.freeze(Array.from({ length: 35 }, (_, index) => Object.freeze(image(String(index), new Date(index * 1000).toISOString()))));
  const recordings = Object.freeze([Object.freeze(clip('video', new Date(100_000).toISOString()))]);
  const result = history.mediaHistory(images, recordings);
  assert.equal(result.length, 36);
  assert.equal(result[0].kind, 'recording');
  assert.equal(result.filter(entry => entry.kind === 'image').length, 35);
  assert.equal(images[0].id, '0');
  assert.deepEqual(history.mediaHistory([], []), []);
  assert.deepEqual(history.mediaHistory([], recordings).map(entry => entry.item), recordings);
});
