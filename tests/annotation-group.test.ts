import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as annotations from '../src/shared/annotations.ts';
import type { Annotation } from '../src/shared/model.ts';

async function api() {
  const path = new URL('../src/shared/annotation-group.ts', import.meta.url);
  assert.ok(existsSync(path), 'group transforms and path node editing are missing');
  return import(path.href);
}
const shapes: Annotation[] = [
  { id: 'rect', type: 'rectangle', x: 100, y: 100, width: 40, height: 20, color: '#ff0000', stroke: 4 },
  { id: 'path', type: 'freehand', x: 160, y: 100, width: 40, height: 20, points: [{ x: 160, y: 100 }, { x: 200, y: 120 }], color: '#0000ff', stroke: 4 },
  { id: 'mask', type: 'redact', x: 300, y: 300, width: 20, height: 20, color: '#000000', stroke: 4 },
];
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('group rotation is rigid around the common center and preserves identities, layers and unrelated masks', async () => {
  const { transformAnnotationGroup } = await api(), before = structuredClone(shapes);
  const result = transformAnnotationGroup(shapes, ['rect', 'path'], { degrees: 90, scale: 1 }, 400, 400);
  near(result[0].x, 130);near(result[0].y, 70);near(result[0].rotation!, 90);
  near(result[1].x, 130);near(result[1].y, 130);near(result[1].rotation!, 90);
  assert.deepEqual(result.map(a => a.id), shapes.map(a => a.id));assert.equal(result[2], shapes[2]);assert.deepEqual(shapes, before);
  const restored = transformAnnotationGroup(result, ['rect', 'path'], { degrees: -90, scale: 1 }, 400, 400);
  for (let i = 0; i < 2; i++) {near(restored[i].x, shapes[i].x);near(restored[i].y, shapes[i].y);assert.equal(restored[i].rotation, undefined);}
});

test('uniform group scaling transforms every path/end coordinate, text size and counter while retaining individual rotation', async () => {
  const { transformAnnotationGroup } = await api();
  const all: Annotation[] = [
    ...shapes.slice(0, 2),
    { id: 'arrow', type: 'arrow', x: 120, y: 140, width: 40, height: 0, end: { x: 160, y: 140 }, rotation: 30, stroke: 4, color: '#000000' },
    { id: 'text', type: 'text', x: 180, y: 150, width: 0, height: 0, text: 'A', color: '#000000', stroke: 4 },
    { id: 'counter', type: 'counter', x: 100, y: 160, width: 20, height: 20, counter: 1, color: '#000000', stroke: 4 },
  ];
  const measure = (_: string, size: number) => size;
  const result = transformAnnotationGroup(all, all.map(a => a.id), { degrees: 0, scale: 2 }, 500, 500, measure);
  near(result[0].width, 80);near(result[0].height, 40);near(result[0].stroke, 8);
  near(result[1].points![1].x - result[1].points![0].x, 80);
  near(result[2].end!.x - result[2].x, 80);near(result[2].rotation!, 30);
  near(annotations.annotationFontSize(result[3].stroke), 40);near(result[4].width, 40);
});

test('invalid group scale/selection/bounds reject atomically and no-op retains references', async () => {
  const { transformAnnotationGroup } = await api();
  const unchanged = JSON.stringify(shapes);
  for (const value of [{ degrees: NaN, scale: 1 }, { degrees: 0, scale: 0 }, { degrees: 0, scale: 30 }, { degrees: 0, scale: 0.01 }]) {
    assert.throws(() => transformAnnotationGroup(shapes, ['rect', 'path'], value, 400, 400));
  }
  assert.throws(() => transformAnnotationGroup(shapes, ['rect', 'missing'], { degrees: 1, scale: 1 }, 400, 400));
  assert.throws(() => transformAnnotationGroup(shapes, ['rect', 'rect'], { degrees: 1, scale: 1 }, 400, 400));
  assert.equal(transformAnnotationGroup(shapes, ['rect', 'path'], { degrees: 360, scale: 1 }, 400, 400), shapes);
  assert.equal(JSON.stringify(shapes), unchanged);
});

test('path node edits preserve other visible nodes after rotation and update exact persisted bounds', async () => {
  const { annotationNodes, editAnnotationNode, insertAnnotationNode, removeAnnotationNode } = await api();
  const path = { ...shapes[1], rotation: 90 }, nodes = annotationNodes(path);
  const changed = editAnnotationNode(path, 0, { x: 180, y: 80 }, 400, 400);
  assert.equal(changed.rotation, undefined);near(changed.points![0].x, 180);near(changed.points![0].y, 80);
  near(changed.points![1].x, nodes[1].x);near(changed.points![1].y, nodes[1].y);
  assert.deepEqual({ x: changed.x, y: changed.y, width: changed.width, height: changed.height }, { x: 170, y: 80, width: 10, height: 50 });
  const inserted = insertAnnotationNode(changed, 0, 400, 400);assert.equal(inserted.points!.length, 3);
  assert.deepEqual(inserted.points![1], { x: 175, y: 105 });
  assert.deepEqual(removeAnnotationNode(inserted, 1, 400, 400), changed);
  const arrow: Annotation = { ...shapes[0], type: 'arrow', end: { x: 140, y: 120 }, rotation: 90 };
  const old = annotationNodes(arrow), edited = editAnnotationNode(arrow, 1, { x: 200, y: 200 }, 400, 400);
  near(edited.x, old[0].x);near(edited.y, old[0].y);assert.deepEqual(edited.end, { x: 200, y: 200 });
  assert.throws(() => editAnnotationNode(path, 0, { x: -1, y: 1 }, 400, 400));
  assert.throws(() => removeAnnotationNode({ ...shapes[1], width: 0, height: 0, points: [{ x: 160, y: 100 }] }, 0, 400, 400));
  assert.throws(() => insertAnnotationNode({ ...shapes[1], points: Array.from({ length: 4096 }, () => ({ x: 160, y: 100 })) }, 0, 400, 400));
});
