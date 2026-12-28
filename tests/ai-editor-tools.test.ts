import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEditorTools } from '../electron/ai-editor-tools.ts';
import { AiProjectStore } from '../electron/ai-projects.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const document = (): EditorDocument => ({ source, width: 1, height: 1, crop: { x: 0, y: 0, width: 1, height: 1 }, annotations: [] });
const context = { signal: new AbortController().signal, progress: () => {} };

test('managed project tools create edit and list without exposing paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ai-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root);
  const tools = createEditorTools(store, { exportProject: async () => Buffer.from('rendered') });
  const call = async (name: string, args: any) => (tools.find(tool => tool.name === name)!.handler as any)(args, context);
  const created = await call('easyshot.project.create', { name: 'MCP', document: document() });
  assert.equal(created.revision, 1);
  assert.equal(created.path, undefined);
  const listed = await call('easyshot.project.list', {});
  assert.equal(listed.items.length, 1);
  const edited = await call('easyshot.project.edit', { id: created.id, revision: 1, operations: [{ type: 'crop.set', rect: { x: 0, y: 0, width: 1, height: 1 } }] });
  assert.equal(edited.revision, 2);
  await assert.rejects(call('easyshot.project.edit', { id: created.id, revision: 1, operations: [] }), /revision|版本/i);
  const replaced = await call('easyshot.project.update', { id: created.id, revision: 2, document: document() });
  assert.equal(replaced.revision, 3);
  const opened = await call('easyshot.project.get', { id: created.id });
  assert.equal(opened.project.document.width, 1);
});

test('project export requires a managed project and passes validated export options', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ai-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AiProjectStore(root), artifactRoot = join(root, 'artifacts');
  const { ArtifactStore } = await import('../electron/ai-artifacts.ts');
  const artifacts = new ArtifactStore(artifactRoot);
  let received: any;
  const tools = createEditorTools(store, { exportProject: async (value, options, signal) => {
    received = { value, options };
    if (signal.aborted) throw new Error('cancelled');
    return Buffer.from('png-data');
  } }, artifacts);
  const created = await store.create('Export', document());
  const tool = tools.find(item => item.name === 'easyshot.project.export')!;
  const result: any = await (tool.handler as any)({ projectId: created.id, format: 'png', name: 'edited.png' }, context);
  assert.equal(result.artifact.mimeType, 'image/png');
  assert.equal(received.value.width, 1);
  assert.deepEqual((await artifacts.read(result.artifact.id))?.data, Buffer.from('png-data'));
  await assert.rejects((tool.handler as any)({ projectId: created.id, width: 100 }, context));
  await assert.rejects((tool.handler as any)({ projectId: '../../etc/passwd' }, context));
});
