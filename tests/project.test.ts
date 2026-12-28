import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '../src/shared/project.ts';
import * as files from '../electron/projects.ts';

const project = {
  format: 'easyshot', version: 1, name: 'Portable fixture',
  document: {
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    width: 1, height: 1, crop: { x: 0, y: 0, width: 1, height: 1 }, annotations: [],
    frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 40, radius: 12, shadow: 'soft' },
  },
};

test('project schema roundtrips embedded source and rejects unsafe sources, invalid bounds and unsupported versions', () => {
  assert.equal(typeof schema.parseProject, 'function', 'versioned project validator must exist');
  assert.deepEqual(schema.parseProject(project), project);
  const annotations = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i), type: 'rectangle', x: 0, y: 0, width: 1, height: 1, color: '#171717', stroke: 4,
  }));
  assert.equal(schema.parseProject({ ...project, document: { ...project.document, annotations } }).document.annotations.length, 2000);
  assert.throws(() => schema.parseProject({ ...project, document: { ...project.document, annotations: [...annotations, { ...annotations[0], id: 'overflow' }] } }), /2000/);
  assert.equal(schema.parseProject({ ...project, document: { ...project.document,
    annotations: [{ ...annotations[0], type: 'arrow', x: 1, y: 1, end: { x: 0, y: 0 } }],
  } }).document.annotations[0].end?.x, 0);
  assert.throws(() => schema.parseProject({ ...project, version: 19 }), /版本/);
  for (const patch of [
    { source: 'https://example.com/image.png' }, { source: 'file:///private/image.png' },
    { source: 'data:image/svg+xml;base64,PHN2Zy8+' }, { source: 'data:image/png;base64,invalid' },
    { width: 0 }, { crop: { x: -1, y: 0, width: 1, height: 1 } },
    { annotations: [{ id: 'a', type: 'script', x: 0, y: 0, width: 1, height: 1, color: '#ffffff', stroke: 4 }] },
    { annotations: [{ id: 'a', type: 'arrow', x: 0, y: 0, width: 1, height: 1, color: '#ffffff', stroke: 4, end: { x: NaN, y: 0 } }] },
    { frame: { ...project.document.frame, padding: 600 } },
  ]) assert.throws(() => schema.parseProject({ ...project, document: { ...project.document, ...patch } }), /项目|背景|留白/);
});

test('project file writes are atomic, bounded and preserve previous target on validation or rename failure', async () => {
  assert.equal(typeof files.writeProject, 'function', 'atomic project persistence must exist');
  assert.equal(typeof files.readProject, 'function', 'portable project reading must exist');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-project-store-'));
  try {
    const path = join(root, 'fixture.easyshot');
    await files.writeProject(path, project);
    assert.deepEqual(await files.readProject(path), project);
    const bytes = await readFile(path, 'utf8');
    await assert.rejects(files.writeProject(path, { ...project, version: 999 }), /版本/);
    assert.equal(await readFile(path,'utf8'), bytes);
    await assert.rejects(files.writeProject(root, project));
    assert.deepEqual(await readdir(root), ['fixture.easyshot']);
    await writeFile(path, 'not JSON');
    await assert.rejects(files.readProject(path), /项目/);
    await writeFile(path, JSON.stringify({ ...project, version: 99 }));
    await assert.rejects(files.readProject(path), /版本/);
    await truncate(path, schema.maxProjectBytes + 1);
    await assert.rejects(files.readProject(path), /75 MB/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
