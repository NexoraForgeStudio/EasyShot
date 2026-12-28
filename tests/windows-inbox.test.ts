import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { nativeHelperPath } from '../electron/native-platform.ts';
import { parseWindowsScreenshotFolder, windowsScreenshotFolder } from '../electron/windows-screenshot-folder.ts';
import { acceptsInboxFile } from '../src/shared/inbox.ts';

test('Windows screenshot folder validation preserves Unicode, spaces and redirected UNC paths', () => {
  assert.equal(parseWindowsScreenshotFolder({ path: 'D:\\照片\\屏幕截图' }), 'D:\\照片\\屏幕截图');
  assert.equal(parseWindowsScreenshotFolder({ path: 'C:/Users/me/OneDrive/Pictures/Screenshots' }), 'C:\\Users\\me\\OneDrive\\Pictures\\Screenshots');
  assert.equal(parseWindowsScreenshotFolder({ path: '\\\\server\\photos\\Screenshots' }), '\\\\server\\photos\\Screenshots');
  for (const value of [null, {}, { error: 'not found' }, { path: 'Screenshots' }, { path: 'C:shots' },
    { path: '\\shots' }, { path: 'C:\\' }, { path: '\\\\server\\share\\' }, { path: 'C:\\a\0b' },
    { path: '\\\\?\\C:\\Pictures\\Screenshots' }, { path: '\\\\.\\pipe\\test' }, { path: 'C:\\a\nb' }]) {
    assert.throws(() => parseWindowsScreenshotFolder(value), /目录无效/);
  }
});

test('system screenshot folders use image intake rules without depending on filename or macOS metadata', () => {
  for (const name of ['截图 (1).png', 'Screenshot 2026-11-03 160000.png', 'renamed.JPG']) {
    assert.equal(acceptsInboxFile('system', name, false), true);
  }
  assert.equal(acceptsInboxFile('system', 'recording.mp4', true), false);
  assert.equal(acceptsInboxFile('desktop', 'Screenshot.png', false), false);
});

test('missing native helper is surfaced as a recoverable folder-lookup error', async () => {
  await assert.rejects(windowsScreenshotFolder(resolve('vendor/input/easyshot-nonexistent-helper')), /无法读取 Windows 系统截图目录/);
});

test('Windows native Known Folder lookup is read-only and matches the Electron resolver', { skip: process.platform !== 'win32' }, async () => {
  const binary = nativeHelperPath(resolve('vendor'), false, 'desktop');
  const { stdout } = await promisify(execFile)(binary, ['--screenshot-folder'], { windowsHide: true, timeout: 5000 });
  const value = JSON.parse(stdout);
  assert.equal(typeof value.exists, 'boolean');
  assert.equal(await windowsScreenshotFolder(binary), parseWindowsScreenshotFolder(value));
});
