import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CaptureStore } from '../electron/storage.ts';

test('persists captures across sessions and deletes their files', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-store-'));
  try {
    const store = new CaptureStore(path);
    const record = await store.add(Buffer.from('png-bytes'), { name: 'Screen', width: 200, height: 100 });
    const reopened = new CaptureStore(path);
    assert.equal((await reopened.list())[0].id, record.id);
    assert.equal((await reopened.read(record.id)).toString(), 'png-bytes');
    await reopened.remove(record.id);
    assert.deepEqual(await reopened.list(), []);
    assert.equal((await readdir(path)).filter(f => f.endsWith('.png')).length, 0);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('manual deletion moves the original to recoverable trash', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-trash-'));
  try {
    const store = new CaptureStore(path);
    const record = await store.add(Buffer.from('original'), { name: 'Recover me', width: 1, height: 1 });
    const trash = join(path, 'trashed.png');
    await store.remove(record.id, source => rename(source, trash));
    assert.equal((await readFile(trash)).toString(), 'original');
    assert.deepEqual(await store.list(), []);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test('failed trash leaves the original and history intact', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-trash-failure-'));
  try {
    const store = new CaptureStore(path);
    const record = await store.add(Buffer.from('original'), { name: 'Keep me', width: 1, height: 1 });
    const before = await readFile(join(path, 'index.json'), 'utf8');
    await assert.rejects(store.remove(record.id, async () => { throw new Error('Trash unavailable'); }), /Trash unavailable/);
    assert.equal((await store.read(record.id)).toString(), 'original');
    assert.equal(await readFile(join(path, 'index.json'), 'utf8'), before);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test('failed index update restores the image after moving it to trash', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-trash-index-'));
  try {
    const store = new CaptureStore(path);
    const record = await store.add(Buffer.from('original'), { name: 'Keep indexed', width: 1, height: 1 });
    const index = join(path, 'index.json'), backup = join(path, 'index.backup');
    await assert.rejects(store.remove(record.id, async source => {
      await rename(source, join(path, 'trashed.png'));
      await rename(index, backup);
      await mkdir(index);
    }));
    assert.equal((await readFile(join(path, `${record.id}.png`))).toString(), 'original');
    await rm(index, { recursive: true });
    await rename(backup, index);
    assert.equal((await store.list())[0].id, record.id);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test('rejects arbitrary paths and malformed history explicitly', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-store-'));
  try {
    const store = new CaptureStore(path);
    await assert.rejects(store.read('../../private'), /无效/);
    await writeFile(join(path, 'index.json'), '{"invalid":true}');
    await assert.rejects(store.list(), /历史记录/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('keeps newest 30 captures and removes expired image bytes', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-store-'));
  try {
    const store = new CaptureStore(path);
    const first = await store.add(Buffer.from('first'), { name: 'First', width: 1, height: 1 });
    for (let i = 0; i < 30; i++) await store.add(Buffer.from('new'), { name: `New ${i}`, width: 1, height: 1 });
    assert.equal((await store.list()).length, 30);
    assert.equal((await store.list())[0].name, 'New 29');
    await assert.rejects(readFile(join(path, `${first.id}.png`)), { code: 'ENOENT' });
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('concurrent writes do not lose history entries', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-store-'));
  try {
    const store = new CaptureStore(path);
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.add(Buffer.from(`image ${i}`), { name: `Capture ${i}`, width: 1, height: 1 })));
    assert.equal((await store.list()).length, 12);
    assert.equal(new Set((await store.list()).map(item => item.id)).size, 12);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('storage reports the exact count and byte total of the images still on disk', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-storage-'));
  try {
    const store = new CaptureStore(path);
    assert.deepEqual(await store.storage(), { count: 0, bytes: 0 });
    const first = await store.add(Buffer.from('12345'), { name: 'First', width: 1, height: 1 });
    await store.add(Buffer.from('1234567'), { name: 'Second', width: 1, height: 1 });
    assert.deepEqual(await store.storage(), { count: 2, bytes: 12 });
    // An image removed outside the app is not counted, and the list itself does not change.
    await rm(join(path, `${first.id}.png`));
    assert.deepEqual(await store.storage(), { count: 2, bytes: 7 });
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('clear removes every image, keeps preferences and reports what it deleted', async () => {
  const path = await mkdtemp(join(tmpdir(), 'easyshot-clear-'));
  try {
    const store = new CaptureStore(path);
    const preferences = await store.preferences();
    const records = [];
    for (let i = 0; i < 3; i++) records.push(await store.add(Buffer.from(`image ${i}`), { name: `Capture ${i}`, width: 1, height: 1 }));
    const expectedBytes = records.length * Buffer.byteLength('image 0');
    const result = await store.clear();
    assert.equal(result.removedCount, 3);
    assert.equal(result.removedBytes, expectedBytes);
    assert.equal(result.pendingCount, 0);
    assert.equal(result.warning, undefined);
    assert.deepEqual(await store.list(), []);
    assert.deepEqual(await store.preferences(), preferences);
    assert.equal((await readdir(path)).filter(name => name.endsWith('.png')).length, 0);
    assert.deepEqual(await store.storage(), { count: 0, bytes: 0 });
    // Clearing an empty history is a no-op rather than an error.
    const again = await store.clear();
    assert.equal(again.removedCount, 0);
    assert.equal(again.removedBytes, 0);
    assert.equal(again.pendingCount, 0);
    const reopened = new CaptureStore(path);
    assert.deepEqual(await reopened.list(), []);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
