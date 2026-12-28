import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { nativeHelperPath } from '../electron/native-platform.ts';
import { captureScreenPreview, RecordingScreen } from '../electron/recording-screen.ts';

test('single-monitor selection preview reads one synthetic frame and awaits clean shutdown', { skip: process.platform !== 'win32' }, async () => {
  const binary = nativeHelperPath(resolve('vendor'), false, 'recording-screen');
  for (let attempt = 0; attempt < 2; attempt++) {
    const bytes = Buffer.from(await captureScreenPreview(binary, '123', ['--screen-test-stream']));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
  }
  await assert.rejects(captureScreenPreview(binary, '18446744073709551615'), /显示器已断开|无法启动/);
});

test('Windows synthetic screen self-test verifies GDI lifetime, JPEG encoding and cursor hotspots without capture', { skip: process.platform !== 'win32' }, async () => {
  const { stdout } = await promisify(execFile)(nativeHelperPath(resolve('vendor'), false, 'recording-screen'), ['--screen-self-test'], { timeout: 15000, windowsHide: true });
  const value = JSON.parse(stdout);
  assert.equal(value.valid, true);
  assert.equal(value.width, 96); assert.equal(value.height, 64);
  assert.equal(value.gdiBefore, value.gdiAfter);
  assert.equal(value.cursorHotspot, true);
  const jpeg = Buffer.from(value.jpeg, 'base64');
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
  assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9);
});

test('the real Windows helper synthetic stream obeys frame requests and clean restart without desktop reads', { skip: process.platform !== 'win32' }, async () => {
  const capture = new RecordingScreen(nativeHelperPath(resolve('vendor'), false, 'recording-screen'), ['--screen-test-stream']);
  const frames: Uint8Array[] = [], errors: Error[] = [];
  let notify = () => {};
  try {
    await capture.start('123', 30, bytes => { frames.push(bytes); notify(); }, error => errors.push(error), true);
    assert.equal(frames.length, 1);
    await new Promise<void>(resolve => { notify = resolve; capture.next(); });
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[0], frames[1]);
    await Promise.all([capture.stop(), capture.stop()]);
    await capture.start('123', 60, () => {}, error => errors.push(error)); await capture.stop();
    assert.deepEqual(errors, []);
  } finally { await capture.stop(); }
});

test('a missing monitor fails before any Windows screen frame is emitted', { skip: process.platform !== 'win32' }, async () => {
  const capture = new RecordingScreen(nativeHelperPath(resolve('vendor'), false, 'recording-screen'));
  try {
    await assert.rejects(capture.start('18446744073709551615', 30, () => assert.fail('unexpected frame'), () => assert.fail('unexpected callback')), /显示器已断开|无法启动/);
  } finally { await capture.stop(); }
});
