import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/shared/annotations.ts';
import { annotationNodes, editAnnotationNode, transformAnnotationGroup } from '../src/shared/annotation-group.ts';
import { transformImageLayer } from '../src/shared/image-layout.ts';
import { reorderImageStack } from '../src/shared/editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const arrow: Annotation = { id: 'arrow', type: 'arrow', x: 100, y: 100, width: 200, height: 0, end: { x: 300, y: 100 }, color: '#087f72', stroke: 4 };
const curve = (): Annotation => ({ ...arrow, arrowStyle: 'curve', control: { x: 200, y: 300 } });
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
const document = (a: Annotation): EditorDocument => ({ source, width: 600, height: 600, crop: { x: 0, y: 0, width: 600, height: 600 }, annotations: [a] });

test('four original styles retain default identity and editable geometry with bounded initial curvature', () => {
  assert.equal(typeof geometry.setArrowStyle, 'function', 'editable arrow style operation is required');
  assert.equal(geometry.setArrowStyle(arrow, 'solid', 600, 600), arrow);
  for (const style of ['open', 'double', 'curve'] as const) {
    const next = geometry.setArrowStyle(arrow, style, 600, 600);
    assert.equal(next.arrowStyle, style);
    assert.deepEqual(next.end, arrow.end);
    assert.equal(next.id, arrow.id);
    assert.equal(next.stroke, arrow.stroke);
    assert.equal(geometry.setArrowStyle(next, style, 600, 600), next);
    assert.deepEqual(geometry.setArrowStyle(next, 'solid', 600, 600), arrow);
  }
  assert.deepEqual(geometry.setArrowStyle(arrow, 'curve', 600, 600).control, { x: 200, y: 150 });
  assert.equal(geometry.setArrowStyle(curve(), 'curve', 600, 600).control?.y, 300);
  assert.deepEqual(geometry.setArrowStyle({ ...arrow, x: 0, y: 599, end: { x: 600, y: 599 } }, 'curve', 600, 600).control, { x: 300, y: 600 });
  assert.throws(() => Reflect.apply(geometry.setArrowStyle, undefined, [arrow, 'unknown', 600, 600]), /箭头/);
  assert.throws(() => geometry.setArrowStyle({ ...arrow, type: 'rectangle' }, 'curve', 600, 600), /箭头/);
});

