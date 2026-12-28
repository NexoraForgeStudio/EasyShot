import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRecordingMusic } from '../src/shared/recording-post.ts';

test('archived music retains its credit across edits without a provider connection', () => {
  const asset = { bytes: 1024, sha256: 'a'.repeat(64), durationMs: 5000, name: 'clip.mp3' };
  const stock = { provider: 'archive', kind: 'music', id: '1', title: 'Clip', author: 'Artist',
    sourceUrl: 'https://example.org/audio', license: 'example', licenseUrl: 'https://example.org/license', contentId: 'unknown' };
  assert.deepEqual(parseRecordingMusic(asset), asset);
  assert.deepEqual(parseRecordingMusic({ ...asset, stock }), { ...asset, stock });
  assert.throws(() => parseRecordingMusic({ ...asset, stock: { ...stock, kind: 'video' } }));
  assert.throws(() => parseRecordingMusic({ ...asset, stock: { ...stock, extra: true } }));
});
