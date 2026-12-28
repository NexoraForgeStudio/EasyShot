import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import { parseProject } from '../src/shared/project.ts';

const mark = { id: 'new', x: 10, y: 10, width: 60, height: 30, color: '#3478d4', stroke: 4 };
const document = {
  source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  width: 100, height: 100, crop: { x: 0, y: 0, width: 100, height: 100 }, annotations: [],
};
const project = { format: 'easyshot', version: 2, name: 'Drawing', document };

test('ellipse drags support reverse coordinates, clipping and an explicit circular constraint', () => {
  assert.equal(typeof editor.ellipseRect, 'function', 'ellipse geometry is missing');
  assert.deepEqual(editor.ellipseRect({ x: 80, y: 70 }, { x: 20, y: 40 }, 100, 100), { x: 20, y: 40, width: 60, height: 30 });
  assert.deepEqual(editor.ellipseRect({ x: 80, y: 70 }, { x: 20, y: 40 }, 100, 100, true), { x: 50, y: 40, width: 30, height: 30 });
  assert.deepEqual(editor.ellipseRect({ x: 80, y: 70 }, { x: 200, y: 200 }, 100, 100, true), { x: 80, y: 70, width: 20, height: 20 });
});

test('freehand geometry preserves loops and dots while bounding finite point arrays', () => {
  assert.equal(typeof editor.freehandBounds, 'function', 'freehand geometry is missing');
  assert.deepEqual(editor.freehandBounds([{ x: 20, y: 30 }, { x: 70, y: 40 }, { x: 20, y: 30 }]), { x: 20, y: 30, width: 50, height: 10 });
  assert.deepEqual(editor.freehandBounds([{ x: 20, y: 30 }]), { x: 20, y: 30, width: 0, height: 0 });
  assert.throws(() => editor.freehandBounds([]), /画笔/);
  assert.throws(() => editor.freehandBounds([{ x: Infinity, y: 0 }]), /画笔/);
  assert.equal(editor.freehandBounds(Array.from({ length: 4096 }, () => ({ x: 0, y: 0 }))).width, 0);
  assert.throws(() => editor.freehandBounds(Array.from({ length: 4097 }, () => ({ x: 0, y: 0 }))), /4096/);
});

test('version 2 roundtrips ellipse and freehand, retaining legacy project compatibility', () => {
  const annotations = [
    { ...mark, type: 'ellipse' },
    { ...mark, id: 'path', type: 'freehand', points: [{ x: 10, y: 10 }, { x: 70, y: 40 }, { x: 10, y: 10 }] },
  ];
  const value = { ...project, document: { ...document, annotations } };
  assert.deepEqual(parseProject(value), value);
  assert.equal(parseProject({ ...project, version: 1 }).version, 1);
  assert.throws(() => parseProject({ ...value, version: 1 }), /版本/);
  for (const a of [
    { ...annotations[0], x: 90 }, { ...annotations[1], points: [] },
    { ...annotations[1], points: [{ x: 200, y: 10 }] },
    { ...annotations[1], width: 1 },
    { ...annotations[1], points: [{ x: NaN, y: 10 }] },
  ]) assert.throws(() => parseProject({ ...project, document: { ...document, annotations: [a] } }), /项目|画笔/);
});

test('projects enforce the exact total freehand point budget without expanding imported data', () => {
  const paths = Array.from({ length: 25 }, (_, i) => ({
    ...mark, id: String(i), type: 'freehand', x: 10, y: 10, width: 0, height: 0,
    points: Array.from({ length: 4000 }, () => ({ x: 10, y: 10 })),
  }));
  const valid = { ...project, document: { ...document, annotations: paths } };
  assert.equal(parseProject(valid).document.annotations.length, 25);
  const overflow = [...paths, { ...paths[0], id: 'overflow', points: [{ x: 10, y: 10 }] }];
  assert.throws(() => parseProject({ ...project, document: { ...document, annotations: overflow } }), /100000|10 万/);
});
