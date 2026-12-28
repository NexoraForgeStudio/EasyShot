import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScrollFrames } from '../electron/scroll-frames.ts';

const size = { width: 24, height: 18 };

// A helper that speaks the wire protocol without any capture: the transport is what these tests
// cover, and a real ScreenCaptureKit stream needs a desktop session and a screen-recording grant.
async function helper(body: string) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-frames-'));
  const binary = join(root, 'helper.mjs');
  await writeFile(binary, body);
  return { root, frames: new ScrollFrames(process.execPath, [binary]) };
}

const behave = (plan: { frame?: string; png?: string; live?: string }) => `
process.stdout.write('ready\\n');
process.stdin.setEncoding('utf8');
let buffered = '';
process.stdin.on('data', chunk => {
  buffered += chunk;
  let end;
  while ((end = buffered.indexOf('\\n')) !== -1) {
    const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
    if (line === 'frame') { ${plan.live ?? ''} ${plan.frame ?? "process.stdout.write('error\\n');"} }
    else if (line === 'png') { ${plan.png ?? "process.stdout.write('error\\n');"} }
    else if (line === 'stop') process.exit(0);
  }
});
setInterval(() => {}, 1000);
`;

// A JPEG-shaped payload: SOI, an SOF0 carrying the real dimensions, and enough padding to pass the
// minimum length. The renderer only needs the magic bytes and the size markers.
const liveFrame = (width: number, height: number, sequence = 3) => `
const jpeg = Buffer.alloc(160);
jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, ${height >> 8}, ${height & 0xff}, ${width >> 8}, ${width & 0xff}], 0);
jpeg[159] = 0xd9;
process.stdout.write('live ${width} ${height} 160 ${sequence}\\n');
process.stdout.write(jpeg);
`;

// Pixels are written in small slices so the reader has to stitch a payload across chunks.
const rawFrame = (width: number, height: number) => `
const count = ${width} * ${height} * 4;
process.stdout.write('frame ${width} ${height} ' + count + ' 7\\n');
const buffer = Buffer.alloc(count);
for (let index = 0; index < count; index++) buffer[index] = index & 0xff;
let offset = 0;
const timer = setInterval(() => {
  if (offset >= count) { clearInterval(timer); return; }
  process.stdout.write(buffer.subarray(offset, offset + 1000));
  offset += 1000;
}, 1);
`;

test('a scroll stream refuses invalid geometry before spawning anything', async () => {
  const frames = new ScrollFrames('/nonexistent/helper');
  await assert.rejects(frames.start('1', { x: 0, y: 0, width: 4, height: 400 }, size), /区域/);
  await assert.rejects(frames.start('1', { x: 0, y: 0, width: 400, height: 400 }, { width: 1, height: 1 }), /尺寸/);
  await assert.rejects(frames.start('nope', { x: 0, y: 0, width: 400, height: 400 }, size), /显示器/);
  await assert.rejects(frames.frame(size), /未开启/);
});

test('raw frames are reassembled across chunks and sized by the protocol header', async () => {
  const { root, frames } = await helper(behave({ frame: rawFrame(size.width, size.height) }));
  try {
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    const frame = await frames.frame(size);
    assert.equal(frame.width, size.width);
    assert.equal(frame.height, size.height);
    assert.equal(frame.pixels.length, size.width * size.height * 4);
    // The stream's own counter proves whether a later frame is new or a repeat of a stale one.
    assert.equal(frame.sequence, 7);
    assert.deepEqual([...frame.pixels.subarray(0, 8)], [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(frame.pixels[frame.pixels.length - 1], (size.width * size.height * 4 - 1) & 0xff);
  } finally {
    await frames.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('a frame that does not match the requested size fails the session instead of being used', async () => {
  const { root, frames } = await helper(behave({ frame: rawFrame(8, 8) }));
  try {
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    await assert.rejects(frames.frame(size), /尺寸|退出/);
  } finally {
    await frames.stop().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('the still path rejects payloads that are not PNG', async () => {
  const { root, frames } = await helper(behave({ png: `
process.stdout.write('png 24 18 100\\n');
process.stdout.write(Buffer.alloc(100, 7));
` }));
  try {
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    await assert.rejects(frames.png(size), /编码|退出/);
  } finally {
    await frames.stop().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('a stopped stream refuses further frames and can be started again', async () => {
  const { root, frames } = await helper(behave({ frame: rawFrame(size.width, size.height) }));
  try {
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    assert.ok(frames.active);
    await frames.stop();
    assert.equal(frames.active, false);
    await assert.rejects(frames.frame(size), /未开启/);
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    await frames.stop();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a pushed viewport preview reaches listeners without disturbing a frame request', async () => {
  const { root, frames } = await helper(behave({ live: liveFrame(24, 18), frame: rawFrame(size.width, size.height) }));
  try {
    const seen: { jpeg: Buffer; width: number; height: number; sequence?: number }[] = [];
    frames.onLive(frame => seen.push(frame));
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    const frame = await frames.frame(size);
    assert.equal(frame.sequence, 7);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.jpeg[0], 0xff);
    assert.equal(seen[0]!.width, 24);
    assert.equal(seen[0]!.height, 18);
    assert.equal(seen[0]!.sequence, 3);
  } finally {
    await frames.stop().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('recrop changes the running region and size without a restart', async () => {
  const { root, frames } = await helper(`
process.stdout.write('ready\\n');
process.stdin.setEncoding('utf8');
let buffered = '', width = 24, height = 18;
process.stdin.on('data', chunk => {
  buffered += chunk;
  let end;
  while ((end = buffered.indexOf('\\n')) !== -1) {
    const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
    const parts = line.split(' ');
    if (parts[0] === 'recrop') {
      width = Number(parts[5]); height = Number(parts[6]);
      process.stdout.write('recropped ' + width + ' ' + height + ' 11\\n');
    } else if (line === 'frame') {
      const count = width * height * 4;
      process.stdout.write('frame ' + width + ' ' + height + ' ' + count + ' 12\\n');
      process.stdout.write(Buffer.alloc(count, 9));
    } else if (line === 'stop') process.exit(0);
  }
});
setInterval(() => {}, 1000);
`);
  try {
    await frames.start('1', { x: 0, y: 0, width: 48, height: 36 }, size);
    await frames.recrop({ x: 4, y: 6, width: 32, height: 32 }, { width: 16, height: 16 });
    const frame = await frames.frame({ width: 16, height: 16 });
    assert.equal(frame.width, 16);
    assert.equal(frame.height, 16);
    assert.equal(frame.pixels.length, 16 * 16 * 4);
    // The stream is still the same process, so the previous size is now a protocol mistake.
    await assert.rejects(frames.frame(size), /尺寸/);
  } finally {
    await frames.stop().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
