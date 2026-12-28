import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(root, 'build');
const pngPath = join(buildDir, 'icon.png');
const icnsPath = join(buildDir, 'icon.icns');
const icoPath = join(buildDir, 'icon.ico');

mkdirSync(buildDir, { recursive: true });

// CRC32 table for deterministic PNG encoding
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crc]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed-distance helpers in 1024x1024 master coordinate space (Candidate A: Precision Iris & Corner Reticle)
function sdRoundedRect(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return out + inside - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

// Exact Euclidean distance to the 4 rounded L-brackets at [236..788] with corner radius 36
function sdCornerBrackets(px, py) {
  const x = px < 512 ? px : 1024 - px;
  const y = py < 512 ? py : 1024 - py;
  const dVert = sdSegment(x, y, 236, 272, 236, 364);
  const dHorz = sdSegment(x, y, 272, 236, 364, 236);
  const dArc = (x <= 272 && y <= 272)
    ? Math.abs(Math.hypot(x - 272, y - 272) - 36)
    : Infinity;
  return Math.min(dVert, dHorz, dArc);
}

const shutterLines = [
  [512, 324, 606, 458],
  [675, 418, 606, 566],
  [675, 606, 512, 620],
  [512, 700, 418, 566],
  [349, 606, 418, 458],
  [349, 418, 512, 404],
];

function blendOver(dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) {
  if (srcA <= 0) return [dstR, dstG, dstB, dstA];
  if (srcA >= 1 || dstA <= 0) return [srcR, srcG, srcB, srcA];
  const outA = srcA + dstA * (1 - srcA);
  const outR = (srcR * srcA + dstR * dstA * (1 - srcA)) / outA;
  const outG = (srcG * srcA + dstG * dstA * (1 - srcA)) / outA;
  const outB = (srcB * srcA + dstB * dstA * (1 - srcA)) / outA;
  return [outR, outG, outB, outA];
}

function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function renderIconSize(size) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = 1024 / size;
  const aa = scale * 0.85;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) * scale;
      const py = (y + 0.5) * scale;

      let r = 0, g = 0, b = 0, a = 0;

      // 1. Soft drop shadow beneath squircle
      const dShadow = sdRoundedRect(px, py - 14, 512, 512, 412, 412, 186);
      if (dShadow < 36) {
        const sAlpha = Math.max(0, Math.min(1, 1 - (dShadow + 8) / 40));
        const shadowA = sAlpha * sAlpha * 0.22;
        [r, g, b, a] = blendOver(r, g, b, a, 14, 16, 21, shadowA);
      }

      // 2. Main Squircle Body (824x824, rx=186)
      const dBody = sdRoundedRect(px, py, 512, 512, 412, 412, 186);
      const bodyCov = Math.max(0, Math.min(1, 0.5 - dBody / aa));
      if (bodyCov > 0) {
        const tY = (py - 100) / 824;
        const bodyR = tY < 0.48 ? lerp(255, 239, tY / 0.48) : lerp(239, 217, (tY - 0.48) / 0.52);
        const bodyG = tY < 0.48 ? lerp(255, 241, tY / 0.48) : lerp(241, 221, (tY - 0.48) / 0.52);
        const bodyB = tY < 0.48 ? lerp(255, 245, tY / 0.48) : lerp(245, 229, (tY - 0.48) / 0.52);
        let cR = bodyR, cG = bodyG, cB = bodyB;

        // 2b. Recessed inner optical stage (688x688, rx=132)
        const dStage = sdRoundedRect(px, py, 512, 512, 344, 344, 132);
        const stageCov = Math.max(0, Math.min(1, 0.5 - dStage / aa)) * 0.58;
        if (stageCov > 0) {
          cR = lerp(cR, 230, stageCov);
          cG = lerp(cG, 233, stageCov);
          cB = lerp(cB, 239, stageCov);
        }

        // 2c. Inner highlight & outer border on squircle
        const dOuterBorder = Math.abs(dBody + 1.5) - 1.5;
        const borderCov = Math.max(0, Math.min(1, 0.5 - dOuterBorder / aa));
        if (borderCov > 0) {
          cR = lerp(cR, 182, borderCov);
          cG = lerp(cG, 189, borderCov);
          cB = lerp(cB, 200, borderCov);
        }

        // 3. Four Space-Graphite Viewfinder Corner Brackets (stroke-width 44 -> radius 22)
        const dBracket = sdCornerBrackets(px, py) - 22;
        const bracketCov = Math.max(0, Math.min(1, 0.5 - dBracket / aa));
        if (bracketCov > 0) {
          cR = lerp(cR, 27, bracketCov);
          cG = lerp(cG, 28, bracketCov);
          cB = lerp(cB, 32, bracketCov);
        }

        // 4. Central Optical Lens Assembly (cx=512, cy=512)
        const distCenter = Math.hypot(px - 512, py - 512);

        // White specular ring around r=218 (width 8)
        const dRim = Math.abs(distCenter - 218) - 4;
        const rimCov = Math.max(0, Math.min(1, 0.5 - dRim / aa));
        if (rimCov > 0) {
          cR = lerp(cR, 255, rimCov);
          cG = lerp(cG, 255, rimCov);
          cB = lerp(cB, 255, rimCov);
        }

        // Outer graphite barrel (r <= 218)
        const dBarrel = distCenter - 218;
        const barrelCov = Math.max(0, Math.min(1, 0.5 - dBarrel / aa));
        if (barrelCov > 0) {
          const tB = (py - 294) / 436;
          const bR = lerp(46, 18, tB);
          const bG = lerp(48, 19, tB);
          const bB = lerp(54, 22, tB);
          cR = lerp(cR, bR, barrelCov);
          cG = lerp(cG, bG, barrelCov);
          cB = lerp(cB, bB, barrelCov);
        }

        // Inner lens well (r <= 188)
        const dWell = distCenter - 188;
        const wellCov = Math.max(0, Math.min(1, 0.5 - dWell / aa));
        if (wellCov > 0) {
          const radT = Math.hypot(px - 512, py - 480) / 210;
          const wR = lerp(50, 14, radT);
          const wG = lerp(53, 15, radT);
          const wB = lerp(61, 18, radT);
          cR = lerp(cR, wR, wellCov);
          cG = lerp(cG, wG, wellCov);
          cB = lerp(cB, wB, wellCov);

          // 6 Shutter blade lines inside well
          let minLine = 1e9;
          for (const [ax, ay, bx, by] of shutterLines) {
            minLine = Math.min(minLine, sdSegment(px, py, ax, ay, bx, by));
          }
          const bladeCov = Math.max(0, Math.min(1, 0.5 - (minLine - 2.5) / aa)) * 0.9;
          if (bladeCov > 0) {
            cR = lerp(cR, 58, bladeCov);
            cG = lerp(cG, 62, bladeCov);
            cB = lerp(cB, 72, bladeCov);
          }
        }

        // Well metallic ring at r=188
        const dWellRing = Math.abs(distCenter - 188) - 2;
        const wellRingCov = Math.max(0, Math.min(1, 0.5 - dWellRing / aa));
        if (wellRingCov > 0) {
          cR = lerp(cR, 74, wellRingCov);
          cG = lerp(cG, 78, wellRingCov);
          cB = lerp(cB, 88, wellRingCov);
        }

        // 5. Silver Aperture Ring (r=108, strokeWidth=28 -> halfWidth=14)
        const dAperture = Math.abs(distCenter - 108) - 14;
        const apertureCov = Math.max(0, Math.min(1, 0.5 - dAperture / aa));
        if (apertureCov > 0) {
          const tA = (py - 390) / 248;
          cR = lerp(cR, lerp(255, 218, tA), apertureCov);
          cG = lerp(cG, lerp(255, 222, tA), apertureCov);
          cB = lerp(cB, lerp(255, 230, tA), apertureCov);
        }

        // 6. Central Shutter Core (r=44)
        const dCore = distCenter - 44;
        const coreCov = Math.max(0, Math.min(1, 0.5 - dCore / aa));
        if (coreCov > 0) {
          cR = lerp(cR, 247, coreCov);
          cG = lerp(cG, 248, coreCov);
          cB = lerp(cB, 250, coreCov);
        }

        // 7. Specular Lens Glint at (452, 452), r=16
        const dGlint = Math.hypot(px - 452, py - 452) - 16;
        const glintCov = Math.max(0, Math.min(1, 0.5 - dGlint / aa)) * 0.72;
        if (glintCov > 0) {
          cR = lerp(cR, 255, glintCov);
          cG = lerp(cG, 255, glintCov);
          cB = lerp(cB, 255, glintCov);
        }

        [r, g, b, a] = blendOver(r, g, b, a, cR, cG, cB, bodyCov);
      }

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = Math.round(a * 255);
    }
  }

  return encodePng(size, size, buf);
}

