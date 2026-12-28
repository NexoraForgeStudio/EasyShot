import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { tagSrgb } from '../electron/png-profile.ts';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8), checksum = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
  checksum.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), body])));
  return Buffer.concat([head, body, checksum]);
}

function png(extra: Buffer[] = []): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0); header.writeUInt32BE(4, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(4 * 13);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) rows.set([200, 60, 60], y * 13 + 1 + x * 3);
  return Buffer.concat([signature, chunk('IHDR', header), ...extra, chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function chunks(bytes: Buffer): { type: string; body: Buffer; ok: boolean }[] {
  const found: { type: string; body: Buffer; ok: boolean }[] = [];
  assert.equal(bytes.subarray(0, 8).equals(signature), true, 'signature must survive');
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    found.push({ type, body, ok: bytes.readUInt32BE(end - 4) === crc32(bytes.subarray(offset + 4, end - 4)) });
    offset = end;
    if (type === 'IEND') break;
  }
  return found;
}

test('a saved capture is tagged sRGB right after IHDR, in the order encoders expect', () => {
  const source = png(), tagged = tagSrgb(source);
  assert.deepEqual(chunks(tagged).map(part => part.type), ['IHDR', 'gAMA', 'cHRM', 'sRGB', 'IDAT', 'IEND']);
  assert.deepEqual(chunks(tagged).filter(part => !part.ok), [], 'every chunk keeps a valid CRC');
  const body = (type: string) => chunks(tagged).find(part => part.type === type)!.body;
  assert.equal(body('gAMA').readUInt32BE(0), 45455);
  const chromaticities = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
  assert.deepEqual(chromaticities.map((_, index) => body('cHRM').readUInt32BE(index * 4)), chromaticities);
  assert.deepEqual([...body('sRGB')], [0], 'perceptual rendering intent');
});

test('tagging leaves the pixels, the palette and the byte stream after them untouched', () => {
  const source = png(), tagged = tagSrgb(source);
  const sourcePixels = chunks(source).filter(part => part.type === 'IDAT').map(part => part.body.toString('hex'));
  const taggedPixels = chunks(tagged).filter(part => part.type === 'IDAT').map(part => part.body.toString('hex'));
  assert.deepEqual(taggedPixels, sourcePixels);
  assert.ok(tagged.length > source.length);
  assert.equal(tagged.equals(tagSrgb(tagged)), true, 'tagging twice changes nothing');

  const palette = png([chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))]);
  assert.deepEqual(chunks(tagSrgb(palette)).map(part => part.type).slice(0, 4), ['IHDR', 'gAMA', 'cHRM', 'sRGB'],
    'the tag goes before PLTE, which must precede the pixels');
});

test('an image that already carries a colour space is never retagged', () => {
  const srgb = png([chunk('sRGB', Buffer.from([0]))]);
  assert.equal(tagSrgb(srgb), srgb);
  const icc = png([chunk('iCCP', Buffer.from('p\0\0x\0\0', 'binary'))]);
  assert.equal(tagSrgb(icc), icc);
});

test('non-PNG and truncated input come back exactly as handed in', () => {
  const jpeg = Buffer.from([255, 216, 255, 224, 0, 16]);
  assert.equal(tagSrgb(jpeg), jpeg);
  assert.equal(tagSrgb(Buffer.alloc(0)).length, 0);
  const truncated = png().subarray(0, 20);
  assert.equal(tagSrgb(truncated), truncated);
});
