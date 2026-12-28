import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import { parseProject } from '../src/shared/project.ts';
import { maxBackgroundBytes, parseBackgroundImage, webpSize } from '../src/shared/frame.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const frame = { ...editor.defaultFrame, background: 'image', padding: 24, image: { source, width: 1, height: 1 } };
const project = { format: 'easyshot', version: 5, name: 'Portable background', document: {
  source, width: 1, height: 1, crop: { x: 0, y: 0, width: 1, height: 1 }, annotations: [], frame,
} };

test('version 5 preserves embedded background pixels and version 4 rejects new frame metadata', () => {
  assert.deepEqual(parseProject(project), project);
  assert.throws(() => parseProject({ ...project, version: 4 }), /版本 5/);
  const old = { ...project, version: 1, document: { ...project.document, frame: editor.defaultFrame } };
  assert.deepEqual(parseProject(old), old);
});

test('background validation rejects remote paths, disguised PNG sizes, oversize and mismatched metadata', () => {
  for (const image of [
    { source: 'https://example.invalid/wallpaper.png', width: 1, height: 1 },
    { source, width: 2, height: 1 }, { source, width: 0, height: 1 },
    { source: source.slice(0, -3) + '!!!', width: 1, height: 1 },
    { source: source + 'A'.repeat(12 * 1024 * 1024), width: 1, height: 1 },
  ]) assert.throws(() => parseProject({ ...project, document: { ...project.document, frame: { ...frame, image } } }), /背景|PNG/);
  for (const next of [{ ...frame, image: undefined }, { ...frame, background: 'solid' }, { ...editor.defaultFrame, background: 'wallpaper', wallpaper: 'untrusted' }]) {
    assert.throws(() => parseProject({ ...project, document: { ...project.document, frame: next } }), /背景|壁纸/);
  }
});

test('original wallpaper gallery is deterministic, distinct and portable in version 5', () => {
  assert.ok('builtinFrames' in editor, 'original frame gallery must be available');
  const gallery = editor.builtinFrames;
  assert.ok(Array.isArray(gallery));
  const wallpapers = gallery.filter(p => p.frame.background === 'wallpaper');
  assert.equal(wallpapers.length, 9);
  assert.equal(new Set(wallpapers.map(p => p.frame.wallpaper)).size, 9);
  for (const preset of gallery) {
    assert.deepEqual(parseProject({ ...project, document: { ...project.document, frame: preset.frame } }).document.frame, preset.frame);
  }
});

test('auto balance derives bounded symmetric spacing from crop and never changes source geometry', () => {
  assert.ok('autoBalanceFrame' in editor, 'auto balance must exist');
  const doc = { ...project.document, width: 800, height: 600, crop: { x: 50, y: 20, width: 400, height: 300 }, annotations: [] };
  const before = structuredClone(doc);
  const next = editor.autoBalanceFrame(doc.crop, frame);
  assert.deepEqual({ padding: next.padding, radius: next.radius, shadow: next.shadow }, { padding: 24, radius: 9, shadow: 'soft' });
  assert.deepEqual(next.image, frame.image);
  assert.deepEqual(doc, before);
  const huge = editor.autoBalanceFrame({ width: 10000, height: 8000 }, editor.defaultFrame);
  assert.equal(huge.padding, 0);
  assert.equal(huge.shadow, 'none');
  assert.doesNotThrow(() => editor.documentLayout({ ...doc, crop: { x: 0, y: 0, width: 10000, height: 8000 }, frame: huge }));
  assert.throws(() => editor.autoBalanceFrame({ width: NaN, height: 10 }, frame), /尺寸|裁剪/);
});

test('background PNG limits are exact at 8 MiB and 16 million header pixels', () => {
  const png = Buffer.from(source.split(',')[1], 'base64');
  const data = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;
  const boundary = Buffer.concat([png, Buffer.alloc(maxBackgroundBytes - png.length)]);
  assert.equal(parseBackgroundImage({ source: data(boundary), width: 1, height: 1 }).width, 1);
  assert.throws(() => parseBackgroundImage({ source: data(Buffer.concat([boundary, Buffer.alloc(1)])), width: 1, height: 1 }), /8 MB/);
  const header = Buffer.from(png);
  header.writeUInt32BE(4000, 16); header.writeUInt32BE(4000, 20);
  assert.equal(parseBackgroundImage({ source: data(header), width: 4000, height: 4000 }).width, 4000);
  header.writeUInt32BE(4001, 16);
  assert.throws(() => parseBackgroundImage({ source: data(header), width: 4001, height: 4000 }), /1600 万/);
});

test('WebP headers bound lossless/lossy/extended dimensions before browser decoding and reject animation', () => {
  const chunk = (tag: string, data: Buffer) => {
    const header = Buffer.alloc(8); header.write(tag); header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
  };
  const riff = (...chunks: Buffer[]) => {
    const content = Buffer.concat(chunks), header = Buffer.alloc(12);
    header.write('RIFF'); header.writeUInt32LE(content.length + 4, 4); header.write('WEBP', 8);
    return Buffer.concat([header, content]);
  };
  const lossless = (w: number, h: number) => {
    const data = Buffer.alloc(5); data[0] = 0x2f; data.writeUInt32LE((w - 1) | ((h - 1) << 14), 1);
    return chunk('VP8L', data);
  };
  const lossy = Buffer.alloc(10); lossy[3] = 0x9d; lossy[4] = 1; lossy[5] = 0x2a;
  lossy.writeUInt16LE(320, 6); lossy.writeUInt16LE(240, 8);
  assert.deepEqual(webpSize(riff(chunk('VP8 ', lossy))), { width: 320, height: 240 });
  assert.deepEqual(webpSize(riff(lossless(4000, 4000))), { width: 4000, height: 4000 });
  assert.throws(() => webpSize(riff(lossless(4001, 4000))), /1600 万/);
  const extended = Buffer.alloc(10); extended.writeUIntLE(319, 4, 3); extended.writeUIntLE(239, 7, 3);
  assert.deepEqual(webpSize(riff(chunk('VP8X', extended), lossless(320, 240))), { width: 320, height: 240 });
  assert.throws(() => webpSize(riff(chunk('VP8X', extended), lossless(1, 1))), /WebP/);
  extended[0] = 2;
  assert.throws(() => webpSize(riff(chunk('VP8X', extended), lossless(320, 240))), /动画/);
  assert.throws(() => webpSize(riff(chunk('ANIM', Buffer.alloc(6)), lossless(320, 240))), /动画/);
  const malformed = riff(lossless(320, 240)); malformed.writeUInt32LE(5000, 16);
  assert.throws(() => webpSize(malformed), /WebP/);
  assert.throws(() => webpSize(malformed.subarray(0, 18)), /WebP/);
});
