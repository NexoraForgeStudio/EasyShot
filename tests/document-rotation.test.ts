import test from 'node:test';
import assert from 'node:assert/strict';
import { rotateDocumentGeometry } from '../src/shared/document-rotation.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const document: EditorDocument = {
  source: 'data:image/png;base64,AA==',
  width: 400,
  height: 300,
  crop: { x: 20, y: 10, width: 200, height: 100 },
  annotations: [
    { id: 'rect', type: 'rectangle', x: 10, y: 20, width: 30, height: 40, color: '#ed5b45', stroke: 4 },
    { id: 'line', type: 'line', x: 10, y: 20, width: 30, height: 0, end: { x: 40, y: 20 }, color: '#171717', stroke: 4 },
  ],
};

test('rotates image geometry clockwise without changing annotation ownership', () => {
  const next = rotateDocumentGeometry(document, {
    source: 'data:image/png;base64,AA==',
    width: 300,
    height: 400,
  }, true);
  assert.deepEqual({ x: next.width, y: next.height }, { x: 300, y: 400 });
  assert.deepEqual(next.crop, { x: 190, y: 20, width: 100, height: 200 });
  assert.deepEqual(
    { x: next.annotations[0].x, y: next.annotations[0].y, width: next.annotations[0].width, height: next.annotations[0].height, rotation: next.annotations[0].rotation },
    { x: 240, y: 10, width: 40, height: 30, rotation: 90 },
  );
  assert.deepEqual({ x: next.annotations[1].x, y: next.annotations[1].y }, { x: 265, y: 25 });
  assert.deepEqual(next.annotations[1].end, { x: 295, y: 25 });
});

test('rejects unsafe raster dimensions and stack rotation', () => {
  assert.throws(() => rotateDocumentGeometry(document, {
    source: 'data:image/png;base64,AA==',
    width: 400,
    height: 300,
  }, true), /尺寸无效/);
  assert.throws(() => rotateDocumentGeometry({
    ...document,
    imageStack: [{ id: 'one', name: 'one', width: 400, height: 300 }],
  }, {
    source: 'data:image/png;base64,AA==',
    width: 300,
    height: 400,
  }, true), /暂不支持整图旋转/);
});