test('curve extrema, tangent heads and bounded adaptive path hit the real curve rather than its chord', () => {
  const a = curve();
  const bounds = geometry.annotationBounds(a);
  near(bounds.x, 100); near(bounds.y, 100); near(bounds.height, 100);
  // The 4 px stroke gives 14 px wings, and the rear wing is the only point past x = 300.
  near(bounds.width, 200 + (14 - 7 * Math.sqrt(3)) / Math.sqrt(5));
  assert.deepEqual(geometry.resizeBounds(a), { x: 100, y: 100, width: 200, height: 200 });
  assert.equal(geometry.hitTestAnnotations([a], { x: 200, y: 200 }, 0)?.id, a.id);
  assert.equal(geometry.hitTestAnnotations([a], { x: 200, y: 100 }, 0), undefined);
  const head = geometry.arrowHead(a);
  near((head[1].x + head[2].x) / 2, 300 - 14 * Math.cos(Math.PI / 6) / Math.sqrt(5));
  const points = geometry.arrowPath(a);
  assert.deepEqual(points[0], { x: 100, y: 100 });
  assert.deepEqual(points.at(-1), { x: 300, y: 100 });
  assert.ok(points.length > 2 && points.length <= 1025);
  const open: Annotation = { ...arrow, x: 20, y: 10, end: { x: 40, y: 10 }, width: 20, stroke: 1, arrowStyle: 'open' };
  assert.equal(geometry.hitTestAnnotations([open], { x: 32, y: 12 }, 0), undefined);
  assert.equal(geometry.hitTestAnnotations([{ ...open, arrowStyle: 'solid' }], { x: 32, y: 12 }, 0)?.id, arrow.id);
  assert.equal(geometry.arrowHeads({ ...arrow, arrowStyle: 'double' }).length, 2);
  assert.equal(geometry.hitTestAnnotations([{ ...arrow, arrowStyle: 'double' }], { x: 110, y: 105 }, 0)?.id, arrow.id);
  assert.equal(geometry.hitTestAnnotations([arrow], { x: 110, y: 105 }, 0), undefined);
  assert.deepEqual(geometry.arrowHead({ ...a, control: a.end }), geometry.arrowHead(arrow));
  const bounded = geometry.arrowPath({ ...a, x: 0, y: 0, end: { x: 50000, y: 0 }, control: { x: 0, y: 50000 } });
  assert.ok(bounded.length <= 1025 && bounded.every(p => [p.x, p.y].every(Number.isFinite)));
  const zero = { ...a, end: { x: a.x, y: a.y }, control: { x: a.x, y: a.y } };
  assert.ok(geometry.arrowHead(zero).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('curve control survives translation, resizing, rotated node edits and group transformations', () => {
  const a = curve();
  assert.deepEqual(geometry.translateAnnotation(a, 10, 20, 600, 600).control, { x: 210, y: 320 });
  const resized = geometry.resizeAnnotation(a, { x: 50, y: 50, width: 400, height: 400 }, 600, 600);
  assert.deepEqual(resized.control, { x: 250, y: 450 });
  assert.deepEqual(resized.end, { x: 450, y: 50 });
  const rotated = { ...a, rotation: 90 }, before = annotationNodes(rotated);
  assert.equal(before.length, 3);
  const edited = editAnnotationNode(rotated, 2, { x: 250, y: 250 }, 600, 600);
  assert.equal(edited.rotation, undefined);
  assert.deepEqual(annotationNodes(edited).slice(0, 2), before.slice(0, 2));
  assert.deepEqual(edited.control, { x: 250, y: 250 });
  const group = transformAnnotationGroup([a], [a.id], { scale: 2, degrees: 0 }, 600, 600, undefined,
    { center: { x: 200, y: 200 }, target: { x: 300, y: 300 } });
  assert.deepEqual(group[0].control, { x: 300, y: 500 });
  assert.equal(a.control?.y, 300);
});

test('rotated curve movement preserves source-coordinate control bounds as well as the visible hull', () => {
  const a = { ...curve(), rotation: 90, control: { x: 0, y: 200 } };
  const moved = geometry.translateAnnotation(a, -50, 0, 600, 600);
  assert.equal(moved.control?.x, 0);
  assert.doesNotThrow(() => parseProject({ format: 'easyshot', version: 11, name: 'Bounded curve', document: document(moved) }));
});

test('image ownership movement and stack reorder carry the control point with the arrow', () => {
  const a = { ...curve(), imageId: 'image' };
  const doc = { ...document(a), imageLayers: [{ id: 'image', name: 'Image', source, x: 0, y: 0, width: 400, height: 400, scale: 1, rotation: 0 }] };
  assert.deepEqual(transformImageLayer(doc, 'image', { x: 10, y: 20 }).annotations[0].control, { x: 210, y: 320 });
  const stack = { ...document({ ...a, y: 350, end: { x: 300, y: 350 }, control: { x: 200, y: 500 } }),
    imageStack: [{ id: 'first', name: 'First', width: 600, height: 300 }, { id: 'image', name: 'Image', width: 600, height: 300 }] };
  assert.deepEqual(reorderImageStack(stack, 'image', -1).annotations[0].control, { x: 200, y: 200 });
});

test('v11 strictly roundtrips styles and curve controls while preserving legacy files', () => {
  const project = { format: 'easyshot', version: 11, name: 'Arrow fixture', document: document(curve()) };
  assert.equal(projectVersion(project.document), 11);
  assert.deepEqual(parseProject(project), project);
  for (const style of ['open', 'double'] as const) {
    const document = { ...project.document, annotations: [{ ...arrow, arrowStyle: style }] };
    assert.deepEqual(parseProject({ ...project, document }).document, document);
  }
  assert.deepEqual(parseProject({ ...project, version: 1, document: document(arrow) }).document, document(arrow));
  for (const version of [1, 8, 9, 10]) assert.throws(() => parseProject({ ...project, version }), /箭头.*11|11.*箭头/);
  for (const invalid of [
    { ...curve(), arrowStyle: 'missing' }, { ...curve(), control: undefined }, { ...curve(), control: { x: NaN, y: 50 } },
    { ...curve(), control: { x: 601, y: 50 } }, { ...curve(), arrowStyle: 'open' }, { ...curve(), type: 'rectangle' },
  ]) assert.throws(() => parseProject({ ...project, document: { ...project.document, annotations: [invalid] } }));
});
