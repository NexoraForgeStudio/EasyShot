import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dragRegion, regionToolData } from './region-selection';
import { startCapture } from './annotation-fixture';

async function fixtures(page: Page) {
  return page.evaluate(() => {
    const draw = (width: number, height: number, offset: number) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#f7f8fa'; context.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 24) {
        context.fillStyle = `hsl(${(y + offset) % 360} 55% 62%)`; context.fillRect(0, y, width, 12);
      }
      context.fillStyle = '#2459d6'; context.fillRect(40, 40, 200, 120);
      return canvas.toDataURL();
    };
    return { screen: draw(800, 600, 0), window: draw(400, 300, 40) };
  });
}

async function prepare(app: ElectronApplication, page: Page, mode: 'ready' | 'empty') {
  const frames = await fixtures(page);
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen, BrowserWindow }, { frames, module, mode }) => {
    const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
    const display = screen.getAllDisplays()[0];
    const target = { x: 20, y: 20, width: 200, height: 150 };
    const displays = [{
      ...display,
      bounds: { x: 0, y: 0, width: 400, height: 300 }, workArea: { x: 0, y: 0, width: 400, height: 300 },
      size: { width: 400, height: 300 }, scaleFactor: 2,
    }];
    screen.getAllDisplays = () => displays;
    screen.getDisplayMatching = () => displays[0];
    screen.getDisplayNearestPoint = () => displays[0];
    systemPreferences.getMediaAccessStatus = () => 'granted';
    const calls: unknown[] = [];
    (globalThis as unknown as { __scrollTargetCalls?: unknown[] }).__scrollTargetCalls = calls;
    ScrollInput.prototype.windows = async () => mode === 'empty' ? [] : [{ id: '101', name: 'Direct fixture', bounds: target }];
    ScrollInput.prototype.focus = async (id: string) => {
      calls.push({ type: 'focus', id, regionOverlays: BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().includes('tool=region')).length });
    };
    ScrollInput.prototype.bounds = async () => { calls.push({ type: 'bounds' }); return target; };
    ScrollInput.prototype.start = async () => {};
    ScrollInput.prototype.step = async () => {};
    ScrollInput.prototype.stop = async () => {};
    desktopCapturer.getSources = async options => {
      if (options.types?.includes('window')) {
        return [{ id: 'window:101:0', name: 'Direct fixture', display_id: '', appIcon: null, thumbnail: nativeImage.createFromDataURL(frames.window) }];
      }
      return [{ id: 'screen:direct:0', name: 'Direct display', display_id: String(displays[0].id), appIcon: null, thumbnail: nativeImage.createFromDataURL(frames.screen) }];
    };
  }, { frames, module: new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href, mode });
}

async function mainVisible(app: ElectronApplication) {
  return app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tool='));
    return Boolean(main && !main.isDestroyed() && main.isVisible());
  });
}

test('scroll capture raises the picked window before framing the region on the real desktop', async () => {
  test.skip(process.platform !== 'darwin', 'native window scrolling only on macOS');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-direct-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await prepare(app, page, 'ready');
    const opened = app.waitForEvent('window', { timeout: 15000 });
    await startCapture(page, '滚动截图');
    const pick = await opened;
    await expect(pick.locator('.region-window')).toBeVisible();
    const pickData = await regionToolData(pick);
    expect(pickData.recordingMode).toBe('window');
    expect(pickData.windowPickImmediate).toBe(true);
    expect(pickData.promptTitle).toBe('选择滚动截图窗口');
    expect(pickData.snapTargets).toEqual([{ id: '101', name: 'Direct fixture', rect: { x: 20, y: 20, width: 200, height: 150 } }]);
    expect(await mainVisible(app)).toBe(false);
    expect(app.windows()).toHaveLength(2);

    const framed = app.waitForEvent('window', { timeout: 15000 });
    await pick.mouse.click(60, 60);
    const frame = await framed;
    const frameData = await regionToolData(frame);
    expect(frameData.promptTitle).toBe('框选滚动区域');
    expect(frameData.windowPickImmediate).toBeUndefined();
    expect(frameData.recordingMode).toBeUndefined();
    expect(frameData.snapTargets).toEqual([]);
    expect(app.windows()).toHaveLength(2);
    const calls = await app.evaluate(() => (globalThis as unknown as { __scrollTargetCalls?: unknown[] }).__scrollTargetCalls);
    expect(calls?.slice(0, 2)).toEqual([{ type: 'focus', id: '101', regionOverlays: 0 }, { type: 'bounds' }]);

    const monitored = app.waitForEvent('window', { timeout: 15000 });
    await dragRegion(frame, { x: 40, y: 40, width: 100, height: 60 });
    const monitor = await monitored;
    await expect(monitor.locator('.scroll-monitor')).toBeVisible();
    const preview = monitor.getByRole('img', { name: '长截图实时预览', exact: true });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(200);
    await expect.poll(() => preview.evaluate(image => (image as HTMLImageElement).naturalHeight)).toBe(120);
    expect(await mainVisible(app)).toBe(false);

    await page.getByRole('button', { name: '取消并丢弃', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已取消连续拼接');
    // Stopping the native stream is what reveals the main window, and the panel keeps a beforeunload
    // guard while the session is busy, so the spec has to let the teardown finish before closing the app.
    await expect.poll(() => mainVisible(app), { timeout: 15000 }).toBe(true);
    expect(await page.evaluate(async () => { const result = await window.easyshot.history(); if (!result.ok) throw new Error(result.error); return result.value.length; })).toBe(0);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('direct scroll capture reports missing windows and gives the manual source picker a way back', async () => {
  test.skip(process.platform !== 'darwin', 'native window scrolling only on macOS');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-scroll-direct-empty-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await prepare(app, page, 'empty');
    await startCapture(page, '滚动截图');
    await expect(page.getByRole('alert')).toContainText('没有可滚动截图的窗口');
    await expect(page.getByRole('button', { name: '更多来源', exact: true })).toBeVisible();
    expect(await mainVisible(app)).toBe(true);
    expect(app.windows()).toHaveLength(1);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
