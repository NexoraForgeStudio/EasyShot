import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

test('screen permission settings opens only the fixed macOS privacy page', async () => {
  const path = new URL('../electron/screen-permission.ts', import.meta.url);
  assert.ok(existsSync(path), 'screen permission settings action must exist');
  const { openScreenPermissionSettings } = await import(path.href);
  const urls: string[] = [];
  await openScreenPermissionSettings('darwin', async (url: string) => { urls.push(url); });
  assert.deepEqual(urls, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']);
  for (const platform of ['win32', 'linux']) {
    await assert.rejects(openScreenPermissionSettings(platform, async (url: string) => { urls.push(url); }), /仅支持 macOS/);
  }
  assert.equal(urls.length, 1);
});

test('failure to open system settings is surfaced to the caller', async () => {
  const path = new URL('../electron/screen-permission.ts', import.meta.url);
  assert.ok(existsSync(path), 'screen permission settings action must exist');
  const { openScreenPermissionSettings } = await import(path.href);
  await assert.rejects(openScreenPermissionSettings('darwin', async () => { throw new Error('settings launch failed'); }), /settings launch failed/);
});

test('media permission settings only open the requested fixed microphone or camera pane', async () => {
  const permissions = await import('../electron/screen-permission.ts');
  assert.equal(typeof permissions.openMediaPermissionSettings, 'function');
  const urls: string[] = [];
  for (const permission of ['microphone', 'camera']) {
    await permissions.openMediaPermissionSettings('darwin', permission, async (url: string) => { urls.push(url); });
  }
  assert.deepEqual(urls, [
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  ]);
  for (const permission of ['screen', 'https://example.com', null, 7]) {
    await assert.rejects(permissions.openMediaPermissionSettings('darwin', permission, async () => { throw new Error('must not launch'); }), /无效/);
  }
  for (const platform of ['linux']) {
    await assert.rejects(permissions.openMediaPermissionSettings(platform, 'microphone', async () => { throw new Error('must not launch'); }), /仅支持 macOS/);
  }
  await assert.rejects(permissions.openMediaPermissionSettings('darwin', 'camera', async () => { throw new Error('settings launch failed'); }), /settings launch failed/);
});

test('Windows media settings use fixed privacy pages and surface launch errors', async () => {
  const { openMediaPermissionSettings } = await import('../electron/screen-permission.ts');
  const urls: string[] = [];
  await openMediaPermissionSettings('win32', 'microphone', async url => { urls.push(url); });
  await openMediaPermissionSettings('win32', 'camera', async url => { urls.push(url); });
  assert.deepEqual(urls, ['ms-settings:privacy-microphone', 'ms-settings:privacy-webcam']);
  await assert.rejects(openMediaPermissionSettings('win32', 'https://example.com', async () => {}), /无效/);
  await assert.rejects(openMediaPermissionSettings('win32', 'camera', async () => { throw new Error('settings launch failed'); }), /settings launch failed/);
});

test('input monitoring settings open only the fixed macOS pane and surface navigation failures', async () => {
  const permissions = await import('../electron/screen-permission.ts');
  assert.equal(typeof permissions.openInputPermissionSettings, 'function');
  const urls: string[] = [];
  await permissions.openInputPermissionSettings('darwin', async (url: string) => { urls.push(url); });
  assert.deepEqual(urls, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent']);
  for (const platform of ['win32', 'linux']) {
    await assert.rejects(permissions.openInputPermissionSettings(platform, async () => { throw new Error('must not launch'); }), /仅支持 macOS/);
  }
  await assert.rejects(permissions.openInputPermissionSettings('darwin', async () => { throw new Error('settings launch failed'); }), /settings launch failed/);
});

test('window activation authorization opens only the fixed Accessibility pane', async () => {
  const permissions = await import('../electron/screen-permission.ts');
  assert.equal(typeof permissions.openAccessibilityPermissionSettings, 'function');
  const urls: string[] = [];
  await permissions.openAccessibilityPermissionSettings('darwin', async (url: string) => { urls.push(url); });
  assert.deepEqual(urls, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']);
  await assert.rejects(permissions.openAccessibilityPermissionSettings('linux', async () => {}), /仅支持 macOS/);
  await assert.rejects(permissions.openAccessibilityPermissionSettings('darwin', async () => { throw new Error('settings launch failed'); }), /settings launch failed/);
});
