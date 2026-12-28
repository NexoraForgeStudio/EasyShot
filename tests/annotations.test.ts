import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { Annotation } from '../src/shared/model.ts';

const base = { id: 'a', x: 20, y: 30, width: 60, height: 40, color: '#3478d4', stroke: 4 };
async function helpers() {
  const url = new URL('../src/shared/annotations.ts', import.meta.url);
  assert.ok(existsSync(url), 'annotation object-editing geometry is missing');
  return import(url.href) as Promise<typeof import('../src/shared/annotations.ts')>;
}

test('hit testing follows painted shapes, arrowheads, dots, text metrics and redaction-last stacking', async () => {
  const { hitTestAnnotations, annotationBounds } = await helpers();
  const rect: Annotation = { ...base, type: 'rectangle' }, ellipse: Annotation = { ...base, type: 'ellipse' };
  assert.equal(hitTestAnnotations([rect], { x: 50, y: 50 }, 2), undefined);
  assert.equal(hitTestAnnotations([rect], { x: 20, y: 50 }, 2)?.id, 'a');
  assert.equal(hitTestAnnotations([ellipse], { x: 20, y: 30 }, 2), undefined);
  assert.equal(hitTestAnnotations([ellipse], { x: 20, y: 50 }, 2)?.id, 'a');
  const path: Annotation = { ...base, type: 'freehand', width: 40, height: 40, points: [{ x: 20, y: 30 }, { x: 60, y: 70 }] };
  assert.equal(hitTestAnnotations([path], { x: 21, y: 69 }, 2), undefined);
  assert.equal(hitTestAnnotations([path], { x: 40, y: 50 }, 2)?.id, 'a');
  assert.equal(hitTestAnnotations([{ ...path, points: [{ x: 20, y: 30 }], width: 0, height: 0 }], { x: 22, y: 30 }, 0)?.id, 'a');
  const arrow: Annotation = { ...base, type: 'arrow', x: 80, y: 70, end: { x: 20, y: 30 } };
  const bounds = annotationBounds(arrow);
  assert.ok(bounds.x <= 20 && bounds.y <= 30 && bounds.x + bounds.width >= 80 && bounds.y + bounds.height >= 70);
  assert.equal(hitTestAnnotations([arrow], { x: 50, y: 50 }, 2)?.id, 'a');
  const text: Annotation = { ...base, type: 'text', width: 0, height: 0, text: 'AB\nC' };
  assert.deepEqual(annotationBounds(text, (line, size) => line.length * size), { x: 20, y: 30, width: 40, height: 46 });
  assert.equal(hitTestAnnotations([text], { x: 30, y: 65 }, 0, (line, size) => line.length * size)?.id, 'a');
  const redact: Annotation = { ...base, id: 'private', type: 'redact' };
  assert.equal(hitTestAnnotations([redact, path], { x: 40, y: 50 }, 2)?.id, 'private');
  assert.equal(hitTestAnnotations([rect, { ...rect, id: 'top' }], { x: 20, y: 50 }, 2)?.id, 'top');
  assert.throws(() => hitTestAnnotations([rect], { x: NaN, y: 0 }, 2), /坐标/);
});

test('movement clamps original coordinates, moves arrow endpoints and every path point without mutating undo snapshots', async () => {
  const { translateAnnotation } = await helpers();
  const rect: Annotation = { ...base, type: 'rectangle' };
  assert.deepEqual(translateAnnotation(rect, 200, -200, 100, 100), { ...rect, x: 40, y: 0 });
  assert.strictEqual(translateAnnotation(rect, 0, 0, 100, 100), rect);
  const arrow: Annotation = { ...base, type: 'arrow', x: 80, y: 70, end: { x: 20, y: 30 } };
  assert.deepEqual(translateAnnotation(arrow, -100, 100, 100, 100), { ...arrow, x: 60, y: 100, end: { x: 0, y: 60 } });
  const path: Annotation = { ...base, type: 'freehand', points: [{ x: 20, y: 30 }, { x: 80, y: 70 }, { x: 20, y: 30 }] };
  const moved = translateAnnotation(path, 5, 8, 100, 100);
  assert.deepEqual(moved.points, [{ x: 25, y: 38 }, { x: 85, y: 78 }, { x: 25, y: 38 }]);
  assert.equal(path.points![0].x, 20); assert.equal(path.x, 20);
  assert.notStrictEqual(moved.points, path.points);
  assert.throws(() => translateAnnotation(rect, Infinity, 0, 100, 100), /坐标/);
});

test('property edits are validated, immutable, preserve geometry and treat unchanged apply as no edit', async () => {
  const { editAnnotation } = await helpers();
  const text: Annotation = { ...base, type: 'text', text: 'Before' };
  const changed = editAnnotation(text, { color: '#8556c8', stroke: 64, text: 'After\n第二行' });
  assert.deepEqual(changed, { ...text, color: '#8556c8', stroke: 64, text: 'After\n第二行' });
  assert.equal(text.text, 'Before');
  assert.strictEqual(editAnnotation(text, { color: text.color, stroke: text.stroke, text: text.text }), text);
  assert.equal(editAnnotation(text, { fontSize: 24 }).stroke, 4.8);
  const small = { ...text, stroke: 2 };
  assert.strictEqual(editAnnotation(small, { fontSize: 16 }), small);
  for (const fontSize of [0, 15, 321, NaN]) assert.throws(() => editAnnotation(text, { fontSize }), /文字/);
  for (const patch of [{ color: 'red' }, { stroke: NaN }, { stroke: 0 }, { stroke: 65 }, { text: ' ' }, { text: 'x'.repeat(301) }]) {
    assert.throws(() => editAnnotation(text, patch), /标注|文字/);
  }
  const redact: Annotation = { ...base, type: 'redact' };
  assert.throws(() => editAnnotation(redact, { color: '#ffffff' }), /打码/);
});
