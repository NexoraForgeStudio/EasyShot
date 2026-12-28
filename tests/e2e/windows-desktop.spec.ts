import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Windows native geometry matches Electron DPI conversion and synthetic JPEG pixels decode correctly', async () => {
  test.skip(process.platform !== 'win32', 'Windows geometry and synthetic preview');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-desktop-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const result = await app.evaluate(async ({ app, screen, nativeImage, BrowserWindow }) => {
      const path = process.getBuiltinModule('path');
      const require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath, matchNativeDisplay, mapNativeDesktopRect, parseNativeDisplays } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      const binary = nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'recording-screen');
      const exec = (args: string[]) => new Promise<string>((resolve, reject) => {
        process.getBuiltinModule('child_process').execFile(binary, args, { timeout: 15000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      // Enumeration and coordinate conversion only: no screen frame requests.
      const native = parseNativeDisplays(JSON.parse(await exec(['--capture-displays'])));
      const displays = screen.getAllDisplays().map(display => {
        const physical = mapNativeDesktopRect(display.bounds, (rect: any) => screen.dipToScreenRect(null, rect));
        const id = matchNativeDisplay(native, physical);
        const restored = screen.screenToDipRect(null, physical);
        const error = Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(restored[key] - display.bounds[key])));
        return { id, scale: display.scaleFactor, error };
      });
      // This command fills an off-screen bitmap; it never BitBlts the desktop.
      const synthetic = JSON.parse(await exec(['--screen-self-test']));
      const image = nativeImage.createFromBuffer(Buffer.from(synthetic.jpeg, 'base64'));
      const target = new BrowserWindow({ show: false, frame: false, focusable: false, skipTaskbar: true, width: 320, height: 200 });
      let windowError = Infinity, minimizedRejected = false, closedRejected = false;
      const handle = target.getNativeWindowHandle();
      const id = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
      try {
        const area = screen.getPrimaryDisplay().workArea;
        target.setBounds({ x: area.x + 40, y: area.y + 40, width: 320, height: 200 });
        target.showInactive(); // Generated, non-focusable window; no pixel capture.
        const bounds = JSON.parse(await exec(['--window-info', id]));
        const dip = mapNativeDesktopRect(bounds, (rect: any) => screen.screenToDipRect(null, rect));
        const expected = target.getBounds();
        windowError = Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(dip[key] - expected[key])));
        target.minimize();
        minimizedRejected = JSON.parse(await exec(['--window-info', id])).type === 'error';
      } finally { target.destroy(); }
      closedRejected = JSON.parse(await exec(['--window-info', id])).type === 'error';
      return { displays, size: image.getSize(), pixel: [...image.toBitmap().subarray(0, 4)], gdiStable: synthetic.gdiBefore === synthetic.gdiAfter, windowError, minimizedRejected, closedRejected };
    });
    expect(result.displays.length).toBeGreaterThan(0);
    for (const display of result.displays) {
      expect(display.id).toMatch(/^\d+$/);
      expect(display.scale).toBeGreaterThan(0);
      expect(display.error).toBeLessThanOrEqual(2);
    }
    expect(result.size).toEqual({ width: 96, height: 64 });
    expect(result.gdiStable).toBe(true);
    expect(Math.abs(result.pixel[0] - 0x33)).toBeLessThanOrEqual(3);
    expect(Math.abs(result.pixel[1] - 0x66)).toBeLessThanOrEqual(3);
    expect(Math.abs(result.pixel[2] - 0xcc)).toBeLessThanOrEqual(3);
    expect(result.pixel[3]).toBe(255);
    expect(result.windowError).toBeLessThanOrEqual(2);
    expect(result.minimizedRejected).toBe(true);
    expect(result.closedRejected).toBe(true);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Windows shows its in-window menu bar with a Help/About entry', async () => {
  test.skip(process.platform !== 'win32', 'Windows native menu bar');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-menu-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow, Menu }) => {
      const main = BrowserWindow.getAllWindows()[0], application = Menu.getApplicationMenu();
      const help = application?.items.find(item => item.id === 'help');
      return {
        visible: main.isMenuBarVisible(), autoHide: main.isMenuBarAutoHide(),
        labels: application?.items.map(item => item.label), about: help?.submenu?.items[0]?.label,
      };
    })).toEqual({ visible: true, autoHide: false, labels: ['捕捉', '编辑', '窗口', '帮助'], about: '关于 EasyShot' });
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Windows recording creates its annotation overlay only on an explicit drawing request', async () => {
  test.skip(process.platform !== 'win32', 'Windows lazy drawing overlay');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-lazy-drawing-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  try {
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const sourceId = await app.evaluate(async ({ desktopCapturer, screen }) => {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(source => source.display_id === String(screen.getPrimaryDisplay().id));
      if (!source) throw new Error('Primary source metadata unavailable');
      return source.id;
    });
    await page.evaluate(async sourceId => {
      const prefs = await window.easyshot.recordingPreferences();
      if (!prefs.ok) throw new Error(prefs.error);
      const saved = await window.easyshot.setRecordingPreferences({ ...prefs.value, countdownSeconds: 0 });
      if (!saved.ok) throw new Error(saved.error);
      const prepared = await window.easyshot.prepareRecording({ sourceId, microphone: false, camera: false, systemAudio: false, video: { fps: 30 } });
      if (!prepared.ok) throw new Error(prepared.error);
      const desktop = await window.easyshot.beginRecordingDesktop(sourceId, false, false);
      if (!desktop.ok) throw new Error(desktop.error);
      const progress = await window.easyshot.updateRecordingDesktop({ state: 'recording', elapsedMs: 0 });
      if (!progress.ok) throw new Error(progress.error);
    }, sourceId);
    // Only source metadata and fake progress: never call getDisplayMedia or
    // create MediaRecorder, so this remains a non-capturing regression test.
    expect(app.windows().filter(window => window.url().includes('tool=record-annotation'))).toHaveLength(0);
    const controls = app.windows().find(window => window.url().includes('tool=record-controls'))!;
    await controls.getByRole('button', { name: '开始实时标注', exact: true }).click();
    await expect.poll(() => app.windows().filter(window => window.url().includes('tool=record-annotation')).length).toBe(1);
    await expect(controls.getByRole('button', { name: '停止实时标注', exact: true })).toBeVisible();
    await controls.getByRole('button', { name: '停止实时标注', exact: true }).click();
    await expect(controls.getByRole('button', { name: '开始实时标注', exact: true })).toBeVisible();
  } finally {
    await page.evaluate(() => window.easyshot.endRecordingCapture()).catch(() => {});
    await page.evaluate(() => window.easyshot.endRecordingDesktop()).catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
