import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createWindowsWindowFrameWorker } from '../electron/windows-window-frames.ts';
import { nativeHelperPath } from '../electron/native-platform.ts';
import { validateWindowPixelFrame } from '../electron/window-frames.ts';
import type { WindowFrameTarget } from '../electron/window-frames.ts';

const target: WindowFrameTarget = { bounds: { x: 0, y: 0, width: 96, height: 64 }, physical: { x: 0, y: 0, width: 96, height: 64 }, displays: 'fixture' };
const binary = process.platform === 'win32' ? nativeHelperPath(resolve('vendor'), false, 'desktop') : '';
async function syntheticPng() {
  const value = JSON.parse((await promisify(execFile)(binary, ['--window-frame-self-test'], { timeout: 10000, windowsHide: true })).stdout);
  return { ...value, bytes: Buffer.from(value.png, 'base64') };
}
// The stream reader only inspects the signature and IHDR, so the framing contract can be exercised
// on any host without a Windows capture session.
function headerPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr,
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

test('native window PNG self-test encodes generated pixels without capture, focus or GPU acquisition', { skip: process.platform !== 'win32' }, async () => {
  const value = await syntheticPng();
  assert.equal(value.valid, true); assert.equal(value.width, 96); assert.equal(value.height, 64);
  validateWindowPixelFrame({ png: value.bytes, width: value.width, height: value.height });
});

test('native window stream answers every frame request from one open session, across chunk boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-window-native-protocol-')), script = join(root, 'helper.mjs');
  const bytes = headerPng(96, 64);
  await writeFile(script, `
if (process.argv.slice(2).join(',') !== '--window-stream,123') process.exit(9);
const png = Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64');
const send = () => {
  process.stdout.write('png 96 64 ' + png.length + '\\n');
  for (let at = 0; at < png.length; at += 7) process.stdout.write(png.subarray(at, at + 7));
};
let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', text => {
  buffered += text;
  for (let end; (end = buffered.indexOf('\\n')) >= 0;) {
    const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
    if (line === 'stop') process.exit(0);
    if (line !== 'frame') process.exit(9);
    send();
  }
});
`);
  const controller = new AbortController();
  const worker = await createWindowsWindowFrameWorker(process.execPath, 'window:123:0', target, controller.signal, [script]);
  try {
    const frame = await worker.frame(); assert.deepEqual(frame.png, bytes); assert.equal(frame.width, 96); assert.equal(frame.height, 64);
    const again = await worker.frame(); assert.deepEqual(again.png, bytes);
  } finally { await worker.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('a helper without the stream command still serves frames through the one-shot request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-window-native-fallback-')), script = join(root, 'helper.mjs'), log = join(root, 'calls');
  const bytes = headerPng(96, 64);
  await writeFile(script, `
import { appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, argv[0] + '\\n');
if (argv[0] === '--window-stream') { process.stdout.write('{"type":"error","error":"未知的辅助程序调用"}\\n'); process.exit(1); }
if (argv.join(',') !== '--window-frame,123') process.exit(9);
process.stdout.write(Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64'));
`);
  const controller = new AbortController();
  const worker = await createWindowsWindowFrameWorker(process.execPath, 'window:123:0', target, controller.signal, [script]);
  try {
    const frame = await worker.frame(); assert.deepEqual(frame.png, bytes);
    const again = await worker.frame(); assert.deepEqual(again.png, bytes);
    assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['--window-stream', '--window-frame', '--window-frame']);
  } finally { await worker.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('native window stream rejects invalid output and preserves UTF-8 capture failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-window-native-errors-')), script = join(root, 'helper.mjs');
  const controller = new AbortController();
  try {
    for (const code of ["process.stdout.write('not PNG\\n');", "process.stderr.write('目标窗口已关闭');process.exit(7);"]) {
      await writeFile(script, code);
      const worker = await createWindowsWindowFrameWorker(process.execPath, 'window:123:0', target, controller.signal, [script]);
      try { await assert.rejects(worker.frame(), /PNG|目标窗口已关闭/); }
      finally { await worker.dispose(); }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native window cancellation awaits process closure before declaring cleanup complete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-window-native-cancel-')), script = join(root, 'helper.mjs'), marker = join(root, 'pid');
  await writeFile(script, `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},100);`);
  const controller = new AbortController();
  const worker = await createWindowsWindowFrameWorker(process.execPath, 'window:123:0', target, controller.signal, [script]);
  const frame = worker.frame(); void frame.catch(() => {});
  try {
    let pid = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { pid = Number(await readFile(marker, 'utf8')); break; } catch { await new Promise(resolve => setTimeout(resolve, 20)); }
    }
    assert.ok(pid > 0);
    controller.abort();
    await Promise.all([assert.rejects(frame, /失败|取消/), worker.dispose(), worker.dispose()]);
    assert.throws(() => process.kill(pid, 0));
    await assert.rejects(worker.frame(), /取消/);
  } finally { await worker.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('invalid HWNDs fail before native window acquisition emits pixels', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(promisify(execFile)(binary, ['--window-frame', '18446744073709551615'], { windowsHide: true, timeout: 10000 }),
    (error: any) => error.stdout === '' && /目标窗口已关闭|无法读取/.test(error.stderr));
});
