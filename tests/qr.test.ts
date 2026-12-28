import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import QRCode from 'qrcode';

async function decoder() {
  const url = new URL('../src/shared/qr.ts', import.meta.url);
  assert.ok(existsSync(url), 'offline QR decoder is missing');
  return (await import(url.href)).decodeQr as (pixels: Uint8ClampedArray, width: number, height: number) => string | null;
}
function fixture(text: string, inverted = false, rotated = false) {
  const { modules } = QRCode.create(text);
  const width = (modules.size + 8) * 4, pixels = new Uint8ClampedArray(width * width * 4);
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const mx = Math.floor(x / 4) - 4, my = Math.floor(y / 4) - 4;
    const black = mx >= 0 && my >= 0 && mx < modules.size && my < modules.size && modules.get(my, mx);
    const value = Boolean(black) !== inverted ? 0 : 255;
    const offset = rotated ? (x * width + width - y - 1) * 4 : (y * width + x) * 4;
    pixels.set([value, value, value, 255], offset);
  }
  return { pixels, width };
}
test('offline decoder preserves Unicode and untrusted URL payloads verbatim', async () => {
  const decode = await decoder();
  for (const text of ['https://example.invalid/?text=你好', 'javascript:alert("not executed")', 'WIFI:T:WPA;S:local;P:secret;;']) {
    const { pixels, width } = fixture(text);
    assert.equal(decode(pixels, width, width), text);
  }
});
test('offline decoder supports inverted and rotated QR images', async () => {
  const decode = await decoder();
  for (const [inverted, rotated] of [[true, false], [false, true]]) {
    const { pixels, width } = fixture('EasyShot local QR', inverted, rotated);
    assert.equal(decode(pixels, width, width), 'EasyShot local QR');
  }
});
test('blank and completely redacted pixels return no QR result', async () => {
  const decode = await decoder();
  assert.equal(decode(new Uint8ClampedArray(100 * 100 * 4).fill(255), 100, 100), null);
  assert.equal(decode(new Uint8ClampedArray(100 * 100 * 4), 100, 100), null);
});
test('QR input rejects invalid byte lengths, dimensions and the exact 20MP resource limit', async () => {
  const decode = await decoder();
  for (const [width, height] of [[0, 1], [-1, 1], [1.5, 2], [Infinity, 1], [30001, 1], [5000, 4001]]) {
    assert.throws(() => decode(new Uint8ClampedArray(4), width, height), /尺寸|像素|上限/);
  }
  assert.throws(() => decode(new Uint8ClampedArray(3), 1, 1), /像素/);
  assert.throws(() => decode(new Uint8ClampedArray(4), 5000, 4000), /像素数据无效/);
});
