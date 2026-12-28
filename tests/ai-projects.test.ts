import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AiProjectStore } from '../electron/ai-projects.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function document(): EditorDocument {
  return { source, width: 100, height: 80, crop: { x: 0, y: 0, width: 100, height: 80 }, annotations: [] };
}

test('project store creates lists and opens managed projects', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root);
  const created = await store.create('First project', document());
  assert.match(created.id, /^[a-f0-9-]{36}$/);
  assert.equal(created.revision, 1);
  assert.equal(created.name, 'First project');
  assert.deepEqual((await store.list()).map(item => item.id), [created.id]);
  const opened = await store.get(created.id);
  assert.equal(opened.project.document.width, 100);
  assert.equal(opened.project.name, 'First project');
  assert.equal(opened.path, undefined);
});

test('project updates use optimistic revisions and leave old data on conflict', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root);
  const created = await store.create('Editable', document());
  const updated = await store.update(created.id, 1, { ...document(), annotations: [{ id: 'rect', type: 'rectangle', x: 1, y: 1, width: 10, height: 10, color: '#000000', stroke: 2 }] });
  assert.equal(updated.revision, 2);
  await assert.rejects(store.update(created.id, 1, document()), /revision|版本/i);
  assert.equal((await store.get(created.id)).revision, 2);
  assert.equal((await store.get(created.id)).project.document.annotations.length, 1);
});

test('project deletion and IDs cannot escape the managed directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root);
  const created = await store.create('Delete me', document());
  assert.equal(await store.delete(created.id), true);
  assert.equal(await store.delete(created.id), false);
  await assert.rejects(store.get('../../etc/passwd'), /id|invalid|不存在/i);
  await assert.rejects(store.create('', document()), /name|名称/i);
});

test('project store rejects corrupted or incompatible files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root);
  const created = await store.create('Corrupt', document());
  await writeFile(join(root, `${created.id}.json`), '{broken');
  await assert.rejects(store.get(created.id), /JSON| corrupt|损坏|invalid/i);
  await writeFile(join(root, `${created.id}.json`), JSON.stringify({ id: created.id, revision: 1, name: 'Bad', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), project: { format: 'easyshot', version: 99, name: 'Bad', document: document() } }));
  await assert.rejects(store.get(created.id), /version|版本/i);
  assert.ok(await readFile(join(root, `${created.id}.json`), 'utf8'));
});
