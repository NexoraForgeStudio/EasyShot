import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { nativeHelperPath } from '../electron/native-platform.ts';
import { resolve } from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScrollInput } from '../electron/scroll-input.ts';
import type { CaptureWindow, Rect } from '../src/shared/model.ts';

async function controller() {
  const path = new URL('../electron/scroll-input.ts', import.meta.url);
  assert.ok(existsSync(path), 'native scroll process controller is not implemented');
  const { ScrollInput } = await import(path.href);
  const binary = fileURLToPath(new URL('./fixtures/scroll-helper.mjs', import.meta.url));
  return new ScrollInput(process.execPath, rect => rect, [binary]) as {
    bounds(id: string): Promise<Rect>;
    windows(): Promise<CaptureWindow[]>;
    start(id: string, region: Rect): Promise<void>;
    step(): Promise<void>;
    stop(): Promise<void>;
  };
}
const region = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };

test('scroll startup rejects invalid IDs and out-of-window regions before posting any native input', async () => {
  const input = new ScrollInput('missing-native-helper');
  for (const id of ['0', '01', '-1', '18446744073709551616', '123;exit']) {
    await assert.rejects(input.start(id, region), /无效/);
  }
  for (const invalid of [null, { ...region, x: -.1 }, { ...region, width: 0 },
    { ...region, x: .5 }, { ...region, y: Infinity }, { ...region, height: NaN }]) {
    await assert.rejects(input.start('1', invalid as Rect), /选区/);
  }
});

test('concurrent scroll stops wait for native exit and refuse restart or wheel requests during cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-shutdown-')), binary = join(root, 'helper.mjs'), marker = join(root, 'stopped');
  await writeFile(binary, `
import { writeFileSync } from 'node:fs';
console.log('{"type":"ready"}'); process.stdin.setEncoding('utf8');
process.stdin.on('data', value => {
  if (value !== 'stop\\n') process.exit(9);
  setTimeout(() => { writeFileSync(${JSON.stringify(marker)}, 'stopped'); process.exit(0); }, 250);
});`);
  const input = new ScrollInput(process.execPath, rect => rect, [binary]);
  try {
    await input.start('1', region);
    const first = input.stop(), second = input.stop();
    await assert.rejects(input.start('1', region), /正在停止/);
    await assert.rejects(input.step(), /未开启|正在停止/);
    await Promise.all([first, second]);
    assert.equal(await readFile(marker, 'utf8'), 'stopped');
    await input.start('1', region); await input.stop();
  } finally { await input.stop(); await rm(root, { recursive: true, force: true }); }
});

test('scroll step failure shuts down the helper before exposing a restartable controller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-failure-')), binary = join(root, 'helper.mjs');
  await writeFile(binary, `
console.log('{"type":"ready"}'); process.stdin.setEncoding('utf8');
process.stdin.on('data', value => {
  if (value === 'step\\n') console.log('{"type":"error","error":"目标窗口已移动"}');
  if (value === 'stop\\n') setTimeout(() => process.exit(0), 100);
});`);
  const input = new ScrollInput(process.execPath, rect => rect, [binary]);
  try {
    await input.start('1', region); await assert.rejects(input.step(), /已移动/);
    await assert.rejects(input.step(), /未开启/);
    await input.start('1', region); await input.stop();
  } finally { await input.stop(); await rm(root, { recursive: true, force: true }); }
});

test('scroll shutdown errors are not reported as successful pointer restoration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-exit-')), binary = join(root, 'helper.mjs');
  await writeFile(binary, `console.log('{"type":"ready"}'); process.stdin.on('data', () => {process.stderr.write('restore failed');process.exit(7);});`);
  const input = new ScrollInput(process.execPath, rect => rect, [binary]);
  try { await input.start('1', region); await assert.rejects(input.stop(), /停止失败.*restore failed/); }
  finally { await input.stop(); await rm(root, { recursive: true, force: true }); }
});

