import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import type { EditorDocument, Point, Rect } from '../src/shared/model.ts';

const bounds = { x: 20, y: 30, width: 400, height: 300 };

test('crop presets reuse capture ratios and reduce current visible-image dimensions to integer units', () => {
  assert.equal(typeof editor.cropRatio, 'function');
  assert.equal(editor.cropRatio('free', bounds), undefined);
  assert.deepEqual(editor.cropRatio('original', bounds), { width: 4, height: 3 });
  assert.deepEqual(editor.cropRatio('16:9', bounds), { width: 16, height: 9 });
  assert.deepEqual(editor.cropRatio('9:16', bounds), { width: 9, height: 16 });
  assert.deepEqual(editor.cropRatio('original', { ...bounds, width: 401, height: 299 }), { width: 401, height: 299 });
  assert.throws(() => Reflect.apply(editor.cropRatio, undefined, ['unknown', bounds]), /比例/);
});

test('free crop rounds endpoints once and preserves current-region clipping in all drag directions', () => {
  assert.equal(typeof editor.cropSelection, 'function');
  for (const [a, b] of [
    [{ x: 40.6, y: 50.2 }, { x: 300.2, y: 240.8 }],
    [{ x: 300.2, y: 240.8 }, { x: 40.6, y: 50.2 }],
    [{ x: 300.2, y: 50.2 }, { x: 40.6, y: 240.8 }],
  ]) assert.deepEqual(editor.cropSelection(a, b, bounds, 'free'), { x: 41, y: 50, width: 259, height: 191 });
  assert.deepEqual(editor.cropSelection({ x: -10, y: 20 }, { x: 500, y: 500 }, bounds, 'free'), bounds);
});

test('preset drag keeps its starting corner anchored, integer ratio exact and selection inside the visible crop', () => {
  const start = { x: 200, y: 180 };
  for (const [end, expected] of [
    [{ x: 400, y: 310 }, { x: 200, y: 180, width: 192, height: 108 }],
    [{ x: 0, y: 310 }, { x: 24, y: 180, width: 176, height: 99 }],
    [{ x: 400, y: 0 }, { x: 200, y: 72, width: 192, height: 108 }],
    [{ x: 0, y: 0 }, { x: 24, y: 81, width: 176, height: 99 }],
  ] as [Point, Rect][]) assert.deepEqual(editor.cropSelection(start, end, bounds, '16:9'), expected);
});

test('snapping only targets the visible region edges, uses an inclusive threshold and never invents interior targets', () => {
  assert.deepEqual(editor.cropSelection({ x: 27, y: 37 }, { x: 412, y: 322 }, bounds, 'free', { x: 8, y: 8 }), bounds);
  assert.deepEqual(editor.cropSelection({ x: 29, y: 39 }, { x: 411, y: 321 }, bounds, 'free', { x: 8, y: 8 }),
    { x: 29, y: 39, width: 382, height: 282 });
  assert.deepEqual(editor.cropSelection({ x: 120, y: 130 }, { x: 220, y: 230 }, bounds, 'free', { x: 8, y: 8 }),
    { x: 120, y: 130, width: 100, height: 100 });
  // At 200% display scale, eight CSS pixels are four source pixels.
  assert.equal(editor.cropSelection({ x: 25, y: 35 }, { x: 415, y: 325 }, bounds, 'free', { x: 4, y: 4 }).x, 25);
});

test('ratio takes precedence over endpoint snapping without moving the anchored corner or expanding past bounds', () => {
  assert.deepEqual(editor.cropSelection({ x: 27, y: 37 }, { x: 415, y: 325 }, bounds, '16:9', { x: 8, y: 8 }),
    { x: 20, y: 30, width: 400, height: 225 });
  assert.deepEqual(editor.cropSelection({ x: 400, y: 300 }, { x: 23, y: 33 }, bounds, '1:1', { x: 8, y: 8 }),
    { x: 130, y: 30, width: 270, height: 270 });
});

test('numeric crops use the same integer geometry as preview and reject empty, non-finite or too-small preset selections', () => {
  assert.equal(typeof editor.cropInputRect, 'function');
  assert.deepEqual(editor.cropInputRect({ x: 40, y: 50, width: 101, height: 80 }, bounds, '4:3'),
    { x: 40, y: 50, width: 100, height: 75 });
  assert.deepEqual(editor.cropInputRect({ x: -10, y: 20, width: 600, height: 500 }, bounds, 'free'), bounds);
  for (const invalid of [
    { x: NaN, y: 50, width: 100, height: 80 }, { x: 40, y: 50, width: -1, height: 80 },
    { x: 500, y: 50, width: 100, height: 80 }, { x: 40, y: 50, width: 1, height: 1 },
  ]) assert.throws(() => editor.cropInputRect(invalid, bounds, '16:9'), /裁剪/);
  assert.throws(() => editor.cropSelection({ x: NaN, y: 50 }, { x: 100, y: 100 }, bounds, 'free'), /裁剪/);
  assert.throws(() => editor.cropSelection({ x: 40, y: 50 }, { x: 100, y: 100 }, bounds, 'free', { x: -1, y: 8 }), /吸附/);
});

test('crop output preserves editable assets and flips, and a no-op crop creates no undo step', () => {
  const document: EditorDocument = { source: 'data:image/png;base64,fixture', width: 500, height: 400, crop: bounds,
    annotations: [{ id: 'arrow', type: 'arrow', arrowStyle: 'curve', x: 80, y: 80, width: 200, height: 0,
      end: { x: 280, y: 80 }, control: { x: 180, y: 200 }, color: '#087f72', stroke: 4 }],
    flip: { horizontal: true, vertical: true } };
  assert.equal(editor.cropDocument(document, bounds), document);
  const selection = editor.cropInputRect({ ...bounds, width: 200, height: 150 }, bounds, '4:3');
  const next = editor.cropDocument(document, selection);
  assert.equal(next.annotations, document.annotations);
  assert.equal(next.source, document.source);
  assert.equal(next.flip, document.flip);
  const state = editor.commit(editor.createTimeline(document), next);
  assert.equal(editor.undo(state).present, document);
  assert.equal(editor.redo(editor.undo(state)).present, next);
});
