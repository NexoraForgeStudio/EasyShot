import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editAnnotation, resizeAnnotation, rotateAnnotation, translateAnnotation } from '../src/shared/annotations.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';
import * as raster from '../src/shared/redaction.ts';

const mask: Annotation = { id: 'mask', type: 'redact', x: 20, y: 30, width: 60, height: 40, color: '#171717', stroke: 4 };
const randomized: Annotation = { ...mask, redaction: 'random-pixelate', strength: 12, pixelSeed: 0 };
const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const document = (annotation: Annotation): EditorDocument => ({ source, width: 400, height: 300,
  crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [annotation] });

test('random pixelation edits require a seed, preserve zero, are atomic and clear seed when leaving the variant', () => {
  const next = editAnnotation(mask, { redaction: 'random-pixelate', strength: 12, pixelSeed: 0 });
  assert.deepEqual(next, randomized);
  assert.equal(editAnnotation(next, { redaction: 'random-pixelate', strength: 12, pixelSeed: 0 }), next);
  assert.equal(editAnnotation(next, { pixelSeed: 4294967295 }).pixelSeed, 4294967295);
  assert.equal(next.pixelSeed, 0);
  for (const redaction of ['opaque', 'blur', 'pixelate'] as const) {
    const normal = editAnnotation(next, { redaction });
    assert.equal(normal.redaction, redaction);
    assert.equal(Object.hasOwn(normal, 'pixelSeed'), false);
  }
  assert.equal(editAnnotation(mask, { redaction: 'opaque' }), mask);
});

test('invalid seeds, missing seeds and mismatched tools or modes fail explicitly', () => {
  for (const pixelSeed of [-1, 4294967296, 0.5, NaN, Infinity, '1', null]) {
    assert.throws(() => Reflect.apply(editAnnotation, undefined, [randomized, { pixelSeed }]), /种子/);
  }
  assert.throws(() => editAnnotation(mask, { redaction: 'random-pixelate' }), /种子/);
  assert.throws(() => editAnnotation(mask, { pixelSeed: 1 }), /随机/);
  assert.throws(() => editAnnotation({ ...mask, type: 'rectangle' }, { pixelSeed: 1 }), /打码/);
  assert.throws(() => editAnnotation(randomized, { redaction: 'opaque', pixelSeed: 1 }), /随机/);
  for (const strength of [0, 65, 1.5, NaN]) assert.throws(() => editAnnotation(randomized, { strength }), /强度/);
});

test('v13 persists strict random metadata and refuses it in every older version or on another tool or mode', () => {
  const project = { format: 'easyshot', version: 13, name: 'Random', document: document(randomized) };
  assert.equal(projectVersion(project.document), 13);
  assert.deepEqual(parseProject(project), project);
  for (let version = 1; version <= 12; version++) assert.throws(() => parseProject({ ...project, version }), /13/);
  for (const pixelSeed of [undefined, null, -1, 4294967296, 1.5, '12']) {
    assert.throws(() => parseProject({ ...project, document: document({ ...randomized, pixelSeed }) }), /种子/);
  }
  for (const redaction of ['opaque', 'blur', 'pixelate'] as const) {
    assert.throws(() => parseProject({ ...project, document: document({ ...randomized, redaction }) }), /随机/);
  }
  assert.throws(() => parseProject({ ...project, document: document({ ...randomized, type: 'rectangle' }) }), /打码/);
  assert.deepEqual(parseProject({ ...project, document: document({ ...randomized, pixelSeed: 4294967295 }) }).document.annotations[0].pixelSeed, 4294967295);
  assert.equal(projectVersion(document(mask)), 1);
  assert.equal(projectVersion(document({ ...mask, redaction: 'pixelate', strength: 12 })), 4);
});