test('scroll controller bounds unterminated messages and stops malformed startup before any step', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-protocol-')), binary = join(root, 'helper.mjs');
  await writeFile(binary, `process.stdout.write('x'.repeat(2001));process.stdin.on('data',()=>process.exit(0));`);
  const input = new ScrollInput(process.execPath, rect => rect, [binary]);
  try { await assert.rejects(input.start('1', region), /消息过长/); await assert.rejects(input.step(), /未开启/); }
  finally { await input.stop(); await rm(root, { recursive: true, force: true }); }
});

test('scroll retains the primary guard error and also surfaces failed native cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-cleanup-failure-')), binary = join(root, 'helper.mjs');
  await writeFile(binary, `
console.log('{"type":"ready"}'); process.stdin.setEncoding('utf8');
process.stdin.on('data', command => {
  if (command === 'step\\n') console.log('{"type":"error","error":"目标窗口已移动"}');
  if (command === 'stop\\n') { process.stderr.write('pointer restore failed'); process.exit(7); }
});`);
  const input = new ScrollInput(process.execPath, rect => rect, [binary]);
  try { await input.start('1', region); await assert.rejects(input.step(), /已移动[\s\S]*停止失败[\s\S]*pointer restore failed/); }
  finally { await input.stop(); await rm(root, { recursive: true, force: true }); }
});

test('capture window enumeration returns bounded global geometry without starting an event monitor', async () => {
  const input = await controller();
  assert.equal(typeof input.windows, 'function', 'capture window enumeration is missing');
  assert.deepEqual(await input.windows(), [{ id: '42', name: 'Fixture', bounds: { x: -300, y: -20, width: 200, height: 100 } }]);
});

test('scroll geometry is read without starting a monitor or posting events', async () => {
  const input = await controller();
  assert.equal(typeof input.bounds, 'function', 'native window geometry query is missing');
  assert.deepEqual(await input.bounds('1'), { x: -500, y: 20, width: 700, height: 600 });
});

test('scroll helper rejects permission denial and can then restart and acknowledge steps', async () => {
  const input = await controller();
  try {
    await assert.rejects(input.start('2', region), /permission denied/);
    await input.start('1', region);
    await input.step();
    await input.step();
    await assert.rejects(input.start('1', region), /已经|进行/);
  } finally { await input.stop(); }
});
test('stopping pending native startup and pending scrolling settles their promises', async () => {
  const input = await controller();
  const pending = input.start('3', region);
  await Promise.all([assert.rejects(pending, /取消|停止/), input.stop()]);
  await input.start('4', region);
  const step = input.step();
  await Promise.all([assert.rejects(step, /取消|停止/), input.stop()]);
});
test('native scroll self-test validates bounds without requesting or posting events', () => {
  const binary = nativeHelperPath(resolve('vendor'), false, 'input');
  const result = JSON.parse(execFileSync(binary, ['--scroll-self-test'], { encoding: 'utf8' }));
  const expected = process.platform === 'win32'
    ? { invalid: false, outside: false, valid: true, centreInsideWindow: true }
    : { invalid: false, outside: false, valid: true, covered: false, transparent: true };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(result[key], value, key);
  }
});
test('native foreground guard uses actual hit ownership, not a transparent full-screen Dock rectangle', { skip: process.platform !== 'darwin' }, () => {
  const binary = nativeHelperPath(resolve('vendor'), false, 'input');
  const result = JSON.parse(execFileSync(binary, ['--scroll-self-test'], { encoding: 'utf8' }));
  assert.equal(result.noninteractiveOverlay, true, 'Dock geometry must not override the actual input target');
  assert.equal(result.interactiveOverlay, true, 'an overlay that really receives input must block the target');
  assert.equal(result.sameAppOverlay, true, 'a different window of the same application must still block the target');
  assert.equal(result.missingHit, true, 'missing hit-test authority must fail closed');
});
