import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/shared/annotations.ts';
import type { Annotation } from '../src/shared/model.ts';

const box: Annotation = { id: 'box', type: 'rectangle', x: 20, y: 30, width: 60, height: 40, color: '#3478d4', stroke: 4 };
const path: Annotation = { ...box, id: 'path', type: 'freehand', x: 100, y: 100, points: [{ x: 100, y: 100 }, { x: 160, y: 140 }] };
const arrow: Annotation = { ...box, id: 'arrow', type: 'arrow', x: 250, y: 240, end: { x: 190, y: 200 } };

test('group translation keeps every coordinate, relative spacing, geometry and unselected reference intact', () => {
  assert.equal(typeof geometry.translateAnnotations, 'function', 'group translation is missing');
  const items = [box, path, arrow], next = geometry.translateAnnotations(items, ['box', 'path'], 10, 20, 400, 300);
  assert.deepEqual(next[0], { ...box, x: 30, y: 50 });
  assert.deepEqual(next[1], { ...path, x: 110, y: 120, points: [{ x: 110, y: 120 }, { x: 170, y: 160 }] });
  assert.strictEqual(next[2], arrow); assert.equal(items[0].x, 20); assert.equal(path.points![0].x, 100);
});
test('one common edge clamp preserves the selected group instead of moving members by different amounts', () => {
  assert.equal(typeof geometry.translateAnnotations, 'function', 'group translation is missing');
  const next = geometry.translateAnnotations([box, path, arrow], ['box', 'arrow'], 1000, 1000, 400, 300);
  assert.deepEqual(next[0], { ...box, x: 170, y: 90 });
  assert.deepEqual(next[2], { ...arrow, x: 400, y: 300, end: { x: 340, y: 260 } });
  const left = geometry.translateAnnotations([box, path], ['box', 'path'], -1000, -1000, 400, 300);
  assert.equal(left[0].x, 0); assert.equal(left[1].x, 80); assert.equal(left[0].y, 0); assert.equal(left[1].y, 70);
});
test('legacy clipped text still uses anchor bounds, masks retain styles, and unchanged movement has no undo delta', () => {
  assert.equal(typeof geometry.translateAnnotations, 'function', 'group translation is missing');
  const text: Annotation = { ...box, id: 'text', type: 'text', x: 390, y: 290, width: 0, height: 0, text: 'Long text' };
  const mask: Annotation = { ...box, id: 'mask', type: 'redact' }, items = [text, mask];
  const next = geometry.translateAnnotations(items, ['text', 'mask'], 100, 100, 400, 300);
  assert.equal(next[0].x, 400); assert.equal(next[1].x, 30); assert.equal(next[1].type, 'redact'); assert.equal(next[1].stroke, 4);
  assert.strictEqual(geometry.translateAnnotations(items, ['text', 'mask'], 0, 0, 400, 300), items);
});
test('batch deletion removes only selected objects, preserves all other order/references and rejects stale or empty selection', () => {
  assert.equal(typeof geometry.deleteAnnotations, 'function', 'batch deletion is missing');
  const items = [box, path, arrow], next = geometry.deleteAnnotations(items, ['box', 'arrow']);
  assert.deepEqual(next, [path]); assert.strictEqual(next[0], path); assert.equal(items.length, 3);
  for (const ids of [[], ['missing'], ['box', 'missing']]) {
    assert.throws(() => geometry.deleteAnnotations(items, ids), /选择|不存在|未找到/);
    assert.throws(() => geometry.translateAnnotations(items, ids, 1, 1, 400, 300), /选择|不存在|未找到/);
  }
  assert.throws(() => geometry.translateAnnotations(items, ['box'], NaN, 1, 400, 300), /坐标|无效/);
});
