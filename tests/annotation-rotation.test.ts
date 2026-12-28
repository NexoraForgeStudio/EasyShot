import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/shared/annotations.ts';
import { parseProject } from '../src/shared/project.ts';
import type { Annotation, Point } from '../src/shared/model.ts';

const rect: Annotation = { id: 'r', type: 'rectangle', x: 100, y: 80, width: 100, height: 40, color: '#ed5b45', stroke: 4 };
const measure = (line: string, size: number) => line.length * size / 2;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const samePoint = (a: Point, b: Point) => { near(a.x, b.x); near(a.y, b.y); };
function ready() {
  assert.equal(typeof geometry.rotateAnnotation, 'function', 'editable rotation must exist');
  assert.equal(typeof geometry.rotatePoint, 'function');
  assert.equal(typeof geometry.rotationCenter, 'function');
  assert.equal(typeof geometry.rotatedBounds, 'function');
}

test('rotation normalizes finite degrees, preserves geometry and makes full turns true no-ops', () => {
  ready();
  assert.equal(geometry.rotateAnnotation(rect, 720), rect);
  assert.equal(geometry.rotateAnnotation(rect, -90).rotation, 270);
  const turned = geometry.rotateAnnotation(rect, 37.5);
  assert.equal(geometry.rotateAnnotation(rect, 23.1).rotation, 23.1);
  assert.deepEqual(turned, { ...rect, rotation: 37.5 });
  assert.equal(geometry.rotateAnnotation(turned, 397.5), turned);
  assert.deepEqual(geometry.rotateAnnotation(turned, 0), rect);
  for (const invalid of [NaN, Infinity, -Infinity]) assert.throws(() => geometry.rotateAnnotation(rect, invalid), /角度/);
});

test('cardinal and arbitrary rotation bounds and inverse hit testing agree for every shape', () => {
  ready();
  const layers: Annotation[] = [
    rect, { ...rect, type: 'ellipse' },
    { ...rect, type: 'arrow', end: { x: 200, y: 120 } },
    { ...rect, type: 'freehand', points: [{ x: 100, y: 80 }, { x: 200, y: 80 }, { x: 200, y: 120 }] },
    { ...rect, type: 'text', width: 0, height: 0, text: 'AB' },
    { ...rect, type: 'redact' },
  ];
  for (const layer of layers) for (const angle of [0, 90, 180, 270, 37]) {
    const a = geometry.rotateAnnotation(layer, angle), center = geometry.rotationCenter(a, measure);
    const sample = layer.type === 'ellipse' ? { x: 200, y: 100 } : { x: 101, y: 80 };
    const world = geometry.rotatePoint(sample, center, angle);
    samePoint(geometry.rotatePoint(world, center, -angle), sample);
    assert.equal(geometry.hitTestAnnotations([a], world, 2, measure)?.id, 'r');
  }
  assert.deepEqual(geometry.rotatedBounds(geometry.rotateAnnotation(rect, 90)), { x: 130, y: 50, width: 40, height: 100 });
  assert.equal(geometry.hitTestAnnotations([geometry.rotateAnnotation(rect, 90)], { x: 101, y: 80 }, 1), undefined);
  const mask = geometry.rotateAnnotation({ ...rect, id: 'mask', type: 'redact' }, 90);
  assert.equal(geometry.hitTestAnnotations([mask, { ...rect, id: 'ordinary' }], { x: 150, y: 80 }, 1)?.id, 'mask');
});

test('rotated corner resizing holds each opposite world anchor and keeps line width and angle', () => {
  ready();
  const a = geometry.rotateAnnotation(rect, 37);
  for (const handle of ['nw', 'ne', 'sw', 'se'] as const) {
    const center = geometry.rotationCenter(a), east = handle.endsWith('e'), south = handle.startsWith('s');
    const anchor = { x: a.x + (east ? 0 : a.width), y: a.y + (south ? 0 : a.height) };
    const corner = { x: a.x + (east ? a.width + 20 : -20), y: a.y + (south ? a.height + 10 : -10) };
    const next = geometry.resizeFromHandle(a, handle, geometry.rotatePoint(corner, center, 37), 500, 400);
    near(next.width, 120); near(next.height, 50);
    samePoint(geometry.rotatePoint({ x: next.x + (east ? 0 : next.width), y: next.y + (south ? 0 : next.height) }, geometry.rotationCenter(next), 37),
      geometry.rotatePoint(anchor, center, 37));
    assert.equal(next.rotation, 37); assert.equal(next.stroke, 4);
    assert.equal(geometry.resizeFromHandle(a, handle, geometry.rotatePoint({ x: a.x + (east ? a.width : 0), y: a.y + (south ? a.height : 0) }, center, 37), 500, 400), a);
  }
});

