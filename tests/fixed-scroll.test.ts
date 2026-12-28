import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as scroll from '../src/shared/scroll.ts';
import type { PixelFrame, ScrollAxis } from '../src/shared/scroll.ts';

function frame(start: number, axis: ScrollAxis, chrome = true): PixelFrame {
  const width = 320, height = 240, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const fixed = chrome && (x < 48 || x >= 300 || y < 24 || y >= 224);
    const seed = Math.imul(y + (!fixed && axis === 'vertical' ? start : 0) + 13, 2654435761)
      ^ Math.imul(x + (!fixed && axis === 'horizontal' ? start : 0) + 11, 1597334677);
    data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}
function detect(a: PixelFrame, b: PixelFrame, axis: ScrollAxis) {
  assert.equal(typeof scroll.detectFixedScrollEdges, 'function', 'fixed-edge candidate detection is not implemented');
  return scroll.detectFixedScrollEdges(a, b, axis);
}

for (const axis of ['vertical', 'horizontal'] as const) {
  test(`${axis} detects stationary outer bars only after reliable signed content movement`, () => {
    for (const offset of [-43, 43]) {
      const a = frame(0, axis), b = frame(offset, axis), before = structuredClone(a);
      assert.deepEqual(detect(a, b, axis), { region: { x: 48, y: 24, width: 252, height: 200 }, offset });
      assert.deepEqual(a, before);
    }
  });
  test(`${axis} moving full-frame content does not invent fixed edges`, () => {
    assert.deepEqual(detect(frame(0, axis, false), frame(43, axis, false), axis), { region: { x: 0, y: 0, width: 320, height: 240 }, offset: 43 });
  });
}
test('unchanged, unrelated and resized frames do not produce an actionable crop', () => {
  assert.throws(() => detect(frame(0, 'vertical'), frame(0, 'vertical'), 'vertical'), /滚动/);
  assert.throws(() => detect(frame(0, 'vertical'), frame(700, 'vertical'), 'vertical'), /重叠|匹配|重复/);
  assert.throws(() => detect(frame(0, 'vertical'), { ...frame(43, 'vertical'), width: 319 }, 'vertical'), /尺寸/);
});
test('interior stationary widgets never become holes or disconnected crop regions', () => {
  const a = frame(0, 'vertical'), b = frame(43, 'vertical');
  for (const image of [a, b]) for (let y = 90; y < 120; y++) for (let x = 140; x < 170; x++) image.data.set([20, 30, 40, 255], (y * image.width + x) * 4);
  assert.deepEqual(detect(a, b, 'vertical').region, { x: 48, y: 24, width: 252, height: 200 });
});
test('fixed-edge analysis refuses excessive allocations before pixel traversal', () => {
  assert.throws(() => detect({ width: 4001, height: 4000, data: new Uint8ClampedArray() }, { width: 4001, height: 4000, data: new Uint8ClampedArray() }, 'vertical'), /1600 万/);
});
