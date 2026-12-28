import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ArtifactStore } from '../electron/ai-artifacts.ts';

test('artifacts are written by opaque id and expose bounded metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ArtifactStore(root);
  const artifact = await store.put('../../unsafe.png', Buffer.from('png-data'), 'image/png');
  assert.match(artifact.id, /^[a-f0-9-]{36}$/);
  assert.equal(artifact.name, 'unsafe.png');
  assert.equal(artifact.size, 8);
  assert.equal(artifact.mimeType, 'image/png');
  assert.equal((await store.get(artifact.id))?.name, 'unsafe.png');
  assert.equal((await readFile(join(root, `${artifact.id}.png`))).toString(), 'png-data');
});

test('artifact reads reject unknown ids and never accept paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ArtifactStore(root);
  assert.equal(await store.read('../../etc/passwd'), undefined);
  assert.equal(await store.get('../../etc/passwd'), undefined);
  await assert.rejects(store.put('/tmp/absolute.png', Buffer.from('x'), 'image/png'), /name/i);
});

test('artifact deletion removes data and metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ArtifactStore(root);
  const artifact = await store.put('shot.png', Buffer.from('png-data'), 'image/png');
  assert.equal(await store.delete(artifact.id), true);
  assert.equal(await store.read(artifact.id), undefined);
  assert.equal(await store.delete(artifact.id), false);
});

test('artifact retention evicts the oldest completed artifact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ArtifactStore(root, 2);
  const first = await store.put('one.txt', Buffer.from('1'), 'text/plain');
  const second = await store.put('two.txt', Buffer.from('2'), 'text/plain');
  const third = await store.put('three.txt', Buffer.from('3'), 'text/plain');
  assert.equal(await store.get(first.id), undefined);
  assert.ok(await store.get(second.id));
  assert.ok(await store.get(third.id));
  await writeFile(join(root, 'unmanaged.txt'), 'keep');
  await store.cleanup();
  assert.equal(await readFile(join(root, 'unmanaged.txt'), 'utf8'), 'keep');
});
