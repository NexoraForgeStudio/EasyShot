import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { matchNativeDisplay, nativeHelperPath } from '../electron/native-platform.ts';
import { ScrollInput } from '../electron/scroll-input.ts';

async function command(arg: string) {
  const { stdout } = await promisify(execFile)(nativeHelperPath(resolve('vendor'), false, 'input'), [arg], { windowsHide: true, timeout: 5000 });
  return JSON.parse(stdout);
}

test('Windows roles share the Windows executable and never resolve a macOS helper', () => {
  for (const role of ['input', 'desktop', 'recording-screen'] as const) {
    assert.equal(nativeHelperPath('resources', true, role, 'win32', 'x64'), nativeHelperPath('resources', true, 'input', 'win32', 'x64'));
    assert.match(nativeHelperPath('vendor', false, role, 'win32', 'arm64'), /win32-arm64[\\/]easyshot-win\.exe$/);
  }
  assert.match(nativeHelperPath('vendor', false, 'ocr', 'win32', 'x64'), /win32-x64[\\/]easyshot-ocr\.exe$/);
  assert.match(nativeHelperPath('vendor', false, 'input', 'darwin', 'arm64'), /darwin-arm64[\\/]easyshot-input$/);
});

test('Windows input self-test does not capture typed text or install ongoing monitoring', { skip: process.platform !== 'win32' }, async () => {
  const value = await command('--self-test');
  assert.equal(value.plain, null);
  assert.equal(value.shiftOnly, null);
  assert.equal(value.unknown, null);
  assert.equal(value.shortcut, 'Ctrl+Shift+9');
  assert.equal(value.superIsCmd, true);
  assert.equal(value.zoomLabel, true);
});

test('Windows native window-title self-test preserves Chinese and emoji without showing or focusing a window', { skip: process.platform !== 'win32' }, async () => {
  const value = await command('--window-self-test');
  assert.deepEqual(value, { valid: true, title: 'EasyShot 窗口标题测试 🖼' });
});

test('Windows scrolling self-test checks bounded geometry without scrolling the desktop', { skip: process.platform !== 'win32' }, async () => {
  const value = await command('--scroll-self-test');
  assert.equal(value.valid, true);
  assert.equal(value.invalid, false);
  assert.equal(value.outside, false);
  assert.equal(value.centreInsideWindow, true);
  for (const key of ['wheelDeltaClampsLow', 'wheelDeltaClampsHigh', 'wheelDeltaNominal']) {
    assert.ok(value[key] >= 120 && value[key] <= 1440);
  }
});

test('Windows display and window enumeration yields physical geometry without focusing or capturing windows', { skip: process.platform !== 'win32' }, async () => {
  const displays = await command('--capture-displays');
  assert.ok(displays.length > 0);
  for (const display of displays) {
    assert.match(display.id, /^\d{1,20}$/);
    assert.ok(display.bounds.width > 0 && display.bounds.height > 0);
    assert.equal(matchNativeDisplay(displays, display.bounds), display.id);
  }
  const input = new ScrollInput(nativeHelperPath(resolve('vendor'), false, 'input'));
  const windows = await input.windows();
  assert.ok(Array.isArray(windows));
  assert.equal(new Set(windows.map(window => window.id)).size, windows.length);
});
