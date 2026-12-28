import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RecordingStore } from '../electron/recordings.ts';
import { audioCapabilities, recordingChunkDecision, MAX_RECORDING_BYTES } from '../src/shared/media.ts';

const header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
test('writes chunks to disk and persists finalized video metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-video-'));
  try {
    const store = new RecordingStore(root);
    const id = await store.begin();
    await store.append(id, header);
    await store.append(id, new Uint8Array([8, 9]));
    const result = await store.finish(id, 1400);
    assert.equal(result.bytes, 10);
    assert.equal(result.durationMs, 1400);
    assert.equal((await new RecordingStore(root).list())[0].id, id);
    await store.remove(id);
    assert.deepEqual(await store.list(), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('accepts an EBML header split across MediaRecorder chunks and rejects incomplete or mismatched prefixes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-split-header-'));
  try {
    const store = new RecordingStore(root);
    const id = await store.begin();
    await store.append(id, header.subarray(0, 1));
    await store.append(id, header.subarray(1, 3));
    await store.append(id, header.subarray(3));
    assert.equal((await store.finish(id, 1000)).bytes, header.length);
    const incomplete = await store.begin();
    await store.append(incomplete, header.subarray(0, 1));
    await assert.rejects(store.finish(incomplete, 1000), /完整|文件头/);
    await assert.rejects(store.append(incomplete, new Uint8Array([0])), /文件头/);
    await store.discard(incomplete);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('refuses invalid WebM headers, arbitrary paths, and oversized chunks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-video-'));
  try {
    const store = new RecordingStore(root);
    const id = await store.begin();
    await assert.rejects(store.append(id, new Uint8Array([1, 2, 3, 4])), /WebM/);
    await assert.rejects(store.append('../../outside', header), /无效/);
    await assert.rejects(store.append(id, new Uint8Array(17 * 1024 * 1024)), /分块/);
    await store.discard(id);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('audio capability reports platform limitations explicitly', () => {
  assert.equal(audioCapabilities('win32', '10.0', true).systemAudio, true);
  assert.equal(audioCapabilities('darwin', '14.2', true).systemAudio, true);
  assert.equal(audioCapabilities('darwin', '14.1', true).systemAudio, false);
  assert.equal(audioCapabilities('darwin', '26.0', false).systemAudio, false);
  assert.match(audioCapabilities('linux', '6.0', true).reason, /不支持/);
});

test('enforces the exact 1 GiB recording boundary without dropping previous chunks', () => {
  assert.deepEqual(recordingChunkDecision(MAX_RECORDING_BYTES - 10, 10), { accepted: true, limitReached: true });
  assert.deepEqual(recordingChunkDecision(MAX_RECORDING_BYTES - 10, 11), { accepted: false, limitReached: true });
  assert.deepEqual(recordingChunkDecision(MAX_RECORDING_BYTES - 11, 10), { accepted: true, limitReached: false });
  assert.throws(() => recordingChunkDecision(-1, 10), /无效/);
});

test('rejects concurrent recording starts and can release an interrupted writer without deleting its bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-video-'));
  try {
    const store = new RecordingStore(root);
    const results = await Promise.allSettled([store.begin(), store.begin()]);
    const started = results.filter(result => result.status === 'fulfilled');
    assert.equal(started.length, 1);
    const id = started[0].value;
    await store.append(id, header);
    await store.interrupt(id);
    assert.equal(await store.interruptedCount(), 1);
    const next = await store.begin();
    await store.discard(next);
  } finally { await rm(root, { recursive: true, force: true }); }
});
