import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as layout from '../src/shared/image-layout.ts';
import { rotationCenter, rotatePoint } from '../src/shared/annotations.ts';
import { parseProject } from '../src/shared/project.ts';
import { commit, createTimeline, undo } from '../src/shared/editor.ts';
import type { EditorDocument, StackedImage } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgo=';
const document: EditorDocument = {
  source, width: 200, height: 180, crop: { x: 0, y: 0, width: 200, height: 180 },
  imageLayers: [
    { id: 'first', name: 'First', source, width: 200, height: 100, x: 0, y: 0, scale: 1, rotation: 0 },
    { id: 'second', name: 'Second', source, width: 100, height: 80, x: 0, y: 100, scale: 1, rotation: 0 },
  ],
  annotations: [
    { id: 'box', imageId: 'first', type: 'rectangle', x: 20, y: 30, width: 40, height: 20, color: '#ed5b45', stroke: 4 },
    { id: 'path', imageId: 'second', type: 'freehand', x: 10, y: 120, width: 40, height: 20, points: [{ x: 10, y: 120 }, { x: 50, y: 140 }], color: '#171717', stroke: 4 },
  ],
};
const extra: StackedImage & { source: string } = { id: 'third', name: 'Third', source, width: 60, height: 40 };

test('inserting an independent image at the drop point preserves prior geometry and can undo as one transaction', () => {
  assert.equal(typeof layout.insertImageLayer, 'function', 'drop placement is missing');
  const next = layout.insertImageLayer(document, extra, { x: 70, y: 50 });
  assert.deepEqual(next.imageLayers!.at(-1), { ...extra, x: 70, y: 50, scale: 1, rotation: 0 });
  assert.deepEqual([next.width, next.height], [200, 180]);
  assert.strictEqual(next.annotations[0], document.annotations[0]);
  assert.strictEqual(undo(commit(createTimeline(document), next)).present, document);
});

test('dropping beyond canvas edges expands without losing any image or owned annotation coordinates', () => {
  assert.equal(typeof layout.insertImageLayer, 'function', 'drop placement is missing');
  const right = layout.insertImageLayer(document, extra, { x: 190, y: 170 });
  assert.deepEqual([right.width, right.height], [250, 210]);
  const left = layout.insertImageLayer(document, extra, { x: -20, y: -30 });
  assert.deepEqual([left.width, left.height], [220, 210]);
  assert.deepEqual(left.imageLayers![2], { ...extra, x: 0, y: 0, scale: 1, rotation: 0 });
  assert.deepEqual(left.annotations[1].points, [{ x: 30, y: 150 }, { x: 70, y: 170 }]);
});

test('drop placement rejects cropped documents, duplicate IDs, malformed positions and size limits explicitly', () => {
  assert.equal(typeof layout.insertImageLayer, 'function', 'drop placement is missing');
  assert.throws(() => layout.insertImageLayer({ ...document, crop: { x: 0, y: 0, width: 100, height: 100 } }, extra, { x: 0, y: 0 }), /恢复原图/);
  assert.throws(() => layout.insertImageLayer(document, { ...extra, id: 'first' }, { x: 0, y: 0 }), /存在|重复/);
  assert.throws(() => layout.insertImageLayer(document, extra, { x: NaN, y: 0 }), /无效/);
  assert.throws(() => layout.insertImageLayer(document, extra, { x: 30000, y: 0 }), /30000/);
  assert.throws(() => layout.insertImageLayer(document, { ...extra, width: 0 }, { x: 0, y: 0 }), /尺寸|无效/);
  assert.throws(() => layout.insertImageLayer({ ...document, imageLayers: Array.from({ length: 20 }, (_, i) => ({ ...document.imageLayers![0], id: String(i) })) }, extra, { x: 0, y: 0 }), /20/);
  assert.equal(layout.insertImageLayer(document, extra, { x: 29940, y: 0 }).width, 30000);
  const full = layout.insertImageLayer(document, { ...extra, width: 20000, height: 4000 }, { x: 0, y: 0 });
  assert.equal(full.width * full.height, 80_000_000);
  assert.throws(() => layout.insertImageLayer(document, { ...extra, width: 20000, height: 4001 }, { x: 0, y: 0 }), /8000/);
});

test('free image movement expands the canvas in any direction and preserves every relative coordinate', () => {
  assert.equal(typeof layout.transformImageLayer, 'function', 'image transforms are missing');
  const moved = layout.transformImageLayer(document, 'first', { x: 250, y: -20 });
  assert.deepEqual([moved.width, moved.height], [450, 200]);
  assert.deepEqual(moved.imageLayers![0], { ...document.imageLayers![0], x: 250 });
  assert.deepEqual(moved.imageLayers![1], { ...document.imageLayers![1], y: 120 });
  assert.deepEqual(moved.annotations[0], { ...document.annotations[0], x: 270 });
  assert.deepEqual(moved.annotations[1].points, [{ x: 10, y: 140 }, { x: 50, y: 160 }]);
  assert.strictEqual(undo(commit(createTimeline(document), moved)).present, document);
});