// Generate master 1024x1024 PNG
const masterPng = renderIconSize(1024);
writeFileSync(pngPath, masterPng);

const cachedBySize = new Map([[1024, masterPng]]);
const getPng = size => {
  if (!cachedBySize.has(size)) cachedBySize.set(size, renderIconSize(size));
  return cachedBySize.get(size);
};

// Build Apple .icns container directly from PNG chunks (standard modern ICNS format)
const icnsChunks = [
  ['icp4', getPng(16)],
  ['icp5', getPng(32)],
  ['icp6', getPng(64)],
  ['ic07', getPng(128)],
  ['ic08', getPng(256)],
  ['ic09', getPng(512)],
  ['ic10', getPng(1024)],
  ['ic11', getPng(32)],
  ['ic12', getPng(64)],
  ['ic13', getPng(256)],
  ['ic14', getPng(512)],
].map(([osType, data]) => {
  const header = Buffer.alloc(8);
  header.write(osType, 0, 4, 'ascii');
  header.writeUInt32BE(8 + data.length, 4);
  return Buffer.concat([header, data]);
});

const icnsTotalLength = 8 + icnsChunks.reduce((sum, c) => sum + c.length, 0);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write('icns', 0, 4, 'ascii');
icnsHeader.writeUInt32BE(icnsTotalLength, 4);
writeFileSync(icnsPath, Buffer.concat([icnsHeader, ...icnsChunks]));

