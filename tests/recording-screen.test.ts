import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenPreview, RecordingFrameDecoder, RecordingScreen } from '../electron/recording-screen.ts';

test('single-frame preview targets the requested ID, hides cursor and awaits exit without requesting more frames', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-snapshot-')), binary = join(root, 'capture.mjs');
  const finished = join(root, 'finished');
  await writeFile(binary, `
import { writeFileSync } from 'node:fs';
if (process.argv.slice(2).join(',') !== '123,30,hidden') process.exit(9);
process.stdout.write(Buffer.from([0,0,0,4,255,216,255,217]));
process.stdin.setEncoding('utf8');
process.stdin.on('data', command => {
  if (command !== 'stop\\n') process.exit(10);
  setTimeout(() => { writeFileSync(${JSON.stringify(finished)}, 'stopped'); process.exit(0); }, 100);
});
`);
  try {
    assert.deepEqual(await captureScreenPreview(process.execPath, '123', [binary]), Buffer.from([255, 216, 255, 217]));
    assert.equal(await readFile(finished, 'utf8'), 'stopped');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('single-frame preview refuses a failed helper shutdown even after valid pixels arrived', async () => {
  const { root } = await helper(7);
  try {
    await assert.rejects(captureScreenPreview(process.execPath, '123', [join(root, 'capture')]), /Synthetic capture stop failure/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function helper(stopCode = 0) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-pipe-'));
  const binary = join(root, 'capture');
  await writeFile(binary, `#!/usr/bin/env node
const packet = Buffer.from([0, 0, 0, 6, 255, 216, 1, 2, 255, 217]);
process.stdout.write(packet);
process.stdin.setEncoding('utf8');
let pending = '';
process.stdin.on('data', text => {
  pending += text;
  let end;
  while ((end = pending.indexOf('\\n')) >= 0) {
    const command = pending.slice(0, end); pending = pending.slice(end + 1);
    if (command === 'frame') process.stdout.write(packet);
    if (command === 'stop') {
      if (${stopCode}) process.stderr.write('Synthetic capture stop failure');
      process.exit(${stopCode});
    }
  }
});
`, { mode: 0o755 });
  return { root, capture: new RecordingScreen(process.execPath, [binary]) };
}

test('native screen exclusion discovers hidden host windows before establishing the capture filter', async () => {
  const source = await readFile(new URL('../native/recording-screen.swift', import.meta.url), 'utf8');
  assert.match(source, /SCShareableContent\.excludingDesktopWindows\(false, onScreenWindowsOnly: false\)/);
  assert.match(source, /excluded\.contains\(where: \{ \$0\.processID == owner \}\)/);
  assert.match(source, /SCContentFilter\(display: display, excludingApplications: excluded, exceptingWindows: \[\]\)/);
});

test('native frame subprocess waits for frame requests and can restart after clean shutdown', async () => {
  const { root, capture } = await helper();
  const errors: Error[] = [], frames: Uint8Array[] = [];
  let nextFrame = () => {};
  try {
    await capture.start('123', 30, bytes => { frames.push(bytes); nextFrame(); }, error => errors.push(error));
    assert.equal(frames.length, 1);
    await assert.rejects(capture.start('123', 30, () => {}, () => {}), /已经开启/);
    await new Promise<void>(resolve => { nextFrame = resolve; capture.next(); });
    assert.equal(frames.length, 2);
    await capture.stop(); assert.throws(() => capture.next(), /已结束/);
    await capture.start('123', 60, () => {}, error => errors.push(error));
    await capture.stop();
    assert.deepEqual(errors, []);
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('native screen subprocess stop failures are not reported as successful cleanup', async () => {
  const { root, capture } = await helper(7);
  try {
    await capture.start('123', 30, () => {}, error => assert.fail(error.message));
    await assert.rejects(capture.stop(), /Synthetic capture stop failure/);
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('screen frame transport handles split and coalesced packets without buffering unbounded input', async () => {
  const path = new URL('../electron/recording-screen.ts', import.meta.url);
  assert.ok(existsSync(path), 'bounded native screen frame transport must exist');
  const { RecordingFrameDecoder } = await import(path.href);
  const decoder = new RecordingFrameDecoder();
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
  const header = Buffer.alloc(4); header.writeUInt32BE(jpeg.length);
  const packet = Buffer.concat([header, jpeg]);
  assert.deepEqual(decoder.push(packet.subarray(0, 2)), []);
  assert.deepEqual(decoder.push(packet.subarray(2, 7)), []);
  assert.deepEqual(decoder.push(Buffer.concat([packet.subarray(7), packet])), [jpeg, jpeg]);
  for (const length of [0, 3, 8 * 1024 * 1024 + 1]) {
    const invalid = Buffer.alloc(4); invalid.writeUInt32BE(length);
    assert.throws(() => new RecordingFrameDecoder().push(invalid), /帧/);
  }
  const invalid = Buffer.from(packet); invalid[4] = 0;
  assert.throws(() => new RecordingFrameDecoder().push(invalid), /帧/);
});

test('cursor-free native capture explicitly requests hidden cursor and never silently uses legacy capture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-hidden-cursor-')), binary = join(root, 'capture');
  await writeFile(binary, `#!/usr/bin/env node
if (process.argv[4] !== 'hidden') { process.stderr.write('Cursor must be hidden'); process.exit(9); }
process.stdout.write(Buffer.from([0,0,0,4,255,216,255,217]));
process.stdin.on('data', () => process.exit(0));
`, { mode: 0o755 });
  const capture = new RecordingScreen(process.execPath, [binary]);
  try { await capture.start('123', 30, () => {}, error => assert.fail(error.message), true); await capture.stop(); }
  finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('coalesced large packets and one-byte chunks retain complete frames without a growing concatenation buffer', () => {
  const jpeg = Buffer.alloc(5 * 1024 * 1024, 7); jpeg.writeUInt16BE(0xffd8); jpeg.writeUInt16BE(0xffd9, jpeg.length - 2);
  const header = Buffer.alloc(4); header.writeUInt32BE(jpeg.length);
  assert.deepEqual(new RecordingFrameDecoder().push(Buffer.concat([header, jpeg, header, jpeg])), [jpeg, jpeg]);
  const tiny = Buffer.from([0, 0, 0, 6, 255, 216, 1, 2, 255, 217]);
  const decoder = new RecordingFrameDecoder();
  const frames = [...tiny].flatMap(byte => decoder.push(Buffer.from([byte])));
  assert.deepEqual(frames, [tiny.subarray(4)]);
});

test('concurrent stop calls both await subprocess exit and refuse frame requests while stopping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-concurrent-')), binary = join(root, 'capture.mjs');
  await writeFile(binary, `
process.stdout.write(Buffer.from([0,0,0,4,255,216,255,217]));
process.stdin.on('data', () => setTimeout(() => process.exit(0), 150));
`);
  const capture = new RecordingScreen(process.execPath, [binary]);
  try {
    await capture.start('123', 30, () => {}, error => assert.fail(error.message));
    let done = false;
    const first = capture.stop().then(() => { done = true; });
    assert.throws(() => capture.next(), /已结束/);
    await capture.stop();
    assert.equal(done, true);
    await first;
    await capture.start('123', 30, () => {}, error => assert.fail(error.message)); await capture.stop();
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('a corrupt frame reports one failure, stops delivering samples and terminates the helper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-corrupt-')), binary = join(root, 'capture.mjs');
  await writeFile(binary, `
const valid = Buffer.from([0,0,0,4,255,216,255,217]);
process.stdout.write(valid); process.stdin.resume();
setTimeout(() => process.stdout.write(Buffer.from([0,0,0,4,0,0,0,0])), 100);
setInterval(() => process.stdout.write(valid), 200);
`);
  const capture = new RecordingScreen(process.execPath, [binary]);
  let frames = 0, failures = 0, resolveFailure!: () => void;
  const failed = new Promise<void>(resolve => { resolveFailure = resolve; });
  try {
    await capture.start('123', 30, () => { frames++; }, () => { failures++; resolveFailure(); });
    await failed; await capture.stop();
    assert.equal(frames, 1); assert.equal(failures, 1);
    assert.throws(() => capture.next(), /已结束/);
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('stopping startup settles the pending start promise without a late frame or failure callback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-pending-')), binary = join(root, 'capture.mjs');
  await writeFile(binary, `process.stdin.resume(); process.stdin.on('data', () => process.exit(0));`);
  const capture = new RecordingScreen(process.execPath, [binary]);
  try {
    const started = capture.start('123', 30, () => assert.fail('unexpected frame'), () => assert.fail('unexpected failure'));
    await Promise.all([assert.rejects(started, /取消/), capture.stop(), capture.stop()]);
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});

test('stopping from a frame callback does not deliver another coalesced sample', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-coalesced-stop-')), binary = join(root, 'capture.mjs');
  await writeFile(binary, `
const packet = Buffer.from([0,0,0,4,255,216,255,217]);
process.stdout.write(Buffer.concat([packet, packet]));
process.stdin.on('data', () => process.exit(0));
`);
  const capture = new RecordingScreen(process.execPath, [binary]);
  let frames = 0, stopped: Promise<void> | undefined;
  try {
    await assert.rejects(capture.start('123', 30, () => { frames++; stopped = capture.stop(); }, error => assert.fail(error.message)), /取消/);
    await stopped;
    assert.equal(frames, 1);
  } finally { await capture.stop(); await rm(root, { recursive: true, force: true }); }
});
