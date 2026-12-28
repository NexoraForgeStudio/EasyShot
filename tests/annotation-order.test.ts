import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/shared/annotations.ts';
import type { Annotation } from '../src/shared/model.ts';

const shape = (id: string, type: Annotation['type'] = 'rectangle'): Annotation =>
  ({ id, type, x: 20, y: 30, width: 60, height: 40, color: '#3478d4', stroke: 4 });
const ids = (items: readonly Annotation[]) => items.map(a => a.id);

test('four layer actions move exactly the selected object without mutating geometry or references', () => {
  assert.equal(typeof geometry.reorderAnnotation, 'function', 'annotation ordering is missing');
  const items = [shape('a'), shape('b'), shape('c'), shape('d')];
  assert.deepEqual(ids(geometry.reorderAnnotation(items, 'b', 'up')), ['a', 'c', 'b', 'd']);
  assert.deepEqual(ids(geometry.reorderAnnotation(items, 'c', 'down')), ['a', 'c', 'b', 'd']);
  assert.deepEqual(ids(geometry.reorderAnnotation(items, 'b', 'front')), ['a', 'c', 'd', 'b']);
  assert.deepEqual(ids(geometry.reorderAnnotation(items, 'c', 'back')), ['c', 'a', 'b', 'd']);
  const next = geometry.reorderAnnotation(items, 'b', 'front');
  assert.notStrictEqual(next, items);
  for (const item of items) assert.strictEqual(next.find(a => a.id === item.id), item);
  assert.deepEqual(ids(items), ['a', 'b', 'c', 'd']);
});

test('redaction slots and relative order remain fixed when ordinary layers skip over them', () => {
  assert.equal(typeof geometry.reorderAnnotation, 'function', 'annotation ordering is missing');
  const items = [shape('mask-a', 'redact'), shape('a'), shape('mask-b', 'redact'), shape('b'), shape('c')];
  assert.deepEqual(ids(geometry.reorderAnnotation(items, 'a', 'up')), ['mask-a', 'b', 'mask-b', 'a', 'c']);
  const front = geometry.reorderAnnotation(items, 'a', 'front');
  assert.deepEqual(ids(front), ['mask-a', 'b', 'mask-b', 'c', 'a']);
  assert.strictEqual(front[0], items[0]); assert.strictEqual(front[2], items[2]);
  assert.deepEqual(ids(geometry.reorderAnnotation(front, 'a', 'back')), ids(items));
  assert.strictEqual(geometry.hitTestAnnotations(front, { x: 20, y: 40 }, 0), items[2]);
});

test('boundary and single-layer actions return the same array instead of adding undo history', () => {
  assert.equal(typeof geometry.reorderAnnotation, 'function', 'annotation ordering is missing');
  const items = [shape('mask', 'redact'), shape('a'), shape('b')];
  for (const action of ['down', 'back'] as const) assert.strictEqual(geometry.reorderAnnotation(items, 'a', action), items);
  for (const action of ['up', 'front'] as const) assert.strictEqual(geometry.reorderAnnotation(items, 'b', action), items);
  const single = [items[0], items[1]];
  for (const action of ['up', 'down', 'front', 'back'] as const) assert.strictEqual(geometry.reorderAnnotation(single, 'a', action), single);
});

test('invalid IDs, unsupported actions and direct attempts to reorder privacy layers fail explicitly', () => {
  assert.equal(typeof geometry.reorderAnnotation, 'function', 'annotation ordering is missing');
  const items = [shape('mask', 'redact'), shape('a')];
  assert.throws(() => geometry.reorderAnnotation(items, 'missing', 'up'), /不存在|未找到/);
  assert.throws(() => geometry.reorderAnnotation(items, 'mask', 'back'), /打码|隐私/);
  // @ts-expect-error Verify the runtime guard for an unsupported action.
  assert.throws(() => geometry.reorderAnnotation(items, 'a', 'sideways'), /顺序|操作/);
});
