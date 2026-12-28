import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import QRCode from 'qrcode';
import { setup, finish, revealInfoTip, openQrViewer, closeOcrViewer } from './annotation-fixture';
import { dragRegion } from './region-selection';

// The rail's Recognize QR code is hidden while a document is open, so the overlay is started from the same menu
// action the global shortcut fires; that leaves this dirty editor behind the selection, which is what the
// scenario asserts.
async function recognizeRegionQr(app: ElectronApplication, page: Page) {
  const enabled = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('recognize-qr')!.enabled);
  if (!enabled) throw new Error('The QR recognition menu action is unavailable');
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('recognize-qr')!.click());
}

test('direct region QR decodes actual selected pixels without replacing dirty edits or retaining history, then cancels cleanly', async () => {
  const { app, page, root } = await setup();
  try {
    const payload = 'https://example.invalid/?region=你好&offline=1';
    const png = await QRCode.toDataURL(payload, { width: 360, margin: 4 });
    await app.evaluate(({ desktopCapturer, screen, systemPreferences, nativeImage }, png) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const d = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...d, bounds: { x: 0, y: 0, width: 360, height: 360 }, size: { width: 360, height: 360 }, scaleFactor: 1 }];
      desktopCapturer.getSources = async () => [{ id: 'screen:qr:0', name: 'QR fixture', display_id: String(d.id), appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
    }, png);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const opened = app.waitForEvent('window');
    await recognizeRegionQr(app, page);
    const overlay = await opened;
    await dragRegion(overlay, { x: 0, y: 0, width: 360, height: 360 });
    const viewer = await openQrViewer(app);
    await expect(viewer.getByLabel('二维码内容')).toHaveText(payload);
    await expect(await revealInfoTip(viewer, '二维码识别说明')).toContainText('不写入截图历史');
    await viewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(payload);
    await closeOcrViewer(app);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
    const cancelWindow = app.waitForEvent('window');
    await recognizeRegionQr(app, page);
    const cancelOverlay = await cancelWindow;
    await expect(cancelOverlay.locator('.region-window')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const overlay = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('tool=region'));
      if (!overlay) throw new Error('Missing QR selection overlay');
      overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    });
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(page.getByRole('dialog', { name: '二维码识别' })).toHaveCount(0);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    // The refusal is read from systemPreferences inside checkCapturePermission, which returns before it
    // looks at anything on every platform but macOS, so only the darwin run has a denial to report.
    if (process.platform === 'darwin') {
      await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
      await recognizeRegionQr(app, page);
      await expect(page.getByRole('alert')).toContainText(/权限|录制|屏幕/);
      await expect.poll(() => app.windows().length).toBe(1);
      await expect(page.getByRole('dialog', { name: '二维码识别' })).toHaveCount(0);
    }
  } finally { await finish(app, root); }
});
