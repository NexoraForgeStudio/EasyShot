import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEditorAfterCapture, openSettings, closeSettings, startCapture, setAutoQuickAccess } from './annotation-fixture';
import { dragRegion } from './region-selection';

test('tray restores a hidden window, packaged close keeps state and registration failures are explicit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shell-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'first') } });
  try {
    const page = await app.firstWindow();
    const settingsDialog = await openSettings(page, 'floating');
    await expect(settingsDialog.getByRole('checkbox', { name: '自动显示截图快捷浮窗', exact: true })).toBeEnabled();
    await closeSettings(settingsDialog);
    const status = await page.evaluate(async () => {
      const result = await window.easyshot.desktopStatus(); if (!result.ok) throw new Error(result.error); return result.value;
    });
    const preferences = await page.evaluate(async () => { const result = await window.easyshot.shortcutPreferences(); if (!result.ok) throw new Error(result.error); return result.value; });
    const alwaysOn = Object.entries(preferences.shortcuts)
      .filter(([action, accelerator]) => accelerator && action !== 'recordPause' && action !== 'recordStop')
      .map(([action]) => action).sort();
    expect(status.tray).toBe(true);
    expect(status.shortcuts.map(s => s.action).sort()).toEqual(alwaysOn);
    expect(status.shortcuts.find(s => s.action === 'scroll')).toMatchObject({ accelerator: 'CommandOrControl+Alt+X', registered: true });
    expect(status.shortcuts.some(s => s.action === 'recordScreen')).toBe(false);
    expect(status.shortcuts.some(s => s.action === 'recordPause')).toBe(false);
    expect(status.shortcuts.every(s => s.registered)).toBe(true);
    expect(await app.evaluate(({ globalShortcut }, keys) => keys.every(key => globalShortcut.isRegistered(key)), status.shortcuts.map(s => s.accelerator))).toBe(true);
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 200;
      c.getContext('2d')!.fillRect(0, 0, 400, 200); return c.toDataURL();
    });
    await app.evaluate(({ BrowserWindow }, png) =>
      BrowserWindow.getAllWindows()[0].webContents.send('easyshot:desktop-action', { type: 'edit-pin', png }), png);
    const canvas = page.getByLabel('截图编辑画布');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox(); if (!box) throw new Error('Missing editor canvas');
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down(); await page.mouse.move(box.x + 80, box.y + 50); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await app.evaluate(({ app, BrowserWindow }) => {
      Object.defineProperty(app, 'isPackaged', { get: () => true });
      BrowserWindow.getAllWindows()[0].close();
    });
    expect(await app.evaluate(({ BrowserWindow }) => ({ windows: BrowserWindow.getAllWindows().length, visible: BrowserWindow.getAllWindows()[0].isVisible() }))).toEqual({ windows: 1, visible: false });
    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('desktop-show')!;
      item.click(item, menu, { triggeredByAccelerator: false });
    });
    // The restored window still holds the dirty document, and a document hides the capture rail,
    // so the editor's own header is what proves the window came back.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await expect(page.getByRole('region', { name: '图片编辑器' })).toBeVisible();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    const confirmation = page.waitForEvent('dialog');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('easyshot:desktop-action', { type: 'region' }));
    const dialog = await confirmation;
    expect(dialog.message()).toContain('放弃未导出的修改');
    await dialog.dismiss();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    expect(app.windows()).toHaveLength(1);
    const failure = await app.evaluate(async ({ globalShortcut, BrowserWindow }, { module, preferences }) => {
      const { DesktopShell } = process.getBuiltinModule('module').createRequire(module)(
        process.getBuiltinModule('url').fileURLToPath(module));
      const register = globalShortcut.register;
      const shell = new DesktopShell();
      globalShortcut.register = () => false;
      try {
        shell.setup(BrowserWindow.getAllWindows()[0], () => {}, () => {}, () => {});
        shell.installShortcuts(preferences);
        return shell.getStatus();
      } finally { globalShortcut.register = register; shell.dispose(); }
    }, {
      module: new URL('../../dist-electron/electron/desktop-shell.js', import.meta.url).href,
      preferences,
    });
    expect(failure.shortcuts.map((s: { action: string }) => s.action).sort()).toEqual(alwaysOn);
    expect(failure.shortcuts.every((s: { registered: boolean }) => !s.registered)).toBe(true);
    await app.evaluate(async ({ app, ipcMain, BrowserWindow, dialog }, status) => {
      dialog.showMessageBoxSync = () => 1;
      ipcMain.removeHandler('easyshot:desktop-status');
      ipcMain.handle('easyshot:desktop-status', () => ({ ok: true, value: status }));
      await BrowserWindow.getAllWindows()[0].loadFile(
        process.getBuiltinModule('path').join(app.getAppPath(), 'dist/index.html'));
    }, failure);
    const failureDialog = await openSettings(page);
    await expect(failureDialog.getByRole('alert')).toContainText('全局快捷键注册失败');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('region overlay captures selected real pixels, can cancel and rejects main-only IPC', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-region-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    // Quick Access ships enabled; this scenario counts windows, so opt out before capturing.
    const quick = await page.evaluate(() => window.easyshot.setQuickAccessEnabled(false));
    if (!quick.ok) throw new Error(quick.error);
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
      const c = canvas.getContext('2d')!; c.fillStyle = '#ff0000'; c.fillRect(0, 0, 800, 600); c.fillStyle = '#0000ff'; c.fillRect(100, 80, 240, 160);
      return canvas.toDataURL().split(',')[1];
    });
    await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage, screen }, png) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const display = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [
        { ...display, bounds: { x: -400, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 2 },
        { ...display, id: display.id + 1, bounds: { x: 0, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 2 },
      ];
      desktopCapturer.getSources = async () => [
        { id: 'screen:fixture:1', name: 'Other display', display_id: String(display.id + 1), appIcon: null, thumbnail: nativeImage.createFromBuffer(Buffer.from(png, 'base64')).resize({ width: 400, height: 300 }) },
        { id: 'screen:fixture:0', name: 'Region fixture', display_id: String(display.id), appIcon: null, thumbnail: nativeImage.createFromBuffer(Buffer.from(png, 'base64')) },
      ];
    }, png);
    const opened = app.waitForEvent('window');
    await openEditorAfterCapture(page);
    // The 2026-11-09 first-run default shows a Quick Access card after a capture, which would be the
    // second window this test counts; only the capture windows are under test here.
    await setAutoQuickAccess(page, false);
    await startCapture(page, '框选截图');
    await opened;
    await expect.poll(() => app.windows().length).toBe(3);
    const overlays = await Promise.all(app.windows().filter(window => window !== page).map(async window => {
      await expect(window.locator('.region-window')).toBeVisible();
      const data = await window.evaluate(() => window.easyshot.toolWindowData());
      return { window, data };
    }));
    const overlay = overlays.find(({ data }) => data.ok && data.value.imageWidth === 800)?.window;
    if (!overlay) throw new Error('Missing full-resolution fixture display overlay');
    expect((await overlay.evaluate(() => window.easyshot.history())).ok).toBe(false);
    await dragRegion(overlay, { x: 50, y: 40, width: 120, height: 80 });
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(50, 50, 1, 1).data])).toEqual([0, 0, 255, 255]);
    const history = await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; });
    const cancelled = app.waitForEvent('window');
    await openEditorAfterCapture(page);
    await startCapture(page, '框选截图');
    const second = await cancelled;
    await expect(second.locator('.region-window')).toBeVisible();
    await second.bringToFront();
    await expect.poll(() => second.evaluate(() => document.hasFocus())).toBe(true);
    await second.keyboard.down('Escape');
    await expect(page.getByRole('button', { name: '框选截图', exact: true })).toBeEnabled();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(history);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('pin uses flattened pixels and supports clipboard, save, opacity, topmost and edit-back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-pin-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const capture = await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 200;
      const context = c.getContext('2d')!; context.fillStyle = '#171717'; context.fillRect(0, 0, 400, 200);
      const result = await window.easyshot.retainImage(c.toDataURL(), 'Pin fixture'); if (!result.ok) throw new Error(result.error); return result.value;
    });

    const opened = app.waitForEvent('window');
    expect((await page.evaluate(png => window.easyshot.pinImage(png), capture.dataUrl)).ok).toBe(true);
    const pin = await opened;
    await expect(pin.getByRole('img', { name: '置顶截图' })).toBeVisible();
    expect((await pin.evaluate(() => window.easyshot.beginRecording())).ok).toBe(false);
    await pin.getByRole('button', { name: '复制贴图', exact: true }).click();
    await expect(pin.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const items = await clipboard.read(); const blob = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
    })).toEqual({ width: 400, height: 200 });
    const path = join(root, 'pin.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await pin.getByRole('button', { name: '保存贴图', exact: true }).click();
    await expect(pin.getByRole('status')).toContainText('已保存');
    expect((await readFile(path)).subarray(1, 4).toString()).toBe('PNG');
    await pin.getByRole('button', { name: '取消置顶', exact: true }).click();
    await expect(pin.getByRole('button', { name: '启用置顶', exact: true })).toBeVisible();
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.5');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 贴图')?.getOpacity())).toBe(0.5);
    await pin.getByRole('button', { name: '编辑贴图', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 200 px');
    await pin.getByRole('button', { name: '关闭贴图', exact: true }).click();
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
