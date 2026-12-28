import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';
import { annotationBounds, editAnnotation, hitTestAnnotations, resizeAnnotation, resizeBounds, resizeFromHandle, rotateAnnotation, translateAnnotation } from '../src/shared/annotations.ts';
import { annotationNodes, editAnnotationNode, insertAnnotationNode, removeAnnotationNode, transformAnnotationGroup } from '../src/shared/annotation-group.ts';
import { commit, createTimeline, redo, reorderImageStack, undo } from '../src/shared/editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';

const line: Annotation = { id: 'line', type: 'line', x: 280, y: 180, width: 200, height: 100, end: { x: 80, y: 80 }, color: '#ff0000', stroke: 4 };
const rectangle: Annotation = { id: 'rect', type: 'rectangle', x: 40, y: 40, width: 100, height: 60, color: '#0000ff', stroke: 4 };
const filled: Annotation = { ...rectangle, filled: true };
const document: EditorDocument = { source: 'data:image/png;base64,iVBORw0KGgoAAA==', width: 400, height: 300,
  crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [] };
const project = (annotations: Annotation[], version = 9) => ({ format: 'easyshot', version, name: 'Shapes', document: { ...document, annotations } });

test('line bounds and picking follow only the signed endpoint segment, with no arrowhead or box interior', () => {
  assert.deepEqual(annotationBounds(line), { x: 80, y: 80, width: 200, height: 100 });
  assert.deepEqual(resizeBounds(line), annotationBounds(line));
  assert.equal(hitTestAnnotations([line], { x: 180, y: 130 }, 0), line);
  assert.equal(hitTestAnnotations([line], { x: 180, y: 80 }, 0), undefined);
  const horizontal: Annotation = { ...line, x: 40, y: 40, width: 100, height: 0, end: { x: 140, y: 40 } };
  assert.equal(hitTestAnnotations([horizontal], { x: 128, y: 45 }, 0), undefined);
  assert.equal(hitTestAnnotations([horizontal], { x: 141, y: 40 }, 0), horizontal);
  assert.equal(hitTestAnnotations([rotateAnnotation(horizontal, 90)], { x: 90, y: 80 }, 0)?.id, line.id);
  assert.throws(() => annotationBounds({ ...line, end: undefined }), /终点/);
});

test('filled rectangles and ellipses pick their painted interiors without changing outline or privacy picking', () => {
  assert.equal(hitTestAnnotations([rectangle], { x: 90, y: 70 }, 0), undefined);
  assert.equal(hitTestAnnotations([filled], { x: 90, y: 70 }, 0), filled);
  const ellipse: Annotation = { ...filled, type: 'ellipse' };
  assert.equal(hitTestAnnotations([ellipse], { x: 90, y: 70 }, 0), ellipse);
  assert.equal(hitTestAnnotations([ellipse], { x: 40, y: 40 }, 0), undefined);
  assert.equal(hitTestAnnotations([rotateAnnotation(ellipse, 90)], { x: 90, y: 110 }, 0)?.id, ellipse.id);
  const mask: Annotation = { ...rectangle, id: 'mask', type: 'redact' };
  assert.equal(hitTestAnnotations([mask, filled, line], { x: 90, y: 70 }, 0), mask);
});

test('fill changes are validated, immutable, staged-compatible and have no undo delta for the same effective style', () => {
  const changed = editAnnotation(rectangle, { filled: true });
  assert.deepEqual(changed, filled); assert.equal(rectangle.filled, undefined);
  assert.equal(editAnnotation(rectangle, { filled: false }), rectangle);
  assert.equal(editAnnotation(filled, { filled: true }), filled);
  assert.equal(editAnnotation(filled, { filled: false }).filled, false);
  for (const invalid of [0, 1, 'true', null]) assert.throws(() => Reflect.apply(editAnnotation, undefined, [rectangle, { filled: invalid }]), /填充/);
  for (const type of ['line', 'arrow', 'text', 'freehand', 'highlight', 'counter', 'redact', 'spotlight'] as const) {
    assert.throws(() => editAnnotation({ ...rectangle, type }, { filled: true }));
  }
  const initial = createTimeline({ ...document, annotations: [rectangle] });
  const committed = commit(initial, { ...document, annotations: [changed] });
  assert.equal(committed.past.length, 1);
  assert.deepEqual(undo(committed).present.annotations, [rectangle]);
  assert.deepEqual(redo(undo(committed)).present.annotations, [filled]);
});

