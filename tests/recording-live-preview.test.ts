import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-live-preview.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording canvas preview geometry is missing');
  return import(path.href);
}

const layer = {
  id: 'shape', start: 1000, end: 3000,
  animation: { enter: 'left', exit: 'right', duration: 500, fadeIn: true, fadeOut: true, enterEffect: 'zoom-in', exitEffect: 'circle' },
};

test('canvas visibility and animation state follow the same inclusive output clock as ffmpeg overlays', async () => {
  const { recordingLayerVisualState } = await api();
  assert.equal(recordingLayerVisualState(layer, 999, { width: 200, height: 100 }).active, false);
  assert.deepEqual(recordingLayerVisualState(layer, 1000, { width: 200, height: 100 }), {
    active: true, opacity: 0, offsetX: -200, offsetY: 0, effect: 'zoom-in', effectProgress: 0,
  });
  const midpoint = recordingLayerVisualState(layer, 1250, { width: 200, height: 100 });
  assert.equal(midpoint.opacity, 0.5);
  assert.equal(midpoint.offsetX, -100);
  assert.equal(midpoint.effectProgress, 0.5);
  assert.deepEqual(recordingLayerVisualState(layer, 1750, { width: 200, height: 100 }), {
    active: true, opacity: 1, offsetX: 0, offsetY: 0, effectProgress: 1,
  });
  const exiting = recordingLayerVisualState(layer, 2750, { width: 200, height: 100 });
  assert.equal(exiting.offsetX, 100);
  assert.equal(exiting.opacity, 0.5);
  assert.equal(exiting.effect, 'circle');
  assert.equal(exiting.effectProgress, 0.5);
  assert.equal(recordingLayerVisualState(layer, 3000, { width: 200, height: 100 }).active, true);
});

test('element move and resize helpers are immutable, normalized and bounded', async () => {
  const { moveRecordingCanvasLayer, resizeRecordingElementFromCorner } = await api();
  const element = { id: 'shape', x: 0.5, y: 0.5, width: 0.2, height: 0.2, rotation: 0 };
  assert.deepEqual(moveRecordingCanvasLayer(element, 0.3, 0.2), { id: 'shape', x: 0.8, y: 0.7, width: 0.2, height: 0.2, rotation: 0 });
  assert.deepEqual(moveRecordingCanvasLayer(element, 2, -2), { id: 'shape', x: 0.9, y: 0.1, width: 0.2, height: 0.2, rotation: 0 });
  assert.deepEqual(resizeRecordingElementFromCorner(element, 'se', { x: 0.8, y: 0.9 }), {
    id: 'shape', x: 0.6, y: 0.65, width: 0.4, height: 0.5, rotation: 0,
  });
  assert.deepEqual(resizeRecordingElementFromCorner(element, 'nw', { x: -2, y: -2 }), {
    id: 'shape', x: 0.3, y: 0.3, width: 0.6, height: 0.6, rotation: 0,
  });
  assert.deepEqual(resizeRecordingElementFromCorner(element, 'se', { x: 0, y: 0 }), {
    id: 'shape', x: 0.41, y: 0.41, width: 0.02, height: 0.02, rotation: 0,
  });
  assert.deepEqual(element, { id: 'shape', x: 0.5, y: 0.5, width: 0.2, height: 0.2, rotation: 0 });
});

test('corner resize also applies to layers without a rotation field', async () => {
  const { resizeRecordingElementFromCorner } = await api();
  const overlay = { id: 'video', x: 0.5, y: 0.5, width: 0.4, height: 0.4 };
  assert.deepEqual(resizeRecordingElementFromCorner(overlay, 'se', { x: 0.9, y: 0.9 }), { id: 'video', x: 0.6, y: 0.6, width: 0.6, height: 0.6 });
});

test('video overlay canvas boxes use the same contain-fit as the painted and exported frame', async () => {
  const { recordingVideoOverlayBox } = await api();
  const canvas = { width: 1920, height: 1080 };
  assert.deepEqual(recordingVideoOverlayBox({ x: 0.5, y: 0.5, width: 0.4, height: 0.4 }, { videoWidth: 1080, videoHeight: 1920 }, canvas), {
    x: 838.5, y: 324, width: 243, height: 432,
  });
  assert.deepEqual(recordingVideoOverlayBox({ x: 0.5, y: 0.5, width: 0.5, height: 0.25 }, { videoWidth: 1280, videoHeight: 720 }, canvas), {
    x: 720, y: 405, width: 480, height: 270,
  });
});

test('rotation follows the pointer delta around the element center and wraps into the stored range', async () => {
  const { rotateRecordingElementFromPointers } = await api();
  const element = { id: 'shape', x: 0.5, y: 0.5, rotation: 10 };
  assert.equal(rotateRecordingElementFromPointers(element, { x: 0.5, y: 0.1 }, { x: 0.9, y: 0.5 }), 100);
  assert.equal(rotateRecordingElementFromPointers(element, { x: 0.5, y: 0.1 }, { x: 0.1, y: 0.5 }), -80);
  assert.equal(rotateRecordingElementFromPointers({ ...element, rotation: 170 }, { x: 0.5, y: 0.1 }, { x: 0.9, y: 0.5 }), -100);
});
