import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
async function api() {
  const path = new URL('../src/shared/code-tools.ts', import.meta.url);
  assert.ok(existsSync(path), 'bounded offline code tools are missing');return import(path.href);
}
test('QR generator bounds UTF-8 bytes, exact raster size, integer module scaling and quiet zones', async () => {
  const { validateQrGeneration, qrRaster } = await api();
  validateQrGeneration('你好\nhttps://example.invalid', 384);
  for (const [text, size] of [['', 384], ['你'.repeat(667), 384], ['x', 127], ['x', 384.5]] as const) assert.throws(() => validateQrGeneration(text, size));
  const output = qrRaster({ width: 21, height: 21, data: new Uint8ClampedArray(441) }, 384);
  assert.equal(output.length, 384 * 384 * 4);assert.deepEqual([...output.slice(0, 4)], [255, 255, 255, 255]);
  assert.deepEqual([...output.slice((192 * 384 + 192) * 4, (192 * 384 + 192) * 4 + 4)], [0, 0, 0, 255]);
  assert.throws(() => qrRaster({ width: 177, height: 177, data: new Uint8ClampedArray(177 * 177) }, 128), /边长|内容/);
});
test('batch inputs and decoded output counts are bounded and preserve repeated payloads at distinct locations without executing content', async () => {
  const { validateCodeBatch, normalizeCodeResults } = await api();
  validateCodeBatch([{ name: 'image.png', size: 1000 }]);
  assert.throws(() => validateCodeBatch([]));assert.throws(() => validateCodeBatch(Array.from({ length: 21 }, () => ({ name: 'x', size: 1 }))));
  assert.throws(() => validateCodeBatch([{ name: 'x', size: 51 * 1024 * 1024 }]));
  const position = { topLeft: { x: 10, y: 10 }, topRight: { x: 30, y: 10 }, bottomRight: { x: 30, y: 30 }, bottomLeft: { x: 10, y: 30 } };
  const input = [{ isValid: true, format: 'QRCode', text: 'javascript:alert("not executed")', position }, { isValid: true, format: 'QRCode', text: 'javascript:alert("not executed")', position: { ...position, topLeft: { x: 50, y: 10 } } }];
  const results = normalizeCodeResults(input, 100, 100);assert.equal(results.length, 2);assert.equal(results[0].text, input[0].text);
  assert.throws(() => normalizeCodeResults(Array.from({ length: 65 }, () => input[0]), 100, 100), /64/);
  assert.throws(() => normalizeCodeResults([{ ...input[0], position: { ...position, topLeft: { x: -1, y: 0 } } }], 100, 100));
});
