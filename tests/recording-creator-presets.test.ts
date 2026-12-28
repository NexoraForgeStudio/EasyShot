import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraSplitScreen, memeTextLayers, recordingExportSizePreset, watermarkTextLayer } from '../src/shared/recording-creator-presets.ts';

test('watermark and meme presets produce bounded shared text layers', () => {
  const watermark = watermarkTextLayer('watermark', 3000);
  assert.equal(watermark.text, 'EasyShot');
  assert.deepEqual({ x: watermark.x, y: watermark.y, align: watermark.align, opacity: watermark.opacity }, { x: .95, y: .9, align: 'right', opacity: 65 });
  assert.equal(watermark.background, undefined);
  const meme = memeTextLayers('top', 'bottom', 3000);
  assert.deepEqual(meme.map(layer => [layer.text, layer.y, layer.background]), [['上方标题', .12, '#000000'], ['下方标题', .88, '#000000']]);
  assert.throws(() => watermarkTextLayer('bad id', 3000), /标识/);
});

test('split-screen moves the independent camera to the right half without covering the source setting', () => {
  const camera = { visible: false, x: .75, y: .65, width: .23, height: .32 };
  assert.deepEqual(cameraSplitScreen(camera), { visible: true, x: .5, y: 0, width: .5, height: 1, shape: 'rectangle' });
  assert.deepEqual(camera, { visible: false, x: .75, y: .65, width: .23, height: .32 });
});

test('export size presets cover common landscape, square and portrait output dimensions', () => {
  const ids = ['720p', '1080p', 'square', 'portrait'] as const;
  assert.deepEqual(ids.map(recordingExportSizePreset), [
    { width: 1280, aspect: '16:9' },
    { width: 1920, aspect: '16:9' },
    { width: 1080, aspect: '1:1' },
    { width: 1080, aspect: '9:16' },
  ]);
});
