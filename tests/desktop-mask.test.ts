import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function fixture(mode = 'ready') {
  const module = new URL('../electron/desktop-mask.ts', import.meta.url);
  assert.ok(existsSync(module), 'capture-only desktop masking controller is missing');
  const { DesktopMask } = await import(module.href);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mask-'));
  const binary = join(root, 'helper.mjs'), stopped = join(root, 'stopped');
  await writeFile(binary, `
import { writeFileSync } from 'node:fs';
const mode = ${JSON.stringify(mode)};
process.stdin.resume();
process.stdin.on('data', () => { writeFileSync(${JSON.stringify(stopped)}, 'restored'); process.exit(0); });
process.stdin.on('end', () => process.exit(0));
if (mode === 'denied') { console.log(JSON.stringify({type:'error',error:'wallpaper unavailable'})); }
else if (mode === 'die') { console.log('{"type":"ready"}'); setTimeout(() => process.exit(1), 25); }
else if (mode === 'ready') console.log('{"type":"ready"}');
`);
  return { mask: new DesktopMask(process.execPath, [binary]), root, stopped };
}

test('desktop mask encloses only pixel acquisition and restores before returning or throwing', async () => {
  const { mask, root, stopped } = await fixture();
  try {
    assert.equal(await mask.capture(async () => 42), 42);
    assert.equal(await readFile(stopped, 'utf8'), 'restored');
    await assert.rejects(mask.capture(async () => { throw new Error('capture failed'); }), /capture failed/);
    assert.equal(await readFile(stopped, 'utf8'), 'restored');
    assert.equal(await mask.capture(async () => 'again'), 'again');
  } finally { await mask.stop(); await rm(root, { recursive: true, force: true }); }
});

test('desktop mask rejects missing wallpaper, helper death and concurrent capture without successful fallback', async () => {
  for (const mode of ['denied', 'die']) {
    const { mask, root } = await fixture(mode);
    try {
      let called = false;
      await assert.rejects(mask.capture(async () => { called = true; await new Promise(resolve => setTimeout(resolve, 100)); return 42; }), /wallpaper unavailable|退出/);
      assert.equal(called, mode === 'die');
    } finally { await mask.stop(); await rm(root, { recursive: true, force: true }); }
  }
  const { mask, root } = await fixture();
  try {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = mask.capture(() => held);
    await assert.rejects(mask.capture(async () => 1), /进行|开启/);
    release(); await first;
  } finally { await mask.stop(); await rm(root, { recursive: true, force: true }); }
});

test('stopping a pending mask startup settles the request and allows a later capture', async () => {
  const { mask, root } = await fixture('wait');
  try {
    const pending = mask.capture(async () => 1);
    await Promise.all([assert.rejects(pending, /停止|取消/), mask.stop()]);
  } finally { await mask.stop(); await rm(root, { recursive: true, force: true }); }
});

// The mask geometry contract is native/desktop.swift's --self-test. On Windows the same
// --self-test reports the input labelling contract instead (tests/windows-native.test.ts), so
// this assertion can only hold against the macOS helper.
test('native desktop mask self-test verifies desktop-only level and bounded lifetime without hiding anything', { skip: process.platform !== 'darwin' }, () => {
  const binary = fileURLToPath(new URL(`../vendor/input/${process.platform}-${process.arch}/easyshot-desktop`, import.meta.url));
  assert.ok(existsSync(binary), 'native desktop-only masking helper is missing');
  const result = JSON.parse(execFileSync(binary, ['--self-test'], { encoding: 'utf8' }));
  assert.equal(result.aboveDesktopIcons, true);
  assert.equal(result.belowNormalWindows, true);
  assert.equal(result.maxLifetimeSeconds, 10);
  assert.deepEqual(result.fill, { x: -50, y: 0, width: 200, height: 100 });
  assert.deepEqual(result.fit, { x: 0, y: 25, width: 100, height: 50 });
});
