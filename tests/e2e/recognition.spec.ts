import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { backToLibrary, openHomeDrawer, openMoreMenu, openOcrViewer, openQrViewer, closeOcrViewer } from './annotation-fixture';
import { dragRegion } from './region-selection';

const args = [process.env.EASYSHOT_TEST_APP ?? '.'];

async function clickQr(page: Page) {
  await openMoreMenu(page);
  await page.locator('.editor-header').getByRole('button', { name: '识别二维码', exact: true }).click();
}

test('actual offline QR worker decodes rendered pixels, copies exact text and respects redaction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-qr-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(), payload = 'https://example.invalid/?message=你好&local=1';
    const input = join(root, 'qr.png');
    await writeFile(input, await QRCode.toBuffer(payload, { width: 360, margin: 4 }));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await clickQr(page);
    const viewer = await openQrViewer(app);
    await expect(viewer.getByLabel('二维码内容')).toHaveText(payload);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('ocr-viewer='))!.isVisible())).toBe(true);
    await viewer.screenshot({ path: 'test-results/qr-recognition.png', clip: { x: 0, y: 0, width: 360, height: 400 } });
    await viewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(payload);
    // Pinning adopts the sheet as a child of the editor, which is what makes it travel with that window.
    await viewer.getByRole('button', { name: '固定到编辑器窗口', exact: true }).click();
    await expect(viewer.getByRole('button', { name: '取消固定', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
      const sheet = windows.find(w => w.webContents.getURL().includes('ocr-viewer='))!;
      const editor = windows.find(w => !w.webContents.getURL().includes('ocr-viewer='))!;
      return sheet.getParentWindow() === editor;
    })).toBe(true);
    await viewer.getByRole('button', { name: '取消固定', exact: true }).click();
    await expect(viewer.getByRole('button', { name: '固定到编辑器窗口', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await closeOcrViewer(app);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await page.getByRole('button', { name: '打码', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
    if (!box) throw new Error('Missing canvas');
    await page.mouse.move(box.x + 1, box.y + 1); await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height - 1); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await clickQr(page);
    const emptyViewer = await openQrViewer(app);
    await expect(emptyViewer.getByRole('status')).toContainText('未识别到二维码');
    await expect(emptyViewer.getByRole('button', { name: '复制' })).toBeDisabled();
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('direct region OCR recognizes selected pixels without history or replacing dirty editor, and Escape cancels', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-region-ocr-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 800; c.height = 500;
      const ctx = c.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 800, 500);
      ctx.fillStyle = 'black'; ctx.font = '46px Arial'; ctx.fillText('REGION OCR 2026', 60, 120);
      ctx.fillText('OUTSIDE SECRET', 60, 400); return c.toDataURL();
    });
    const input = join(root, 'original.png'); await writeFile(input, Buffer.from(png.split(',')[1], 'base64'));
    await app.evaluate(({ dialog, desktopCapturer, screen, systemPreferences, nativeImage }, { input, png }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const d = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...d, bounds: { x: 0, y: 0, width: 800, height: 500 }, size: { width: 800, height: 500 }, scaleFactor: 1 }];
      desktopCapturer.getSources = async () => [{ id: 'screen:fixture:0', name: 'Fixture', display_id: String(d.id), appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
    }, { input, png });
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const box = await page.getByLabel('截图编辑画布').boundingBox(); if (!box) throw new Error('Missing canvas');
    await page.mouse.move(box.x + 5, box.y + 5); await page.mouse.down(); await page.mouse.move(box.x + 50, box.y + 50); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    const opened = app.waitForEvent('window');
    // Recognize text is a capture action, and the editor hides the rail that shows it, so the overlay is
    // started with the exact call that rail button makes — which is what must spare the dirty document.
    await page.evaluate(() => { void window.easyshot.captureRecognitionRegion('ocr'); });
    const overlay = await opened;
    await dragRegion(overlay, { x: 0, y: 0, width: 800, height: 220 });
    const viewer = await openOcrViewer(app);
    await expect(viewer.locator('.ocr-viewer-text')).toContainText('REGION OCR 2026', { timeout: 60000 });
    await expect(viewer.locator('.ocr-viewer-text')).not.toContainText('OUTSIDE');
    await viewer.screenshot({ path: 'test-results/ocr-recognition.png', clip: { x: 0, y: 0, width: 360, height: 400 } });
    await viewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('REGION OCR 2026');
    await closeOcrViewer(app);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(1);
    const cancelled = app.waitForEvent('window');
    await page.evaluate(() => { void window.easyshot.captureRecognitionRegion('ocr'); });
    const cancelOverlay = await cancelled;
    await expect(cancelOverlay.locator('.region-window')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const overlay = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('tool=region'));
      if (!overlay) throw new Error('Missing region overlay');
      overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    });
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(page.getByRole('dialog', { name: '文字识别' })).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(1);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('QR cancellation and the actual 15-second timeout terminate a nonresponsive worker explicitly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-qr-cancel-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(), input = join(root, 'qr.png');
    await writeFile(input, await QRCode.toBuffer('local cancellation fixture', { width: 300 }));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await app.context().addInitScript(() => {
      const RealWorker = window.Worker;
      window.Worker = class extends RealWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          this.addEventListener('message', event => event.stopImmediatePropagation());
        }
      };
    });
    await clickQr(page);
    const viewer = await openQrViewer(app);
    await viewer.getByRole('button', { name: '取消二维码识别', exact: true }).click();
    await expect(viewer.getByRole('status')).toContainText('已取消二维码识别');
    await expect(viewer.getByLabel('二维码内容')).toHaveCount(0);
    await closeOcrViewer(app);
    await clickQr(page);
    const timeoutViewer = await openQrViewer(app);
    await expect(timeoutViewer.getByRole('button', { name: '取消二维码识别', exact: true })).toBeVisible();
    await expect(timeoutViewer.getByRole('alert')).toContainText('超过 15 秒', { timeout: 20000 });
    await expect(timeoutViewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
    await closeOcrViewer(app);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('QR worker startup failure and oversized rendered images are explicit and never copy stale text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-qr-errors-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(), input = join(root, 'qr.png');
    await writeFile(input, await QRCode.toBuffer('error fixture', { width: 240 }));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await app.context().addInitScript(() => {
      window.Worker = class extends Worker { constructor() { throw new Error('worker startup fixture failure'); } };
    });
    await clickQr(page);
    const failureViewer = await openQrViewer(app);
    await expect(failureViewer.getByRole('alert')).toContainText('worker startup fixture failure');
    await expect(failureViewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
    await closeOcrViewer(app);
    const oversized = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 5000; c.height = 4001; return c.toDataURL();
    });
    const large = join(root, 'large.png'); await writeFile(large, Buffer.from(oversized.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, large);
    // An oversized import replaces the document, and Import image lives in the sidebar the editor hides.
    await backToLibrary(page);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await clickQr(page);
    const largeViewer = await openQrViewer(app);
    await expect(largeViewer.getByRole('alert')).toContainText('2000 万像素');
    await expect(largeViewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('region OCR rejects over-20MP selections before returning pixels to the renderer and restores after denial', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-region-ocr-limit-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ desktopCapturer, screen, nativeImage, systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const display = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...display, bounds: { x: 0, y: 0, width: 800, height: 500 }, size: { width: 800, height: 500 } }];
      desktopCapturer.getSources = async () => [{
        id: 'screen:limit:0', name: 'Limit fixture', display_id: String(display.id), appIcon: null,
        thumbnail: nativeImage.createFromBitmap(Buffer.alloc(5100 * 4100 * 4, 255), { width: 5100, height: 4100 }),
      }];
    });
    const opened = app.waitForEvent('window');
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '框选识别文字', exact: true }).click();
    const overlay = await opened;
    await dragRegion(overlay, { x: 0, y: 0, width: 800, height: 500 });
    await expect(page.getByRole('alert')).toContainText('2000 万像素');
    await expect(page.getByRole('dialog', { name: '文字识别' })).toHaveCount(0);
    await expect.poll(() => app.windows().length).toBe(1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
    // checkCapturePermission() only consults systemPreferences on macOS; Windows has no screen-recording
    // gate, so a denied status there cannot restore the picker and is not a reachable product state.
    if (process.platform === 'darwin') {
      await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
      await openHomeDrawer(page);
      await page.getByRole('button', { name: '框选识别文字', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('屏幕录制权限');
      // The home drawer reopens collapsed after the picker closes, so expose the button again before
      // asserting that a denied permission leaves the action available for another attempt.
      await openHomeDrawer(page);
      await expect(page.getByRole('button', { name: '框选识别文字', exact: true })).toBeEnabled();
    }
    await expect.poll(() => app.windows().length).toBe(1);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
