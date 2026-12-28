import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readExportImage, imageExportPath } from '../electron/image-exports.ts';

test('export filenames match selected encoding while preserving valid JPEG aliases and case', () => {
  assert.equal(imageExportPath('/tmp/example.png', 'jpeg'), '/tmp/example.jpg');
  assert.equal(imageExportPath('/tmp/example.JPEG', 'jpeg'), '/tmp/example.JPEG');
  assert.equal(imageExportPath('/tmp/example.jpg', 'png'), '/tmp/example.png');
  assert.equal(imageExportPath('/tmp/example', 'png'), '/tmp/example.png');
  assert.equal(imageExportPath('/tmp/example.other', 'jpeg'), '/tmp/example.other.jpg');
});

test('encoded image parsing rejects malformed base64 and mismatched content signatures', () => {
  const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const decoded = readExportImage(source);
  assert.equal(decoded.format, 'png');
  assert.ok(decoded.bytes.equals(Buffer.from(source.split(',')[1], 'base64')));
  for (const invalid of [null, 'https://example.invalid/image.png', 'data:image/webp;base64,AAAA',
    source.replace('image/png', 'image/jpeg'), source + '!', source.slice(0, -1), 'data:image/png;base64,AAAA']) {
    assert.throws(() => readExportImage(invalid), /导出|图片|格式|PNG|JPEG/);
  }
});

test('encoded image size accepts exactly 50 MiB and rejects one byte beyond before decoding', () => {
  const png = Buffer.alloc(50 * 1024 * 1024);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  assert.equal(readExportImage(`data:image/png;base64,${png.toString('base64')}`).bytes.length, png.length);
  assert.throws(() => readExportImage(`data:image/png;base64,${Buffer.concat([png, Buffer.alloc(1)]).toString('base64')}`), /50 MB/);
});
