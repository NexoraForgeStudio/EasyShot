import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseAppearance, closeSettings } from './annotation-fixture';

async function openPermissions(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByRole('tab', { name: '权限', exact: true }).click();
  return dialog;
}

test('the permissions tab reports every grant, routes to its pane and re-reads on demand', async ({}, info) => {
  test.skip(process.platform !== 'darwin', 'macOS privacy panes only');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-permissions-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.evaluate(({ systemPreferences, shell }) => {
      systemPreferences.getMediaAccessStatus = media => media === 'screen' ? 'granted' : media === 'microphone' ? 'denied' : 'not-determined';
      systemPreferences.isTrustedAccessibilityClient = () => false;
      (globalThis as { opened?: string }).opened = undefined;
      shell.openExternal = async url => { (globalThis as { opened?: string }).opened = url; };
    });
    const page = await app.firstWindow();
    const dialog = await openPermissions(page);
    const rows = dialog.locator('.permission-row');
    await expect(rows).toHaveCount(6);
    for (const [index, label] of ['屏幕录制', '存储位置', '麦克风', '摄像头', '辅助功能', '输入监控'].entries()) {
      await expect(rows.nth(index).locator('.permission-copy strong')).toContainText(label);
    }
    // The macOS panes are stubbed above; the data folder is the real macOS answer for a temp home.
    await expect(rows.nth(0)).toContainText('已授权');
    await expect(rows.nth(1)).toContainText('已授权');
    await expect(rows.nth(2)).toContainText('未授权');
    await expect(rows.nth(3)).toContainText('尚未请求');
    await expect(rows.nth(4)).toContainText(/已授权|未授权/);
    await page.screenshot({ path: info.outputPath('permissions.png') });

    await rows.nth(2).getByRole('button', { name: '打开麦克风设置' }).click();
    expect(await app.evaluate(() => (globalThis as { opened?: string }).opened))
      .toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');

    // A grant made in System Settings has to show up without reopening the window.
    await app.evaluate(({ systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
    });
    await dialog.getByRole('button', { name: '刷新状态', exact: true }).click();
    await expect(rows.nth(2)).toContainText('已授权');
    await expect(rows.nth(3)).toContainText('已授权');

    await closeSettings(dialog);
    await chooseAppearance(page, 'dark');
    const dark = await openPermissions(page);
    await expect(dark.locator('.permission-row')).toHaveCount(6);
    await expect(dark.locator('.permission-row').first()).toContainText('已授权');
    await page.screenshot({ path: info.outputPath('permissions-dark.png') });
    await closeSettings(dark);
    await chooseAppearance(page, 'light');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
