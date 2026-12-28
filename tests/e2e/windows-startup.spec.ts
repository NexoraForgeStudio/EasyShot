import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Windows redesigned app starts and imports an image without desktop capture', async () => {
  test.skip(process.platform !== 'win32', 'Windows host smoke test');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-startup-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 160; canvas.height = 100;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#3399ff'; context.fillRect(0, 0, 160, 100);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const input = join(root, 'windows-smoke.png');
    await writeFile(input, Buffer.from(png, 'base64'));
    await app.evaluate(({ dialog }, input) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
    }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    await expect(page.getByTestId('image-dimensions')).toHaveText('160 × 100 px');
    expect(await page.evaluate(() => typeof window.easyshot)).toBe('object');
    expect(await page.evaluate(() => 'require' in window)).toBe(false);
    const permissions = await page.evaluate(() => window.easyshot.permissionReport());
    expect(permissions.ok).toBe(true);
    if (permissions.ok) {
      for (const kind of ['screen', 'microphone', 'camera']) {
        expect(permissions.value.find(entry => entry.kind === kind)?.status).not.toBe('unsupported');
      }
      expect(permissions.value.find(entry => entry.kind === 'accessibility')?.status).toBe('unsupported');
    }
    const inboxStatus = await page.evaluate(() => window.easyshot.inboxSystemStatus());
    expect(inboxStatus.ok).toBe(true);
    if (inboxStatus.ok) {
      expect(inboxStatus.value.mode).toBe('windows-folder');
      expect(inboxStatus.value.supported).toBe(true);
      expect(inboxStatus.value.folder).toBeTruthy();
    }
    expect(errors).toEqual([]);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
