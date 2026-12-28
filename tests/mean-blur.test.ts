import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as raster from '../src/shared/redaction.ts';
import { editAnnotation, resizeAnnotation, rotateAnnotation, translateAnnotation } from '../src/shared/annotations.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const mask: Annotation = { id: 'mean', type: 'redact', x: 20, y: 30, width: 60, height: 40, color: '#171717', stroke: 4 };
const mean: Annotation = { ...mask, redaction: 'box-blur', strength: 12 };
const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const document = (a: Annotation): EditorDocument => ({ source, width: 400, height: 300,
  crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [a] });

test('mean blur is an independent immutable mode, supports staged no-ops, clears random seeds and retains geometry edits', () => {
  assert.deepEqual(editAnnotation(mask, { redaction: 'box-blur', strength: 12 }), mean);
  assert.equal(editAnnotation(mean, { redaction: 'box-blur', strength: 12 }), mean);
  assert.deepEqual(editAnnotation({ ...mask, redaction: 'random-pixelate', pixelSeed: 0, strength: 12 }, { redaction: 'box-blur' }), mean);
  for (const a of [translateAnnotation(mean, 5, 10, 400, 300),
    resizeAnnotation(mean, { x: 20, y: 30, width: 120, height: 80 }, 400, 300), rotateAnnotation(mean, 17)]) {
    assert.equal(a.redaction, 'box-blur'); assert.equal(a.strength, 12);
  }
  assert.throws(() => editAnnotation(mean, { pixelSeed: 0 }), /随机/);
  assert.throws(() => editAnnotation({ ...mask, type: 'rectangle' }, { redaction: 'box-blur' }), /打码/);
  for (const strength of [0, 65, 1.5, NaN]) assert.throws(() => editAnnotation(mean, { strength }), /强度/);
});

test('v14 strictly roundtrips mean blur, rejects it in all previous versions and keeps legacy mode schemas unchanged', () => {
  const project = { format: 'easyshot', version: 14, name: 'Mean', document: document(mean) };
  assert.equal(projectVersion(project.document), 14);
  assert.deepEqual(parseProject(project), project);
  for (let version = 1; version <= 13; version++) assert.throws(() => parseProject({ ...project, version }), /14/);
  assert.throws(() => parseProject({ ...project, document: document({ ...mean, type: 'rectangle' }) }), /打码/);
  assert.throws(() => parseProject({ ...project, document: document({ ...mean, pixelSeed: 0 }) }), /随机/);
  assert.throws(() => parseProject({ ...project, document: document({ ...mean, strength: 0 }) }), /范围/);
  assert.throws(() => parseProject({ ...project, document: document({ ...mean, redaction: 'secure-blur' }) }), /选项/);
  assert.equal(projectVersion(document(mask)), 1);
  assert.equal(projectVersion(document({ ...mask, redaction: 'blur', strength: 12 })), 4);
  assert.equal(projectVersion(document({ ...mask, redaction: 'random-pixelate', pixelSeed: 0 })), 13);
});

test('radius-one square averaging has fixed RGB vectors with clamped edges and leaves its source unchanged', () => {
  assert.equal(typeof raster.meanBlur, 'function');
  const source = { width: 3, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]) };
  const original = source.data.slice(), result = raster.meanBlur(source, 1);
  assert.deepEqual(result, { width: 3, height: 1, data: new Uint8ClampedArray([170, 85, 0, 255, 85, 85, 85, 255, 0, 85, 170, 255]) });
  assert.deepEqual(source.data, original);
  assert.notEqual(result.data, source.data);
});

test('premultiplied-alpha averaging excludes hidden RGB and canonicalizes rounded-zero transparency', () => {
  assert.equal(typeof raster.meanBlur, 'function');
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 0]);
  assert.deepEqual([...raster.meanBlur({ width: 2, height: 1, data }, 1).data], [255, 0, 0, 170, 255, 0, 0, 85]);
  assert.deepEqual([...raster.meanBlur({ width: 1, height: 1, data: new Uint8ClampedArray([19, 72, 255, 0]) }, 64).data], [0, 0, 0, 0]);
  const sparse = new Uint8ClampedArray(3 * 3 * 4); sparse.set([255, 0, 0, 1], 4 * 4);
  assert.ok(raster.meanBlur({ width: 3, height: 3, data: sparse }, 1).data.every(value => value === 0));
});

function brute(source: { width: number; height: number; data: Uint8ClampedArray }, radius: number) {
  const data = new Uint8ClampedArray(source.data.length), count = (radius * 2 + 1) ** 2;
  for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
    const sum = [0, 0, 0, 0];
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const sx = Math.max(0, Math.min(source.width - 1, x + dx)), sy = Math.max(0, Math.min(source.height - 1, y + dy));
      const offset = (sy * source.width + sx) * 4, alpha = source.data[offset + 3];
      for (let c = 0; c < 3; c++) sum[c] += source.data[offset + c] * alpha;
      sum[3] += alpha;
    }
    const offset = (y * source.width + x) * 4;
    data[offset + 3] = Math.round(sum[3] / count);
    if (data[offset + 3]) for (let c = 0; c < 3; c++) data[offset + c] = Math.round(sum[c] / sum[3]);
  }
  return { width: source.width, height: source.height, data };
}

test('sliding sums exactly match independent direct square convolution for asymmetric RGBA and strengths 1, 2 and 64', () => {
  assert.equal(typeof raster.meanBlur, 'function');
  const source = { width: 5, height: 4, data: new Uint8ClampedArray(5 * 4 * 4) };
  for (let i = 0; i < 20; i++) source.data.set([i * 37 % 256, i * 83 % 256, i * 53 % 256, [0, 1, 20, 128, 254, 255][i % 6]], i * 4);
  for (const radius of [1, 2, 64]) assert.deepEqual(raster.meanBlur(source, radius), brute(source, radius));
  for (const radius of [1, 64]) {
    const pixel = { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) };
    assert.deepEqual(raster.meanBlur(pixel, radius), pixel);
  }
});

test('invalid mean-blur radii and raster dimensions fail explicitly before allocating output', () => {
  assert.equal(typeof raster.meanBlur, 'function');
  const source = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  for (const radius of [0, -1, 65, 1.5, NaN, Infinity]) assert.throws(() => raster.meanBlur(source, radius), /强度/);
  for (const invalid of [{ ...source, width: 0 }, { ...source, height: 1.5 }, { ...source, width: 30000 }, { ...source, data: new Uint8ClampedArray(0) }]) {
    assert.throws(() => raster.meanBlur(invalid, 1), /采样/);
  }
});
