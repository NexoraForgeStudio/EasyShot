import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function openInbox(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByRole('tab', { name: '收件箱', exact: true }).click();
  return dialog.getByRole('tabpanel');
}

async function pngDataUrl(page: Page, color: string): Promise<string> {
  return page.evaluate(color => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
    const context = canvas.getContext('2d')!;
    context.fillStyle = color; context.fillRect(0, 0, 64, 48);
    return canvas.toDataURL('image/png');
  }, color);
}

test('inbox settings save folder and clipboard choices, then import new images without touching source files', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-'));
  const watched = await mkdtemp(join(tmpdir(), 'easyshot-watched-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const panel = await openInbox(page);
    await expect(panel.getByRole('button', { name: '保存收件箱设置', exact: true })).toBeEnabled();
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, watched);
    await panel.getByRole('button', { name: '添加文件夹', exact: true }).click();
    await expect(panel.getByText(watched, { exact: true })).toBeVisible();
    await panel.getByLabel('监听剪贴板图片', { exact: true }).check();
    await panel.getByRole('button', { name: '保存收件箱设置', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await page.screenshot({ path: info.outputPath('inbox-settings.png') });
    const preferences = await page.evaluate(() => window.easyshot.inboxPreferences());
    expect(preferences.ok && preferences.value).toMatchObject({ clipboard: true, folders: [watched], systemCapture: false });

    const initial = await page.evaluate(() => window.easyshot.history());
    const startCount = initial.ok ? initial.value.length : 0;
    const file = join(watched, 'from-folder.png');
    await writeFile(file, Buffer.from((await pngDataUrl(page, '#3478d4')).split(',')[1]!, 'base64'));
    await expect(page.locator('.history-item')).toHaveCount(startCount + 1, { timeout: 10000 });
    await expect.poll(async () => (await stat(file)).isFile()).toBe(true);

    const clipboardImage = await pngDataUrl(page, '#ed5b45');
    await app.evaluate(async ({ clipboard, nativeImage, ClipboardItem }, dataUrl) => {
      const png = nativeImage.createFromDataURL(dataUrl).toPNG();
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    }, clipboardImage);
    await expect(page.locator('.history-item')).toHaveCount(startCount + 2, { timeout: 10000 });

    const ownCopy = await pngDataUrl(page, '#087f72');
    const copied = await page.evaluate(dataUrl => window.easyshot.copyImage(dataUrl), ownCopy);
    expect(copied.ok).toBe(true);
    await page.waitForTimeout(3500);
    await expect(page.locator('.history-item')).toHaveCount(startCount + 2);

    await panel.getByRole('button', { name: `移除文件夹 ${watched}`, exact: true }).click();
    await panel.getByRole('button', { name: '保存收件箱设置', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    const after = await page.evaluate(() => window.easyshot.inboxPreferences());
    expect(after.ok && after.value.folders).toEqual([]);
    const stored = JSON.parse(await readFile(join(root, 'inbox.json'), 'utf8'));
    expect(stored.preferences).toMatchObject({ clipboard: true, folders: [], systemCapture: false });
    await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '关闭设置', exact: true }).click();
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    await rm(root, { recursive: true, force: true });
    await rm(watched, { recursive: true, force: true });
  }
});