test('reverse line resizing and edge-clamped translation preserve exact endpoints and line width', () => {
  const resized = resizeAnnotation(line, { x: 100, y: 100, width: 100, height: 50 }, 400, 300);
  assert.deepEqual(resized, { ...line, x: 200, y: 150, width: 100, height: 50, end: { x: 100, y: 100 } });
  const moved = translateAnnotation(line, 999, 999, 400, 300);
  assert.deepEqual(moved.end, { x: 200, y: 200 });
  assert.equal(moved.x, 400); assert.equal(moved.y, 300); assert.equal(moved.stroke, 4);
  assert.equal(translateAnnotation(line, 0, 0, 400, 300), line);
  assert.deepEqual(line.end, { x: 80, y: 80 });
});

test('horizontal and vertical lines keep zero axes through numeric and handle resizing', () => {
  const horizontal: Annotation = { ...line, x: 200, y: 100, width: 100, height: 0, end: { x: 100, y: 100 } };
  const resized = resizeFromHandle(horizontal, 'se', { x: 250, y: 190 }, 400, 300);
  assert.deepEqual(resized.end, { x: 100, y: 100 }); assert.equal(resized.x, 250); assert.equal(resized.height, 0);
  assert.throws(() => resizeAnnotation(horizontal, { x: 100, y: 100, width: 150, height: 1 }, 400, 300), /零尺寸/);
  const vertical: Annotation = { ...line, x: 100, y: 200, width: 0, height: 100, end: { x: 100, y: 100 } };
  const grown = resizeFromHandle(vertical, 'se', { x: 190, y: 250 }, 400, 300);
  assert.equal(grown.width, 0); assert.equal(grown.y, 250); assert.deepEqual(grown.end, { x: 100, y: 100 });
});

test('line endpoint edits bake rotation without converting to freehand, and group transforms retain fill and zero axes', () => {
  const rotated = rotateAnnotation(line, 90), before = annotationNodes(rotated);
  const edited = editAnnotationNode(rotated, 1, { x: 200, y: 60 }, 400, 300);
  assert.equal(edited.type, 'line'); assert.equal(edited.rotation, undefined); assert.equal(edited.points, undefined);
  assert.deepEqual(annotationNodes(edited), [before[0], { x: 200, y: 60 }]);
  assert.throws(() => insertAnnotationNode(line, 0, 400, 300));
  assert.throws(() => removeAnnotationNode(line, 0, 400, 300));
  const horizontal: Annotation = { ...line, x: 180, y: 120, width: 40, height: 0, end: { x: 220, y: 120 } };
  const transformed = transformAnnotationGroup([{ ...filled, x: 80, y: 80 }, horizontal], ['rect', 'line'], { scale: 1.5, degrees: 0 }, 600, 500);
  assert.equal(transformed[0].filled, true); assert.equal(transformed[1].height, 0);
  assert.equal(transformed[1].end!.x - transformed[1].x, 60);
  const parsed = parseProject({ ...project(transformed), document: { ...document, width: 600, height: 500, annotations: transformed } });
  assert.deepEqual(parsed.document.annotations, transformed);
});

test('project v9 roundtrips line and fill, refuses silent downgrade and validates type, endpoints and metadata', () => {
  const value = project([line, filled, { ...filled, id: 'ellipse', type: 'ellipse', filled: false }]);
  assert.equal(projectVersion(value.document), 9);
  assert.deepEqual(parseProject(value), value);
  assert.equal(projectVersion({ ...document, annotations: [rectangle] }), 1);
  assert.deepEqual(parseProject(project([rectangle], 1)).document.annotations, [rectangle]);
  for (let version = 1; version <= 8; version++) assert.throws(() => parseProject({ ...value, version }), /版本/);
  for (const invalid of [
    { ...line, end: undefined }, { ...line, end: { x: -1, y: 80 } }, { ...line, width: 199 },
    { ...filled, filled: 'yes' }, { ...filled, filled: null }, { ...line, filled: true },
    { ...filled, type: 'highlight' }, { ...filled, opacity: 0.5 },
  ]) assert.throws(() => parseProject({ ...project([]), document: { ...document, annotations: [invalid] } }), /项目|终点|边界|填充|透明/);
});

test('stack reordering carries reverse-line endpoints instead of checking a fictitious start-plus-size box', () => {
  const stacked: EditorDocument = { ...document, width: 400, height: 300, annotations: [
    { ...line, imageId: 'one', x: 280, y: 90, width: 200, height: 80, end: { x: 80, y: 10 } },
  ], imageStack: [{ id: 'one', name: 'One', width: 400, height: 150 }, { id: 'two', name: 'Two', width: 400, height: 150 }] };
  const reordered = reorderImageStack(stacked, 'one', 1);
  assert.equal(reordered.annotations[0].y, 240);
  assert.deepEqual(reordered.annotations[0].end, { x: 80, y: 160 });
  assert.deepEqual(parseProject({ ...project([]), document: reordered }).document, reordered);
});
