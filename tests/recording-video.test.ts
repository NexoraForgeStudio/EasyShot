import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-video.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording region/output validation is missing');
  return import(path.href);
}
const region = {
  sourceId: 'screen:123:0', displayId: 123, scaleFactor: 2,
  bounds: { x: -1280, y: 100, width: 1280, height: 720 },
  rect: { x: 320, y: 180, width: 640, height: 360 },
};

test('video defaults preserve native output and 30 fps; explicit sizes and rates are strictly bounded', async () => {
  const { parseRecordingVideo } = await api();
  assert.deepEqual(parseRecordingVideo(undefined), { fps: 30 });
  assert.deepEqual(parseRecordingVideo({ fps: 15, width: 640 }), { fps: 15, width: 640 });
  assert.deepEqual(parseRecordingVideo({ fps: 60 }), { fps: 60 });
  for (const value of [null, [], { fps: 24 }, { fps: '30' }, { fps: NaN }, { fps: 30, width: 0 }, { fps: 30, width: 15 }, { fps: 30, width: 16384 }, { fps: 30, width: 641 }, { fps: 30, width: Infinity }]) {
    assert.throws(() => parseRecordingVideo(value), /帧率|宽度|录屏/);
  }
});

test('region parsing binds a screen identity and local coordinates without accepting malformed geometry', async () => {
  const { parseRecordingRegion } = await api();
  assert.deepEqual(parseRecordingRegion(region, region.sourceId), region);
  const copy = parseRecordingRegion(region, region.sourceId); copy.rect.x = 0;
  assert.equal(region.rect.x, 320);
  for (const value of [
    null, {}, { ...region, sourceId: 'window:123:0' }, { ...region, scaleFactor: 0 },
    { ...region, displayId: NaN }, { ...region, rect: { ...region.rect, x: -1 } },
    { ...region, rect: { ...region.rect, width: 1281 } }, { ...region, bounds: { ...region.bounds, width: 0 } },
  ]) assert.throws(() => parseRecordingRegion(value, region.sourceId));
  assert.throws(() => parseRecordingRegion(region, 'screen:999:0'), /来源/);
});

test('recording crop maps negative-origin mixed-DPI display coordinates to actual stream pixels', async () => {
  const { recordingGeometry } = await api();
  assert.deepEqual(recordingGeometry({ width: 2560, height: 1440 }, { fps: 30 }, region), {
    crop: { x: 640, y: 360, width: 1280, height: 720 }, width: 1280, height: 720,
  });
  assert.deepEqual(recordingGeometry({ width: 640, height: 360 }, { fps: 15, width: 160 }, region), {
    crop: { x: 160, y: 90, width: 320, height: 180 }, width: 160, height: 90,
  });
  assert.deepEqual(recordingGeometry({ width: 401, height: 301 }, { fps: 30 }), {
    crop: { x: 0, y: 0, width: 401, height: 301 }, width: 401, height: 301,
  });
});

test('output keeps aspect within one pixel of even rounding and rejects unsafe or mismatched stream geometry', async () => {
  const { recordingGeometry } = await api();
  const size = recordingGeometry({ width: 403, height: 301 }, { fps: 60, width: 640 });
  assert.equal(size.width, 640); assert.equal(size.height % 2, 0);
  assert.ok(Math.abs(size.height - 301 / 403 * 640) <= 1);
  for (const input of [{ width: 0, height: 100 }, { width: NaN, height: 100 }, { width: 9000, height: 9000 }]) {
    assert.throws(() => recordingGeometry(input, { fps: 30 }));
  }
  assert.throws(() => recordingGeometry({ width: 640, height: 480 }, { fps: 30 }, region), /比例|来源/);
  assert.throws(() => recordingGeometry({ width: 100, height: 10000 }, { fps: 30, width: 7680 }), /尺寸|像素/);
  assert.equal(recordingGeometry({ width: 4000, height: 4000 }, { fps: 30 }).height, 4000);
  assert.throws(() => recordingGeometry({ width: 4002, height: 4000 }, { fps: 30 }), /像素/);
  assert.throws(() => recordingGeometry({ width: 2000, height: 1 }, { fps: 30, width: 16 }), /尺寸|宽度/);
});

test('display validation refuses disconnected, resized, relocated or rescaled selections', async () => {
  const { checkRecordingDisplay } = await api();
  const display = { id: region.displayId, bounds: region.bounds, scaleFactor: 2 };
  assert.doesNotThrow(() => checkRecordingDisplay(region, [display]));
  for (const displays of [[], [{ ...display, scaleFactor: 1 }], [{ ...display, bounds: { ...display.bounds, x: 0 } }], [{ ...display, bounds: { ...display.bounds, width: 1920 } }]]) {
    assert.throws(() => checkRecordingDisplay(region, displays), /显示器|重新/);
  }
});