test('moving, rotating and resizing retain the exact random seed and strength without changing source assets', () => {
  const moved = translateAnnotation(randomized, 10, 20, 400, 300);
  const resized = resizeAnnotation(moved, { x: 30, y: 50, width: 120, height: 80 }, 400, 300);
  const rotated = rotateAnnotation(resized, 17);
  for (const next of [moved, resized, rotated]) {
    assert.equal(next.pixelSeed, 0); assert.equal(next.strength, 12); assert.equal(next.redaction, 'random-pixelate');
  }
  assert.equal(document(rotated).source, source);
  assert.deepEqual(randomized, { ...mask, redaction: 'random-pixelate', strength: 12, pixelSeed: 0 });
});

function image(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([x * 31, y * 47, (x + y) * 17, 128 + x + y], (y * width + x) * 4);
  return { width, height, data };
}

test('the fixed seed-zero vector samples one exact unmodified RGBA pixel per cell and repeats deterministically', () => {
  assert.equal(typeof raster.randomPixelationSamples, 'function');
  const source = image(6, 4), original = source.data.slice();
  const result = raster.randomPixelationSamples(source, 2, 0);
  assert.equal(result.width, 3); assert.equal(result.height, 2);
  const expected = [[0, 0], [2, 0], [4, 1], [1, 3], [2, 3], [4, 2]]
    .flatMap(([x, y]) => [...original.subarray((y * 6 + x) * 4, (y * 6 + x + 1) * 4)]);
  assert.deepEqual([...result.data], expected);
  assert.deepEqual(raster.randomPixelationSamples(source, 2, 0), result);
  assert.notDeepEqual(raster.randomPixelationSamples(source, 2, 1).data, result.data);
  assert.deepEqual(source.data, original);
});

test('fractional grid partitions select only pixel centers belonging to their own cell, including partial last cells', () => {
  assert.equal(typeof raster.randomPixelationSamples, 'function');
  const source = image(7, 5), xs = [[0, 2], [2, 5], [5, 7]], ys = [[0, 2], [2, 5]];
  for (const seed of [0, 1, 123456789, 4294967295]) {
    const result = raster.randomPixelationSamples(source, 3, seed);
    assert.equal(result.width, 3); assert.equal(result.height, 2);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) {
      const offset = (y * 3 + x) * 4, sx = result.data[offset] / 31, sy = result.data[offset + 1] / 47;
      assert.ok(Number.isInteger(sx) && sx >= xs[x][0] && sx < xs[x][1]);
      assert.ok(Number.isInteger(sy) && sy >= ys[y][0] && sy < ys[y][1]);
      assert.deepEqual([...result.data.subarray(offset, offset + 4)], [...source.data.subarray((sy * 7 + sx) * 4, (sy * 7 + sx + 1) * 4)]);
    }
  }
});

test('single-pixel cells are exact identity, oversized strength still samples within the image and invalid rasters reject', () => {
  assert.equal(typeof raster.randomPixelationSamples, 'function');
  const source = image(2, 3);
  assert.deepEqual(raster.randomPixelationSamples(source, 1, 4294967295), source);
  const small = raster.randomPixelationSamples(source, 64, 0);
  assert.deepEqual({ ...small, data: [...small.data] }, { width: 1, height: 1, data: [...source.data.subarray(0, 4)] });
  for (const strength of [0, 65, 1.5, NaN]) assert.throws(() => raster.randomPixelationSamples(source, strength, 0), /强度/);
  for (const invalid of [{ ...source, width: 0 }, { ...source, height: 1.5 }, { ...source, data: new Uint8ClampedArray(4) }]) {
    assert.throws(() => raster.randomPixelationSamples(invalid, 2, 0), /采样/);
  }
  assert.throws(() => raster.randomPixelationSamples(source, 2, -1), /种子/);
});

test('new and reshuffled seeds are uint32 values and never reuse the previous seed', () => {
  assert.equal(typeof raster.createPixelSeed, 'function');
  let previous = 0;
  for (let i = 0; i < 100; i++) {
    const next = raster.createPixelSeed(previous);
    assert.equal(raster.parsePixelSeed(next), next);
    assert.notEqual(next, previous);
    previous = next;
  }
  const generated = raster.createPixelSeed();
  assert.equal(raster.parsePixelSeed(generated), generated);
  assert.throws(() => raster.createPixelSeed(-1), /种子/);
});
