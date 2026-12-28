import { crc32 } from 'node:zlib';

// `nativeImage.toPNG()` writes IHDR/IDAT/IEND and nothing else, so a saved capture is an "unknown
// colour space" PNG. On an sRGB panel nobody notices, but on a wide-gamut or HDR laptop every viewer
// guesses differently and the file no longer matches the screen it was taken from. Stamping sRGB —
// with the gAMA/cHRM pair every encoder writes next to it — makes all viewers read the same pixels.
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8), checksum = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  header.write(type, 4, 'ascii');
  checksum.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), body])));
  return Buffer.concat([header, body, checksum]);
}

function values(...numbers: number[]): Buffer {
  const body = Buffer.alloc(numbers.length * 4);
  numbers.forEach((value, index) => body.writeUInt32BE(value, index * 4));
  return body;
}

// 45455/100000 = 0.45455, the sRGB transfer curve; cHRM carries the sRGB primaries and D65 white.
const srgb = Buffer.concat([
  chunk('gAMA', values(45455)),
  chunk('cHRM', values(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)),
  chunk('sRGB', Buffer.from([0])),
]);

/** Inserts the sRGB chunks after IHDR. Anything already tagged, or not a PNG, is returned untouched. */
export function tagSrgb(png: Buffer): Buffer {
  if (png.length < 8 + 12 || !png.subarray(0, 8).equals(signature)) return png;
  const parts: Buffer[] = [signature];
  let offset = 8, tagged = false;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset), end = offset + 12 + length;
    if (end > png.length) return png;
    const type = png.toString('ascii', offset + 4, offset + 8);
    // iCCP would conflict with sRGB; a file that already says sRGB needs nothing.
    if (type === 'sRGB' || type === 'iCCP') return png;
    parts.push(png.subarray(offset, end));
    offset = end;
    if (type === 'IHDR') { parts.push(srgb); tagged = true; }
    // IHDR is always first, so the tag can never land after the palette or the pixels.
    if (type === 'PLTE' || type === 'IDAT' || type === 'IEND') break;
  }
  if (!tagged) return png;
  parts.push(png.subarray(offset));
  return Buffer.concat(parts);
}
