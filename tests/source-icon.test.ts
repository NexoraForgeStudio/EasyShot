import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceIconDataUrl, sourceIconPixels } from '../electron/source-icon.ts';
import type { IconImage } from '../electron/source-icon.ts';

/** A stand-in for nativeImage: the size it reports, and what it would encode. */
function icon(width: number, height = width, empty = false) {
  const calls: { width: number; height: number; quality: string }[] = [];
  const image: IconImage = {
    getSize: () => ({ width, height }),
    isEmpty: () => empty,
    resize: options => { calls.push(options); return { toDataURL: () => `data:icon/${options.width}x${options.height}` }; },
    toDataURL: () => `data:icon/${width}x${height}`,
  };
  return { image, calls };
}

test('a large icon is reduced to the size a row draws, keeping its aspect ratio', () => {
  const { image, calls } = icon(1024);
  assert.equal(sourceIconDataUrl(image), `data:icon/${sourceIconPixels}x${sourceIconPixels}`);
  assert.deepEqual(calls, [{ width: sourceIconPixels, height: sourceIconPixels, quality: 'best' }]);

  const wide = icon(1024, 512);
  assert.equal(sourceIconDataUrl(wide.image), `data:icon/${sourceIconPixels}x${sourceIconPixels / 2}`);
  assert.deepEqual(wide.calls, [{ width: sourceIconPixels, height: sourceIconPixels / 2, quality: 'best' }]);
});

test('an icon already small enough is passed through untouched', () => {
  // Scaling a 32 px icon up to 48 would only add blur, and re-encoding costs work for nothing.
  for (const size of [16, 32, sourceIconPixels]) {
    const { image, calls } = icon(size);
    assert.equal(sourceIconDataUrl(image), `data:icon/${size}x${size}`);
    assert.deepEqual(calls, []);
  }
});

test('a missing or empty icon yields no field at all', () => {
  // The rows fall back to their own placeholder glyph, so `undefined` has to reach them as nothing.
  assert.equal(sourceIconDataUrl(undefined), undefined);
  assert.equal(sourceIconDataUrl(icon(1024, 1024, true).image), undefined);
});

test('a sliver icon never collapses to zero pixels', () => {
  // Windows occasionally reports a 1-px-high strip while a window is being resized.
  const { image, calls } = icon(2048, 2);
  assert.equal(sourceIconDataUrl(image), `data:icon/${sourceIconPixels}x1`);
  assert.deepEqual(calls, [{ width: sourceIconPixels, height: 1, quality: 'best' }]);
});
