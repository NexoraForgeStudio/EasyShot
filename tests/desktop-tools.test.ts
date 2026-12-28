import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionPixels, fitPinSize } from '../src/shared/desktop.ts';
import * as capture from '../src/shared/desktop.ts';

test('capture controls keep immediate free selection as the default and reject invalid IPC options', () => {
  assert.equal(typeof capture.parseCaptureOptions, 'function', 'shared capture options are missing');
  assert.deepEqual(capture.parseCaptureOptions(undefined), { delaySeconds: 0, aspect: 'free', snapWindows: false });
  for (const delaySeconds of [0, 3, 5, 10]) {
    assert.equal(capture.parseCaptureOptions({ delaySeconds, aspect: '16:9', snapWindows: true }).delaySeconds, delaySeconds);
  }
  for (const value of [null, [], { delaySeconds: 1 }, { delaySeconds: NaN }, { aspect: '3:0' }, { snapWindows: 1 }]) {
    assert.throws(() => capture.parseCaptureOptions(value), /截图|延迟|比例|吸附/);
  }
});

test('aspect selection fits exact integer pixel ratios inside actual nonuniform screenshot geometry', () => {
  assert.equal(typeof capture.captureRegionPixels, 'function', 'capture aspect constraints are missing');
  const rect = { x: 10, y: 20, width: 100, height: 80 };
  const viewport = { width: 400, height: 300 }, image = { width: 500, height: 450 };
  assert.deepEqual(capture.captureRegionPixels(rect, viewport, image, 'free'), { x: 12, y: 30, width: 126, height: 120 });
  assert.deepEqual(capture.captureRegionPixels(rect, viewport, image, '16:9'), { x: 12, y: 30, width: 112, height: 63 });
  assert.deepEqual(capture.captureRegionPixels(rect, viewport, image, '9:16'), { x: 12, y: 30, width: 63, height: 112 });
  assert.deepEqual(capture.captureRegionPixels(rect, viewport, image, '1:1'), { x: 12, y: 30, width: 120, height: 120 });
  assert.throws(() => capture.captureRegionPixels({ x: 0, y: 0, width: 2, height: 2 }, viewport, image, '16:9'), /区域|比例/);
});

test('repeat selection follows display identity at negative or moved origins and refuses resized or disconnected displays', () => {
  assert.equal(typeof capture.repeatSelection, 'function', 'repeat-region display validation is missing');
  const last = { displayId: 7, viewport: { width: 400, height: 300 }, rect: { x: 50, y: 40, width: 120, height: 80 }, aspect: 'free' as const };
  const displays = [{ id: 8, bounds: { x: 0, y: 0, width: 400, height: 300 } }, { id: 7, bounds: { x: -800, y: -300, width: 400, height: 300 } }];
  assert.deepEqual(capture.repeatSelection(last, displays), { ...last.rect });
  assert.deepEqual(capture.captureRegionPixels(capture.repeatSelection(last, displays), displays[1].bounds, { width: 800, height: 600 }, last.aspect), { x: 100, y: 80, width: 240, height: 160 });
  assert.throws(() => capture.repeatSelection(undefined, displays), /上次|选区/);
  assert.throws(() => capture.repeatSelection(last, displays.slice(0, 1)), /显示器|断开/);
  assert.throws(() => capture.repeatSelection(last, [{ id: 7, bounds: { x: 0, y: 0, width: 500, height: 300 } }]), /尺寸|重新框选/);
  assert.deepEqual(last.rect, { x: 50, y: 40, width: 120, height: 80 });
});

test('window targets clip global bounds into a single negative-origin display without guessing a DPI scale', () => {
  assert.equal(typeof capture.localWindowTargets, 'function', 'window-edge capture targets are missing');
  const bounds = { x: -400, y: -100, width: 400, height: 300 };
  assert.deepEqual(capture.localWindowTargets([
    { id: '1', name: 'A', bounds: { x: -450, y: -80, width: 200, height: 100 } },
    { id: '2', name: 'B', bounds: { x: 10, y: 20, width: 100, height: 100 } },
  ], bounds), [{ id: '1', name: 'A', rect: { x: 0, y: 20, width: 150, height: 100 } }]);
});