test('uniform image scale transforms linked shapes and stroke while unrelated images remain fixed', () => {
  assert.equal(typeof layout.transformImageLayer, 'function', 'image transforms are missing');
  const next = layout.transformImageLayer(document, 'first', { scale: 2 });
  assert.deepEqual(next.annotations[0], { ...document.annotations[0], x: 40, y: 60, width: 80, height: 40, stroke: 8 });
  assert.strictEqual(next.annotations[1], document.annotations[1]);
  assert.deepEqual([next.width, next.height], [400, 200]);
});

test('rotation maps annotation centers rigidly around the image center and retains independent object rotation', () => {
  assert.equal(typeof layout.transformImageLayer, 'function', 'image transforms are missing');
  const next = layout.transformImageLayer(document, 'first', { rotation: 90 });
  const center = rotationCenter(document.annotations[0]), target = rotatePoint(center, { x: 100, y: 50 }, 90);
  const actual = rotationCenter(next.annotations[0]);
  assert.ok(Math.abs(actual.x - target.x) < 1e-6);
  assert.ok(Math.abs(actual.y - target.y - 50) < 1e-6);
  assert.equal(next.annotations[0].rotation, 90);
  assert.deepEqual([next.imageLayers![0].x, next.imageLayers![0].y], [0, 50]);
});

test('image hit testing respects rotation and topmost image ordering without changing annotation privacy ordering', () => {
  assert.equal(typeof layout.hitTestImageLayers, 'function', 'image hit testing is missing');
  const next = layout.transformImageLayer(document, 'second', { x: 40, y: 20, rotation: 90 });
  assert.equal(layout.hitTestImageLayers(next.imageLayers!, { x: 90, y: 60 })?.id, 'second');
  assert.equal(layout.hitTestImageLayers(next.imageLayers!, { x: 42, y: 22 })?.id, 'first');
  const reordered = layout.reorderImageLayer(next, 'second', 'back');
  assert.equal(layout.hitTestImageLayers(reordered.imageLayers!, { x: 90, y: 60 })?.id, 'first');
  assert.strictEqual(reordered.annotations, next.annotations);
});

test('no-op transforms retain references; invalid scales, unknown images and cropped transforms reject atomically', () => {
  assert.equal(typeof layout.transformImageLayer, 'function', 'image transforms are missing');
  assert.strictEqual(layout.transformImageLayer(document, 'first', { x: 0, rotation: 360 }), document);
  for (const scale of [0, -1, NaN, 1000, 0.01]) assert.throws(() => layout.transformImageLayer(document, 'first', { scale }), /缩放|尺寸|线宽|像素/);
  assert.throws(() => layout.transformImageLayer(document, 'missing', { x: 1 }), /未找到/);
  assert.throws(() => layout.transformImageLayer({ ...document, crop: { x: 0, y: 0, width: 100, height: 100 } }, 'first', { x: 1 }), /恢复原图/);
});

test('version 7 retains independent image assets and transforms and rejects old versions, remote sources and dangling membership', () => {
  const project = { format: 'easyshot', version: 7, name: 'Layout', document };
  assert.deepEqual(parseProject(project).document, document);
  assert.throws(() => parseProject({ ...project, version: 6 }), /版本/);
  assert.throws(() => parseProject({ ...project, document: { ...document, imageLayers: [{ ...document.imageLayers![0], source: 'https://example.com/image.png' }] } }), /PNG|图片/);
  assert.throws(() => parseProject({ ...project, document: { ...document, annotations: [{ ...document.annotations[0], imageId: 'missing' }] } }), /所属/);
});

test('snap independent axes to adjacent edges and matching centres within tolerance', () => {
  const layers = document.imageLayers!;
  const near = layout.snapImagePosition(layers, { ...layers[1], x: 47, y: 104 }, 6);
  assert.deepEqual(near.pose, { x: 50, y: 100 });
  assert.deepEqual(near.guides, { x: 100, y: 100 });
  const far = layout.snapImagePosition(layers, { ...layers[1], x: 47, y: 104 }, 2);
  assert.deepEqual(far.pose, { x: 47, y: 104 });
});

test('shrinking trims the outer canvas, preserves annotations and keeps preview geometry stable', () => {
  const preview = layout.transformImageLayer(document, 'second', { scale: 0.5 }, undefined, true);
  assert.equal(preview.height, 180);
  const smaller = layout.transformImageLayer(document, 'second', { scale: 0.5 });
  assert.deepEqual(smaller.crop, { x: 0, y: 0, width: 200, height: 140 });
  const inset = layout.transformImageLayer(smaller, 'first', { x: 10, y: 10, scale: 0.5 });
  assert.deepEqual(inset.crop, { x: 0, y: 0, width: 110, height: 130 });
  assert.equal(inset.imageLayers![1].y, 90);
  assert.equal(inset.annotations[1].points![0].y, 100);
});
