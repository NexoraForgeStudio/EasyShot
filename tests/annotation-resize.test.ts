import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/shared/annotations.ts';
import type { Annotation } from '../src/shared/model.ts';

const base = { id: 'size', x: 20, y: 30, width: 60, height: 40, color: '#3478d4', stroke: 4 };
test('numeric box resizing is immutable, exact, stroke-preserving and rejects invalid or overflowing dimensions', () => {
  assert.equal(typeof geometry.resizeAnnotation, 'function', 'object resize transform is missing');
  const a: Annotation = { ...base, type: 'ellipse' };
  assert.deepEqual(geometry.resizeAnnotation(a, { x: 20, y: 30, width: 120, height: 60 }, 400, 300), { ...a, width: 120, height: 60 });
  assert.strictEqual(geometry.resizeAnnotation(a, base, 400, 300), a);
  for (const target of [{ ...base, width: 0 }, { ...base, height: NaN }, { ...base, x: -1 }, { ...base, width: 400 }]) {
    assert.throws(() => geometry.resizeAnnotation(a, target, 400, 300), /尺寸|范围|超出/);
  }
});
test('path and reverse-arrow resizing scales every original coordinate without changing directions, IDs, point counts or line widths', () => {
  assert.equal(typeof geometry.resizeAnnotation, 'function', 'object resize transform is missing');
  const path: Annotation = { ...base, type: 'freehand', points: [{ x: 20, y: 30 }, { x: 80, y: 70 }, { x: 20, y: 30 }] };
  const moved = geometry.resizeAnnotation(path, { x: 10, y: 20, width: 120, height: 80 }, 400, 300);
  assert.deepEqual(moved.points, [{ x: 10, y: 20 }, { x: 130, y: 100 }, { x: 10, y: 20 }]);
  assert.equal(moved.stroke, 4); assert.equal(path.points![1].x, 80);
  const arrow: Annotation = { ...base, type: 'arrow', x: 80, y: 70, end: { x: 20, y: 30 } };
  assert.deepEqual(geometry.resizeBounds(arrow), { x: 20, y: 30, width: 60, height: 40 });
  assert.deepEqual(geometry.resizeAnnotation(arrow, { x: 10, y: 20, width: 120, height: 80 }, 400, 300),
    { ...arrow, x: 130, y: 100, width: 120, height: 80, end: { x: 10, y: 20 } });
  const line: Annotation = { ...path, height: 0, points: [{ x: 20, y: 30 }, { x: 80, y: 30 }] };
  assert.deepEqual(geometry.resizeAnnotation(line, { x: 20, y: 30, width: 100, height: 0 }, 400, 300).points, [{ x: 20, y: 30 }, { x: 120, y: 30 }]);
  assert.throws(() => geometry.resizeAnnotation(line, { x: 20, y: 30, width: 100, height: 10 }, 400, 300), /零|水平|退化/);
  assert.throws(() => geometry.resizeFromHandle({ ...line, width: 0, points: [{ x: 20, y: 30 }] }, 'se', { x: 40, y: 50 }, 400, 300), /单点|无法缩放/);
});
test('corner resizing anchors the opposite corner, clamps image edges and prevents flips while Shift preserves the aspect ratio', () => {
  assert.equal(typeof geometry.resizeFromHandle, 'function', 'corner resize geometry is missing');
  const a: Annotation = { ...base, type: 'rectangle' };
  assert.deepEqual(geometry.resizeFromHandle(a, 'nw', { x: 30, y: 40 }, 100, 100), { ...a, x: 30, y: 40, width: 50, height: 30 });
  assert.deepEqual(geometry.resizeFromHandle(a, 'se', { x: 200, y: 200 }, 100, 100), { ...a, width: 80, height: 70 });
  assert.deepEqual(geometry.resizeFromHandle(a, 'nw', { x: 100, y: 100 }, 100, 100), { ...a, x: 79, y: 69, width: 1, height: 1 });
  const locked = geometry.resizeFromHandle(a, 'se', { x: 100, y: 80 }, 100, 100, true);
  assert.equal(locked.width, 80); assert.ok(Math.abs(locked.width / locked.height - 1.5) < 1e-9);
  assert.equal(locked.stroke, 4);
});
test('text handle sizing changes font proportionally using actual metrics, preserves the anchor and enforces exact font limits', () => {
  assert.equal(typeof geometry.resizeFromHandle, 'function', 'text resize geometry is missing');
  const measure = (line: string, size: number) => line.length * (size + size * size * 0.001);
  const a: Annotation = { ...base, type: 'text', width: 0, height: 0, text: 'AB' };
  const grown = geometry.resizeFromHandle(a, 'se', { x: 101.6, y: 70 }, 400, 300, false, measure);
  assert.equal(grown.stroke, 8); assert.equal(grown.x, 20); assert.equal(grown.y, 30);
  assert.equal(geometry.annotationBounds(grown, measure).width, measure('AB', 40));
  const old = geometry.annotationBounds(a, measure), shrunk = geometry.resizeFromHandle(a, 'nw', { x: 0, y: 0 }, 400, 300, false, measure);
  const actual = geometry.annotationBounds(shrunk, measure);
  assert.ok(actual.x >= 0 && actual.y >= 0);
  assert.ok(Math.abs(actual.x + actual.width - old.x - old.width) < 1e-6);
  assert.ok(Math.abs(actual.y + actual.height - old.y - old.height) < 1e-6);
  assert.equal(geometry.annotationFontSize(geometry.resizeFromHandle(a, 'se', { x: 21, y: 31 }, 400, 300, false, measure).stroke), 16);
  const largest = geometry.resizeFromHandle(a, 'se', { x: 3000, y: 3000 }, 4000, 4000, false, measure);
  assert.equal(geometry.annotationFontSize(largest.stroke), 320);
});

test('text fits measured glyphs inside the image and reports impossible minimum sizes or off-image anchors', () => {
  const measure = (line: string, size: number) => line.length * (size + size * size * 0.001);
  const a: Annotation = { ...base, type: 'text', width: 0, height: 0, text: 'AB' };
  const fitted = geometry.resizeFromHandle(a, 'se', { x: 101.6, y: 70 }, 101.6, 300, false, measure);
  const bounds = geometry.annotationBounds(fitted, measure);
  assert.ok(bounds.x + bounds.width <= 101.6);
  assert.ok(geometry.annotationFontSize(fitted.stroke) >= 39 && geometry.annotationFontSize(fitted.stroke) < 40);
  assert.throws(() => geometry.resizeFromHandle({ ...a, y: 299 }, 'se', { x: 100, y: 300 }, 400, 300, false, measure), /最小|空间/);
  assert.throws(() => geometry.resizeFromHandle({ ...a, x: 390 }, 'nw', { x: 200, y: 10 }, 400, 300, false, measure), /控制点|范围/);
});

test('all remaining corner anchors and vertical zero-axis resizing preserve original-image coordinates', () => {
  const a: Annotation = { ...base, type: 'rectangle' };
  assert.deepEqual(geometry.resizeFromHandle(a, 'ne', { x: 100, y: 20 }, 400, 300), { ...a, y: 20, width: 80, height: 50 });
  assert.deepEqual(geometry.resizeFromHandle(a, 'sw', { x: 10, y: 100 }, 400, 300), { ...a, x: 10, width: 70, height: 70 });
  const vertical: Annotation = { ...base, type: 'arrow', width: 0, end: { x: 20, y: 70 } };
  assert.deepEqual(geometry.resizeFromHandle(vertical, 'se', { x: 80, y: 90 }, 400, 300, true), { ...vertical, height: 60, end: { x: 20, y: 90 } });
});