test('rotated path and text resizing retain editable points, proportional font and fixed world anchors', () => {
  ready();
  const layers: Annotation[] = [
    { ...rect, type: 'arrow', x: 200, y: 120, end: { x: 100, y: 80 } },
    { ...rect, type: 'freehand', points: [{ x: 100, y: 80 }, { x: 200, y: 120 }] },
    { ...rect, type: 'text', width: 0, height: 0, text: 'AB' },
  ];
  for (const layer of layers) {
    const a = geometry.rotateAnnotation(layer, 90), bounds = geometry.resizeBounds(a, measure), center = geometry.rotationCenter(a, measure);
    const next = geometry.resizeFromHandle(a, 'se', geometry.rotatePoint({ x: bounds.x + bounds.width * 2, y: bounds.y + bounds.height * 2 }, center, 90), 600, 500, true, measure);
    const actual = geometry.resizeBounds(next, measure);
    near(actual.width, bounds.width * 2); near(actual.height, bounds.height * 2);
    samePoint(geometry.rotatePoint(actual, geometry.rotationCenter(next, measure), 90), geometry.rotatePoint(bounds, center, 90));
    assert.equal(next.rotation, 90);
    if (a.type === 'text') near(geometry.annotationFontSize(next.stroke), 40);
    else assert.equal(next.stroke, a.stroke);
  }
});

test('rotated movement clamps the visible group rigidly and zero movement never shifts clipped marks', () => {
  ready();
  const a = geometry.rotateAnnotation({ ...rect, x: 40, y: 40 }, 90);
  const b = { ...rect, id: 'b', x: 250 };
  const moved = geometry.translateAnnotations([a, b], ['r', 'b'], -500, -500, 400, 300, measure);
  near(moved[0].x - a.x, -40); near(moved[1].x - b.x, -40);
  near(geometry.rotatedBounds(moved[0]).y, 0);
  near(moved[0].y - a.y, -10);
  const clipped = geometry.rotateAnnotation({ ...rect, x: 0, y: 0 }, 45);
  assert.equal(geometry.translateAnnotation(clipped, 0, 0, 400, 300), clipped);
  assert.equal(geometry.translateAnnotation(clipped, 0, -10, 400, 300), clipped);
});

test('project version 3 roundtrips rotation, preserves old versions and rejects silent rotation loss', () => {
  const project = { format: 'easyshot', version: 3, name: 'Rotated',
    document: { source: 'data:image/png;base64,iVBORw0KGgoAAA==', width: 400, height: 300,
      crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [{ ...rect, rotation: 37.5 }] } };
  assert.deepEqual(parseProject(project), project);
  for (const version of [1, 2]) {
    assert.throws(() => parseProject({ ...project, version }), /版本/);
    const legacy = { ...project, version, document: { ...project.document, annotations: [rect] } };
    assert.deepEqual(parseProject(legacy), legacy);
  }
  for (const rotation of [NaN, Infinity, '90', null, -1, 360]) {
    assert.throws(() => parseProject({ ...project, document: { ...project.document, annotations: [{ ...rect, rotation }] } }), /角度|数值|坐标/);
  }
});

test('rotated boundary resizing either reports its constraint or yields a persistable project', () => {
  ready();
  for (const rotation of [1, 37, 90, 179, 270, 359]) for (const x of [0, 100, 300]) for (const y of [0, 80, 260]) for (const type of ['rectangle', 'arrow', 'freehand', 'text'] as const) {
    const a: Annotation = { ...rect, x, y, rotation, type,
      ...(type === 'arrow' ? { x: x + 100, y: y + 40, end: { x, y } } : {}),
      ...(type === 'freehand' ? { points: [{ x, y }, { x: x + 100, y: y + 40 }] } : {}),
      ...(type === 'text' ? { width: 0, height: 0, text: 'AB' } : {}) };
    for (const handle of ['nw', 'ne', 'sw', 'se'] as const) for (const offset of [-40, 0, 50]) {
      const b = geometry.resizeBounds(a, measure), center = geometry.rotationCenter(a, measure);
      const corner = { x: b.x + (handle.endsWith('e') ? b.width + offset : -offset), y: b.y + (handle.startsWith('s') ? b.height + offset : -offset) };
      let next: Annotation;
      try { next = geometry.resizeFromHandle(a, handle, geometry.rotatePoint(corner, center, rotation), 400, 300, false, measure); }
      catch (error) { assert.match(String(error), /范围|尺寸|空间|文字/); continue; }
      assert.doesNotThrow(() => parseProject({ format: 'easyshot', version: 3, name: 'Boundary',
        document: { source: 'data:image/png;base64,iVBORw0KGgoAAA==', width: 400, height: 300,
          crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [next] } }),
      `rotation=${rotation}, x=${x}, y=${y}, handle=${handle}, offset=${offset}, next=${JSON.stringify(next)}`);
    }
  }
});
