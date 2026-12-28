import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function feature() {
  assert.ok(existsSync(new URL('../src/shared/region-precision.ts', import.meta.url)), 'Region precision sampling is implemented');
  return import('../src/shared/region-precision.ts');
}

test('pointer mapping uses overlay bounds and logical dimensions, with clamped captured drags', async () => {
  const { regionPointerPoint } = await feature();
  assert.deepEqual(regionPointerPoint({ x: 210, y: 120 }, { x: 10, y: 20, width: 800, height: 600 }, { width: 400, height: 300 }), { x: 100, y: 50 });
  assert.deepEqual(regionPointerPoint({ x: -2000, y: -300 }, { x: -1920, y: -200, width: 1920, height: 1080 }, { width: 1920, height: 1080 }), { x: 0, y: 0 });
  assert.deepEqual(regionPointerPoint({ x: 900, y: 900 }, { x: 0, y: 0, width: 800, height: 600 }, { width: 400, height: 300 }), { x: 400, y: 300 });
});

test('magnifier maps each actual image ratio independently, never assuming devicePixelRatio or display scale', async () => {
  const { regionMagnifierSample } = await feature();
  for (const [width, height, pixel] of [[400, 300, { x: 50, y: 40 }], [800, 600, { x: 100, y: 80 }], [500, 450, { x: 62, y: 60 }]] as const) {
    const sample = regionMagnifierSample({ x: 50, y: 40 }, { width: 400, height: 300 }, { width, height });
    assert.deepEqual(sample.pixel, pixel);
    assert.deepEqual(sample.source, { x: pixel.x - 4, y: pixel.y - 4, width: 9, height: 9 });
    assert.deepEqual(sample.destination, { x: 0, y: 0, width: 108, height: 108 });
  }
});

test('image edges pad instead of shifting the center pixel, including one-pixel snapshots', async () => {
  const { regionMagnifierSample } = await feature();
  assert.deepEqual(regionMagnifierSample({ x: 0, y: 0 }, { width: 400, height: 300 }, { width: 800, height: 600 }), {
    pixel: { x: 0, y: 0 }, source: { x: 0, y: 0, width: 5, height: 5 }, destination: { x: 48, y: 48, width: 60, height: 60 },
  });
  assert.deepEqual(regionMagnifierSample({ x: 400, y: 300 }, { width: 400, height: 300 }, { width: 800, height: 600 }), {
    pixel: { x: 799, y: 599 }, source: { x: 795, y: 595, width: 5, height: 5 }, destination: { x: 0, y: 0, width: 60, height: 60 },
  });
  assert.deepEqual(regionMagnifierSample({ x: 0.5, y: 0.5 }, { width: 1, height: 1 }, { width: 1, height: 1 }), {
    pixel: { x: 0, y: 0 }, source: { x: 0, y: 0, width: 1, height: 1 }, destination: { x: 48, y: 48, width: 12, height: 12 },
  });
});

test('lens placement flips near the edges and remains inside normal and small viewports', async () => {
  const { regionMagnifierPosition, magnifierPanel } = await feature();
  assert.deepEqual(regionMagnifierPosition({ x: 10, y: 10 }, { width: 800, height: 600 }), { x: 30, y: 30 });
  const placed = regionMagnifierPosition({ x: 795, y: 595 }, { width: 800, height: 600 });
  assert.equal(placed.x, 795 - magnifierPanel.width - 20);
  assert.equal(placed.y, 595 - magnifierPanel.height - 20);
  assert.deepEqual(regionMagnifierPosition({ x: 20, y: 20 }, { width: 100, height: 100 }), { x: 0, y: 0 });
});

test('non-finite coordinates and invalid snapshot/viewport dimensions fail explicitly', async () => {
  const { regionPointerPoint, regionMagnifierSample } = await feature();
  for (const point of [{ x: NaN, y: 0 }, { x: 0, y: Infinity }]) {
    assert.throws(() => regionMagnifierSample(point, { width: 400, height: 300 }, { width: 800, height: 600 }), /坐标|放大镜/);
  }
  for (const size of [{ width: 0, height: 300 }, { width: NaN, height: 300 }]) {
    assert.throws(() => regionPointerPoint({ x: 1, y: 1 }, { x: 0, y: 0, width: 400, height: 300 }, size), /尺寸|放大镜/);
  }
  assert.throws(() => regionMagnifierSample({ x: 1, y: 1 }, { width: 400, height: 300 }, { width: 800.5, height: 600 }), /尺寸|放大镜/);
});
