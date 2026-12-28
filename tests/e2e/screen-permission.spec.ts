import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRecorder, startCapture, stubDirectScroll } from './annotation-fixture';
import { pickSource, setDevice, useCameraOnly } from './recorder-fixture';

test('record toolbar permission failures stay inside the window and offer settings recovery', async ({}, info) => {
  test.skip(process.platform !== 'darwin', 'macOS privacy settings only');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-toolbar-permission-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.firstWindow();
    await app.evaluate(({ systemPreferences, shell }) => {
      systemPreferences.getMediaAccessStatus = () => 'denied';
      shell.openExternal = async url => {
        if (url !== 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture') throw new Error('unexpected settings URL');
      };
    });
    const opened = app.waitForEvent('window');
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('record-bar')!.click());
    const bar = await opened;
    await bar.getByRole('button', { name: '开始录制视频', exact: true }).click();
    const error = bar.getByRole('alert');
    await expect(error).toContainText('屏幕录制权限');
    await expect(error.getByRole('button', { name: '打开屏幕录制设置', exact: true })).toBeVisible();
    await error.getByRole('button', { name: '打开屏幕录制设置', exact: true }).click();
    await expect(error).toContainText('请手动允许');
    await expect.poll(() => error.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth;
    })).toBe(true);
    await expect(bar.getByRole('button', { name: '开始录制视频', exact: true })).toBeEnabled();
    await bar.screenshot({ path: info.outputPath('record-toolbar-permission.png'), omitBackground: true });
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('denied capture offers settings navigation, reports launch errors and keeps retry available', async ({}, info) => {
  test.skip(process.platform !== 'darwin', 'macOS privacy settings only');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-screen-permission-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.evaluate(({ systemPreferences, shell }) => {
      systemPreferences.getMediaAccessStatus = () => 'denied';
      shell.openExternal = async url => {
        if (url !== 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture') throw new Error('unexpected settings URL');
        throw new Error('settings launch failed');
      };
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建截图', exact: true }).click();
    const error = page.getByTestId('source-state');
    await expect(error).toContainText('屏幕录制权限');
    await page.screenshot({ path: info.outputPath('capture-permission.png'), animations: 'disabled' });
    await error.getByRole('button', { name: '打开屏幕录制设置' }).click();
    await expect(error).toContainText('settings launch failed');
    await app.evaluate(({ shell }) => {
      shell.openExternal = async url => {
        if (url !== 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture') throw new Error('unexpected settings URL');
      };
    });
    await error.getByRole('button', { name: '打开屏幕录制设置' }).click();
    await expect(error).toContainText('请手动允许');
    await expect(error).toContainText('重启');
    await expect(error).not.toContainText('settings launch failed');
    await expect(error.getByRole('button', { name: '重新检查', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '关闭来源选择' }).click();
    await page.getByRole('button', { name: '框选截图', exact: true }).click();
    await expect(page.getByRole('alert').getByRole('button', { name: '打开屏幕录制设置' })).toBeVisible();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('recording and scrolling source errors offer the same permission recovery action', async () => {
  test.skip(process.platform !== 'darwin', 'macOS privacy settings only');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-source-permission-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
    const page = await app.firstWindow();
    await openRecorder(page);
    await page.getByRole('button', { name: '从列表选择', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: '打开屏幕录制设置' })).toBeVisible();
    await page.keyboard.press('Escape');
    await stubDirectScroll(app);
    await startCapture(page, '滚动截图');
    await page.getByRole('button', { name: '更多来源', exact: true }).click();
    await page.getByRole('tab', { name: '窗口', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: '打开屏幕录制设置' })).toBeVisible();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('unrelated capture failures do not suggest a screen permission fix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-source-error-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.evaluate(({ systemPreferences, desktopCapturer }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => { throw new Error('source unavailable'); };
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建截图', exact: true }).click();
    await expect(page.getByTestId('source-state')).toContainText('source unavailable');
    await expect(page.getByRole('button', { name: /^打开(屏幕录制|麦克风|摄像头|输入监控)设置$/ })).toHaveCount(0);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const permission of ['microphone', 'camera'] as const) {
  test(`denied recording ${permission} offers the correct settings button with explicit failure and retry`, async () => {
    test.skip(process.platform !== 'darwin', 'macOS privacy settings only');
    const root = await mkdtemp(join(tmpdir(), 'easyshot-media-permission-'));
    const executablePath = process.env.EASYSHOT_TEST_EXECUTABLE;
    const app = await electron.launch({ executablePath, args: executablePath ? [] : [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    try {
      await app.evaluate(({ app }) => app.whenReady());
      if (executablePath) expect(await app.evaluate(({ app }) => app.getPath('exe'))).toBe(executablePath);
      await app.evaluate(({ systemPreferences, shell, desktopCapturer, nativeImage }, permission) => {
        systemPreferences.getMediaAccessStatus = () => 'granted';
        systemPreferences.askForMediaAccess = async kind => kind !== permission;
        desktopCapturer.getSources = async () => [{ id: 'screen:permission:0', name: 'Permission fixture', display_id: '1', appIcon: null, thumbnail: nativeImage.createEmpty() }];
        process.env.EASYSHOT_PERMISSION_OPEN_FAIL = '1';
        shell.openExternal = async url => {
          const expected = `x-apple.systempreferences:com.apple.preference.security?Privacy_${permission === 'microphone' ? 'Microphone' : 'Camera'}`;
          if (url !== expected) throw new Error(`unexpected settings URL: ${url}`);
          if (process.env.EASYSHOT_PERMISSION_OPEN_FAIL) throw new Error('settings launch failed');
          process.env.EASYSHOT_PERMISSION_OPENED = url;
        };
      }, permission);
      const page = await app.firstWindow();
      const before = await page.evaluate(async () => ({ recordings: await window.easyshot.recordings(), history: await window.easyshot.history() }));
      expect(before.recordings.ok && before.history.ok).toBe(true);
      await openRecorder(page);
      if (permission === 'camera') await useCameraOnly(page);
      else {
        await pickSource(page, 'Permission fixture');
        await setDevice(page, '麦克风', true);
      }
      await page.getByRole('button', { name: '开始录制', exact: true }).click();
      const error = page.locator('.feature-error').filter({ hasText: '录制启动失败' });
      const label = permission === 'microphone' ? '麦克风' : '摄像头';
      await expect(error).toContainText(`${label}权限被拒绝`);
      const button = error.getByRole('button', { name: `打开${label}设置`, exact: true });
      await expect(button).toBeVisible();
      await expect(error.getByRole('button', { name: '打开屏幕录制设置' })).toHaveCount(0);
      await button.click();
      await expect(error).toContainText('settings launch failed');
      await expect(button).toBeEnabled();
      await app.evaluate(() => { delete process.env.EASYSHOT_PERMISSION_OPEN_FAIL; });
      await button.click();
      await expect(error).toContainText('请手动允许');
      await expect(error).toContainText('重启应用');
      await expect(error).not.toContainText('settings launch failed');
      expect(await app.evaluate(() => process.env.EASYSHOT_PERMISSION_OPENED)).toContain(permission === 'microphone' ? 'Privacy_Microphone' : 'Privacy_Camera');
      await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeEnabled();
      const after = await page.evaluate(async () => ({ recordings: await window.easyshot.recordings(), history: await window.easyshot.history() }));
      expect(after).toEqual(before);
    } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
  });
}