test('window-edge snapping has a strict eight-DIP threshold and requires the point near the edge span', () => {
  assert.equal(typeof capture.snapRegionPoint, 'function', 'window-edge snapping is missing');
  const targets = [{ id: '1', name: 'A', rect: { x: 50, y: 40, width: 120, height: 80 } }];
  assert.deepEqual(capture.snapRegionPoint({ x: 58, y: 48 }, targets), { x: 50, y: 40 });
  assert.deepEqual(capture.snapRegionPoint({ x: 58.01, y: 48.01 }, targets), { x: 58.01, y: 48.01 });
  assert.deepEqual(capture.snapRegionPoint({ x: 51, y: 200 }, targets), { x: 51, y: 200 });
  assert.deepEqual(capture.snapRegionPoint({ x: 169, y: 119 }, targets), { x: 170, y: 120 });
});

test('maps logical region coordinates to actual screenshot pixels, not an assumed scale factor', () => {
  assert.deepEqual(regionPixels({ x: 10, y: 20, width: 100, height: 80 }, { width: 1512, height: 982 }, { width: 3024, height: 1964 }), { x: 20, y: 40, width: 200, height: 160 });
  assert.deepEqual(regionPixels({ x: 0, y: 0, width: 1920, height: 1080 }, { width: 1920, height: 1080 }, { width: 1600, height: 900 }), { x: 0, y: 0, width: 1600, height: 900 });
  assert.deepEqual(regionPixels({ x: 1.5, y: 2.5, width: 10.5, height: 20.5 }, { width: 100, height: 100 }, { width: 125, height: 150 }), { x: 1, y: 3, width: 14, height: 32 });
  // 220 / 400 * 800 is 440.00000000000006 in binary floating point, so dividing last would ceil an
  // edge that lands exactly on a pixel boundary up by one and capture a column outside the selection.
  assert.deepEqual(regionPixels({ x: 100, y: 100, width: 120, height: 80 }, { width: 400, height: 300 }, { width: 800, height: 600 }), { x: 200, y: 200, width: 240, height: 160 });
});

test('rejects invalid or out-of-screen regions without silently cropping something else', () => {
  for (const value of [null, {}, { x: NaN, y: 0, width: 10, height: 10 }, { x: -1, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 10 }, { x: 90, y: 0, width: 20, height: 10 }]) {
    assert.throws(() => regionPixels(value, { width: 100, height: 100 }, { width: 200, height: 200 }), /区域/);
  }
});

test('fits pinned images inside the available work area without distorting image aspect', () => {
  assert.deepEqual(fitPinSize({ width: 1200, height: 600 }, { width: 1000, height: 800 }), { width: 700, height: 394 });
  const portrait = fitPinSize({ width: 200, height: 3000 }, { width: 1000, height: 800 });
  assert.ok(portrait.height <= 560);
  assert.ok(portrait.width >= 220);
});

test('the floating scrolling-capture panel takes the region aspect so the preview has no letterbox bands', () => {
  assert.deepEqual(capture.fitScrollMonitorSize({ width: 900, height: 500 }), { width: 300, height: 167 });
  assert.deepEqual(capture.fitScrollMonitorSize({ width: 390, height: 800 }), { width: 254, height: 520 });
  assert.deepEqual(capture.fitScrollMonitorSize({ width: 2400, height: 1200 }), { width: 300, height: 150 });
  // A region thinner than the panel's minimum height still gets a usable box; the leftover strip is
  // a few pixels, not the old dead half of the panel.
  assert.deepEqual(capture.fitScrollMonitorSize({ width: 3000, height: 300 }), { width: 300, height: 120 });
  for (const region of [undefined, { width: 0, height: 500 }, { width: 500, height: -1 }]) {
    assert.deepEqual(capture.fitScrollMonitorSize(region), { width: 300, height: 520 });
  }
});
