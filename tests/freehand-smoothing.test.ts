import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import { parseProject } from '../src/shared/project.ts';
import type { Annotation, Point } from '../src/shared/model.ts';

function smooth(points: readonly Point[]): Point[] {
  assert.equal(typeof editor.smoothFreehandPoints, 'function', 'shared pencil smoothing must exist');
  return editor.smoothFreehandPoints(points);
}

test('smoothing preserves dots, two-point strokes and exact endpoints without mutating samples', () => {
  for (const points of [[{ x: 10, y: 20 }], [{ x: 10, y: 20 }, { x: 30, y: 40 }]]) {
    const original = structuredClone(points), result = smooth(points);
    assert.deepEqual(result, original);
    assert.notEqual(result, points);
    assert.notEqual(result[0], points[0]);
  }
  const points = [{ x: 0, y: 0 }, { x: 4, y: 8 }, { x: 8, y: 0 }];
  const original = structuredClone(points);
  assert.deepEqual(smooth(points), [{ x: 0, y: 0 }, { x: 4, y: 4 }, { x: 8, y: 0 }]);
  assert.deepEqual(points, original);
});

test('smoothing measurably suppresses alternating jitter along both drawing axes', () => {
  for (const vertical of [false, true]) {
    const points = Array.from({ length: 101 }, (_, i) => {
      const axis = i * 2, jitter = i % 2 ? 4 : -4;
      return vertical ? { x: 100 + jitter, y: axis } : { x: axis, y: 100 + jitter };
    });
    const result = smooth(points);
    const error = (path: Point[]) => path.slice(2, -2).reduce((sum, point) => sum + Math.abs((vertical ? point.x : point.y) - 100), 0);
    assert.ok(error(result) <= error(points) * 0.1, 'interior jitter must fall by at least 90%');
    assert.deepEqual(result[0], points[0]);
    assert.deepEqual(result.at(-1), points.at(-1));
  }
});

test('straight evenly sampled lines and repeated points remain exact', () => {
  for (const points of [
    Array.from({ length: 40 }, (_, i) => ({ x: i * 3, y: i * 2 })),
    Array.from({ length: 40 }, () => ({ x: 7, y: 9 })),
  ]) assert.deepEqual(smooth(points), points);
});

test('local smoothing never overshoots sample bounds and does not join separate strokes', () => {
  const points = [{ x: 0, y: 30 }, { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }];
  const result = smooth(points);
  assert.equal(result.length, points.length);
  assert.ok(result.every(point => point.x >= 0 && point.x <= 30 && point.y >= 0 && point.y <= 30));
  assert.deepEqual(smooth([{ x: 300, y: 200 }]), [{ x: 300, y: 200 }]);
  assert.deepEqual(smooth(points), result);
});

test('the maximum stroke stays bounded without dropping or adding editable nodes', () => {
  const points = Array.from({ length: editor.maxFreehandPoints }, (_, i) => ({ x: i, y: i % 2 ? 12 : 8 }));
  const result = smooth(points);
  assert.equal(result.length, editor.maxFreehandPoints);
  assert.ok(result.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
  assert.equal(result[200].y, 10);
});

test('invalid or excessive samples fail explicitly instead of silently returning a stroke', () => {
  for (const points of [[], [{ x: NaN, y: 1 }], [{ x: 1, y: Infinity }],
    Array.from({ length: editor.maxFreehandPoints + 1 }, () => ({ x: 1, y: 1 }))]) {
    assert.throws(() => smooth(points), /画笔|4096/);
  }
});

test('smoothed geometry remains an ordinary editable legacy-compatible project stroke and a single undo step', () => {
  const points = smooth([{ x: 20, y: 30 }, { x: 40, y: 50 }, { x: 60, y: 30 }]);
  const annotation: Annotation = { id: 'smooth', type: 'freehand', color: '#ed5b45', stroke: 4, ...editor.freehandBounds(points), points };
  const document = { source: 'data:image/png;base64,iVBORw0KGgoAAA==', width: 400, height: 300, crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [] as Annotation[] };
  const timeline = editor.commit(editor.createTimeline(document), { ...document, annotations: [annotation] });
  assert.equal(timeline.past.length, 1);
  assert.deepEqual(editor.undo(timeline).present, document);
  assert.deepEqual(editor.redo(editor.undo(timeline)).present.annotations, [annotation]);
  const project = { format: 'easyshot', version: 2, name: 'Smoothed pencil', document: timeline.present };
  assert.deepEqual(parseProject(JSON.parse(JSON.stringify(project))), project);
});
