import { test } from 'node:test';
import assert from 'node:assert/strict';

async function feature() {
  return import('../src/shared/desktop.ts');
}

test('a display is captured at its own physical pixel size, never at a shared desktop box', async () => {
  const { nativeDisplaySize } = await feature();
  assert.deepEqual(nativeDisplaySize({ size: { width: 1600, height: 1000 }, scaleFactor: 2 }), { width: 3200, height: 2000 });
  assert.deepEqual(nativeDisplaySize({ size: { width: 1920, height: 1080 }, scaleFactor: 1 }), { width: 1920, height: 1080 });
  // 1366 * 1.25 = 1707.5: the frame has to cover the partial physical column, so it rounds up.
  assert.deepEqual(nativeDisplaySize({ size: { width: 1366, height: 768 }, scaleFactor: 1.25 }), { width: 1708, height: 960 });
});

test('mixed-resolution desktops get one request per distinct pixel size', async () => {
  const { screenCaptureSizes } = await feature();
  const groups = screenCaptureSizes([
    { id: 1, size: { width: 1600, height: 1000 }, scaleFactor: 2 },
    { id: 2, size: { width: 1920, height: 1080 }, scaleFactor: 1 },
  ]);
  // The old shared box was 3200x2000 for both, which upscaled display 2 by 1.67x and made it soft.
  assert.deepEqual(groups, [
    { size: { width: 3200, height: 2000 }, ids: [1] },
    { size: { width: 1920, height: 1080 }, ids: [2] },
  ]);
});

test('displays that share a pixel size share one request, even across different scale factors', async () => {
  const { screenCaptureSizes } = await feature();
  assert.deepEqual(screenCaptureSizes([
    { id: 7, size: { width: 1280, height: 720 }, scaleFactor: 1.5 },
    { id: 9, size: { width: 1280, height: 720 }, scaleFactor: 1.5 },
    { id: 8, size: { width: 1920, height: 1080 }, scaleFactor: 1 },
  ]), [{ size: { width: 1920, height: 1080 }, ids: [7, 9, 8] }]);
});

test('an empty desktop produces no requests, and bad display metrics are rejected', async () => {
  const { screenCaptureSizes, nativeDisplaySize } = await feature();
  assert.deepEqual(screenCaptureSizes([]), []);
  assert.throws(() => nativeDisplaySize({ size: { width: 0, height: 1080 }, scaleFactor: 1 }));
  assert.throws(() => nativeDisplaySize({ size: { width: 1920, height: 1080 }, scaleFactor: 0 }));
  assert.throws(() => nativeDisplaySize({ size: { width: 1920, height: 1080 }, scaleFactor: Number.NaN }));
});
