import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import { parseProject } from '../src/shared/project.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgo=';
const original: EditorDocument = {
  source, width: 200, height: 100, crop: { x: 0, y: 0, width: 200, height: 100 },
  annotations: [{ id: 'arrow', type: 'arrow', x: 20, y: 30, width: 40, height: 20, end: { x: 60, y: 50 }, color: '#ed5b45', stroke: 4 }],
};

test('appending preserves original pixels and editable marks, with left-aligned original-size image bands', () => {
  assert.equal(typeof editor.appendImageStack, 'function', 'image append layout is missing');
  const next = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  assert.deepEqual([next.width, next.height, next.crop], [300, 180, { x: 0, y: 0, width: 300, height: 180 }]);
  assert.deepEqual(next.imageStack, [
    { id: 'first', name: '原图', width: 200, height: 100 },
    { id: 'second', name: 'Second', width: 300, height: 80 },
  ]);
  assert.deepEqual(next.annotations[0], { ...original.annotations[0], imageId: 'first' });
  assert.equal(original.annotations[0].imageId, undefined);
});

test('reordering moves arrow endpoints and every path node with their image, and undo restores the complete document', () => {
  assert.equal(typeof editor.reorderImageStack, 'function', 'image reorder layout is missing');
  const appended = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  appended.annotations.push({ id: 'path', type: 'freehand', x: 10, y: 120, width: 40, height: 20, points: [{ x: 10, y: 120 }, { x: 50, y: 140 }], color: '#171717', stroke: 4, imageId: 'second' });
  const next = editor.reorderImageStack(appended, 'second', -1);
  assert.deepEqual(next.imageStack?.map(item => item.id), ['second', 'first']);
  assert.deepEqual(next.annotations[0], { ...appended.annotations[0], y: 110, end: { x: 60, y: 130 } });
  assert.deepEqual(next.annotations[1].points, [{ x: 10, y: 20 }, { x: 50, y: 40 }]);
  assert.strictEqual(editor.undo(editor.commit(editor.createTimeline(appended), next)).present, appended);
  assert.strictEqual(editor.reorderImageStack(next, 'second', -1), next);
});

test('stack limits and ambiguous cropped reorder fail explicitly without changing the document', () => {
  assert.equal(typeof editor.appendImageStack, 'function', 'image append layout is missing');
  assert.throws(() => editor.appendImageStack(original, { id: 'huge', name: 'Huge', width: 30000, height: 30000 }, 'first'), /像素|尺寸/);
  const next = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  assert.throws(() => editor.reorderImageStack({ ...next, crop: { x: 0, y: 10, width: 200, height: 100 } }, 'second', -1), /裁剪/);
  assert.throws(() => editor.reorderImageStack(next, 'missing', 1), /不存在|未找到/);
});

test('version 6 retains image membership and rejects incompatible versions and broken band references', () => {
  assert.equal(typeof editor.appendImageStack, 'function', 'image append layout is missing');
  const document = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  const project = { format: 'easyshot', version: 6, name: 'Stack', document };
  assert.deepEqual(parseProject(project).document, document);
  assert.throws(() => parseProject({ ...project, version: 5 }), /版本/);
  assert.throws(() => parseProject({ ...project, document: { ...document, imageStack: document.imageStack!.slice(1) } }), /拼接|所属/);
  assert.throws(() => parseProject({ ...project, document: { ...document, annotations: [{ ...document.annotations[0], imageId: 'missing' }] } }), /所属/);
});

test('new marks resolve to image bands, including a seam and the final edge', () => {
  const document = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  assert.equal(editor.imageAtPoint(document, { x: 10, y: 99 }), 'first');
  assert.equal(editor.imageAtPoint(document, { x: 10, y: 100 }), 'second');
  assert.equal(editor.imageAtPoint(document, { x: 10, y: 180 }), 'second');
  assert.equal(editor.imageAtPoint(original, { x: 10, y: 20 }), undefined);
});

test('cross-image marks that would overflow reject sorting instead of truncating coordinates', () => {
  const document = editor.appendImageStack(original, { id: 'second', name: 'Second', width: 300, height: 80 }, 'first');
  const crossed = { ...document, annotations: [{ ...document.annotations[0], y: 90, height: 70, end: { x: 60, y: 160 } }] };
  assert.throws(() => editor.reorderImageStack(crossed, 'first', 1), /跨图片标注/);
  assert.equal(crossed.annotations[0].end.y, 160);
});

test('append enforces the exact 20-image limit and invalid dimensions without changing prior bands', () => {
  let document = original;
  for (let i = 1; i < 20; i++) document = editor.appendImageStack(document, { id: String(i), name: String(i), width: 1, height: 1 }, 'first');
  assert.equal(document.imageStack?.length, 20);
  assert.throws(() => editor.appendImageStack(document, { id: 'overflow', name: 'Overflow', width: 1, height: 1 }, 'first'), /20/);
  for (const width of [0, NaN, 1.5, 30001]) assert.throws(() => editor.appendImageStack(original, { id: 'bad', name: 'Bad', width, height: 1 }, 'first'), /尺寸/);
});