// Build multi-resolution Windows .ico (16, 24, 32, 48, 64, 128, 256)
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const frames = icoSizes.map(size => ({ size, data: getPng(size) }));

const headerSize = 6 + frames.length * 16;
const totalSize = headerSize + frames.reduce((acc, f) => acc + f.data.length, 0);
const icoBuffer = Buffer.alloc(totalSize);
icoBuffer.writeUInt16LE(0, 0);
icoBuffer.writeUInt16LE(1, 2);
icoBuffer.writeUInt16LE(frames.length, 4);

let offset = headerSize;
frames.forEach((frame, index) => {
  const entryOffset = 6 + index * 16;
  icoBuffer.writeUInt8(frame.size === 256 ? 0 : frame.size, entryOffset);
  icoBuffer.writeUInt8(frame.size === 256 ? 0 : frame.size, entryOffset + 1);
  icoBuffer.writeUInt8(0, entryOffset + 2);
  icoBuffer.writeUInt8(0, entryOffset + 3);
  icoBuffer.writeUInt16LE(1, entryOffset + 4);
  icoBuffer.writeUInt16LE(32, entryOffset + 6);
  icoBuffer.writeUInt32LE(frame.data.length, entryOffset + 8);
  icoBuffer.writeUInt32LE(offset, entryOffset + 12);
  frame.data.copy(icoBuffer, offset);
  offset += frame.data.length;
});

writeFileSync(icoPath, icoBuffer);
console.log('Generated build/icon.png, build/icon.icns, build/icon.ico');
