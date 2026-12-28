import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dragRegion, regionToolData } from './region-selection';
import { regionPixels } from '../../src/shared/desktop';

test('opt-in primary desktop picking, owned-window drag selection and manual long screenshot enter the editor', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_SCROLL_UI !== 'primary-and-owned-window',
    'Separate primary-desktop picker and owned-window capture consent required');
  test.setTimeout(120000);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-live-scroll-ui-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  let target: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const main = await app.firstWindow();
    await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    // The first picker is an intentionally all-display desktop snapshot. Never
    // broaden primary-only consent: fail before invoking it on multi-monitor hosts.
    const display = await app.evaluate(({ screen }) => {
      const displays = screen.getAllDisplays();
      if (displays.length !== 1 || displays[0].id !== screen.getPrimaryDisplay().id) throw new Error('This primary-only UI acceptance requires exactly one monitor; no capture started');
      return { id: displays[0].id, bounds: displays[0].bounds, scale: displays[0].scaleFactor };
    });
    await main.evaluate(async () => {
      const saved = await window.easyshot.setQuickAccessEnabled(false);
      if (!saved.ok) throw new Error(saved.error);
    });
    target = await electron.launch({ args: [resolve('tests/e2e/windows-stitch-target.cjs')],
      env: { ...process.env, EASYSHOT_STITCH_TARGET_DATA: join(root, 'target') } });
    const targetPage = await target.firstWindow();
    await expect(targetPage.locator('canvas')).toBeVisible();
    const geometry = await target.evaluate(({ screen }) => {
      const window = (globalThis as any).ownedStitchWindow, bounds = window.getBounds(), handle = window.getNativeWindowHandle(), primary = screen.getPrimaryDisplay();
      if (bounds.x < primary.bounds.x || bounds.y < primary.bounds.y || bounds.x + bounds.width > primary.bounds.x + primary.bounds.width
        || bounds.y + bounds.height > primary.bounds.y + primary.bounds.height) throw new Error('Owned target must fit primary monitor');
      return { bounds, id: handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()) };
    });
    const reference = await targetPage.evaluate(() => (globalThis as any).documentReference());
    await app.evaluate(({ desktopCapturer, screen }, displayId) => {
      const original = desktopCapturer.getSources.bind(desktopCapturer), audit: any[] = [];
      Object.assign(globalThis, { scrollUiSourceAudit: audit });
      desktopCapturer.getSources = async options => {
        const current = screen.getAllDisplays();
        if (current.length !== 1 || current[0].id !== displayId) throw new Error('Display layout changed; primary-only UI capture aborted');
        if (options.types.includes('window') && (options.thumbnailSize?.width !== 0 || options.thumbnailSize?.height !== 0)) {
          throw new Error('Interactive picker must not read unselected window pixels');
        }
        audit.push({ types: options.types, size: options.thumbnailSize });
        return original(options);
      };
    }, display.id);
    const openPicker = async (first: boolean) => {
      if (first) await main.locator('.home-more > summary').click();
      await main.getByRole('button', { name: first ? '滚动截图' : '重新选择窗口', exact: true }).click();
      await expect.poll(() => app.windows().some(page => page.url().includes('tool=region'))).toBe(true);
      const overlay = app.windows().find(page => page.url().includes('tool=region'))!;
      await expect(overlay.locator('.region-window')).toBeVisible(); return overlay;
    };
    // Cancel/retry is actual UI and does not create a history entry.
    const canceled = await openPicker(true);
    await canceled.keyboard.press('Escape').catch(error => { if (!canceled.isClosed()) throw error; });
    await expect(main.getByRole('button', { name: '重新选择窗口', exact: true })).toBeEnabled();
    expect((await main.evaluate(() => window.easyshot.history()))).toMatchObject({ ok: true, value: [] });
    const pick = await openPicker(false), pickData = await regionToolData(pick);
    const picked = pickData.snapTargets?.find(target => target.id === geometry.id);
    if (!picked) throw new Error('Owned target not in real picker; no alternate target selected');
    await pick.mouse.click(picked.rect.x + 100, picked.rect.y + 100).catch(error => { if (!pick.isClosed()) throw error; });
    await expect.poll(async () => {
      const page = app.windows().find(page => page.url().includes('tool=region'));
      if (!page) return '';
      try { return (await regionToolData(page)).promptTitle; }
      catch (error) { if (!page.isClosed()) throw error; return ''; }
    }).toBe('框选滚动区域');
    const overlay = app.windows().find(page => page.url().includes('tool=region'))!;
    const data = await regionToolData(overlay), overlayBounds = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=region'))!.getBounds());
    const nativeBounds = await app.evaluate(async ({ app, screen }, id) => {
      const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      const physical = await new Promise<any>((resolve, reject) => process.getBuiltinModule('child_process').execFile(
        nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'desktop'), ['--window-info', id],
        { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
      return screen.screenToDipRect(null, physical);
    }, geometry.id);
    expect(data.width).toBe(nativeBounds.width); expect(data.height).toBe(nativeBounds.height);
    expect(overlayBounds.x).toBe(nativeBounds.x); expect(overlayBounds.y).toBe(nativeBounds.y);
    // At fractional DPI Electron rounds a frameless overlay's physical far
    // edge back to DIP, which can add one DIP. Mapping uses tool-data viewport,
    // not getBounds or a guessed global DPI multiplication.
    expect(Math.abs(overlayBounds.width - nativeBounds.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(overlayBounds.height - nativeBounds.height)).toBeLessThanOrEqual(1);
    expect(data.imageWidth).toBeGreaterThan(900); expect(data.imageHeight).toBeGreaterThan(700);
    await dragRegion(overlay, { x: 40, y: 40, width: 500, height: 380 });
    await expect.poll(() => app.windows().some(page => page.url().includes('tool=scroll'))).toBe(true);
    const monitor = app.windows().find(page => page.url().includes('tool=scroll'))!;
    await expect(monitor.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    const progress = () => monitor.evaluate(async () => {
      const data = await window.easyshot.toolWindowData(); if (!data.ok) throw new Error(data.error); return data.value.scroll;
    });
    await expect.poll(async () => (await progress())?.frames).toBe(1);
    const first = (await progress())!, offsets: number[] = [];
    // The recommended direct flow is manual input + continuous sampling. Real
    // Playwright wheel input goes only to the owned target document.
    for (let step = 1; step <= 3; step++) {
      await targetPage.mouse.move(300, 220); await targetPage.mouse.wheel(0, 160);
      await expect.poll(() => targetPage.evaluate(() => scrollY)).toBe(step * 160);
      await expect.poll(async () => (await progress())?.height, { timeout: 15000 }).toBe(first.height + step * 160 * display.scale);
      offsets.push(await targetPage.evaluate(() => scrollY));
    }
    const final = (await progress())!;
    expect((await main.evaluate(() => window.easyshot.history()))).toMatchObject({ ok: true, value: [] });
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click().catch(error => { if (!monitor.isClosed()) throw error; });
    await expect(main.getByTestId('image-dimensions')).toHaveText(`${final.width} × ${final.height} px`);
    await expect(main.getByLabel('截图编辑画布')).toBeVisible();
    const history = await main.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value.length).toBe(1);
    await expect.poll(() => app.windows().some(page => /tool=(region|scroll)/.test(page.url()))).toBe(false);
    if (!history.ok) throw new Error(history.error);
    const saved = await main.evaluate(id => window.easyshot.openCapture(id), history.value[0].id);
    expect(saved.ok).toBe(true); if (!saved.ok) throw new Error(saved.error);
    const pixelRegion = regionPixels({ x: 40.25, y: 40.25, width: 499.5, height: 379.5 },
      { width: data.width, height: data.height }, { width: data.imageWidth, height: data.imageHeight });
    const comparisons = await main.evaluate(async ({ dataUrl, reference, rect }) => {
      const decode = async (src: string) => {
        const image = new Image(); await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('PNG decode failed')); image.src = src; });
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); return { canvas, context };
      };
      const output = await decode(dataUrl), source = await decode(reference), errors: number[] = [];
      for (const fraction of [.1, .3, .6, .85]) {
        let x = Math.round(output.canvas.width * .4), y = Math.round(output.canvas.height * fraction);
        x += (3 - ((x + rect.x) % 6) + 6) % 6; y += (3 - ((y + rect.y) % 6) + 6) % 6;
        const actual = output.context.getImageData(x, y, 1, 1).data, expected = source.context.getImageData(x + rect.x, y + rect.y, 1, 1).data;
        errors.push(Math.max(...[0, 1, 2].map(i => Math.abs(actual[i] - expected[i]))));
      }
      const pixels = output.context.getImageData(0, 0, output.canvas.width, output.canvas.height).data;
      let cursorPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) if ([0, 1, 2].every(c => pixels[i + c] > 240) || [0, 1, 2].every(c => pixels[i + c] < 16)) cursorPixels++;
      return { errors, cursorPixels, width: output.canvas.width, height: output.canvas.height };
    }, { dataUrl: saved.value.dataUrl, reference: reference.dataUrl, rect: pixelRegion });
    expect(comparisons.errors.every((error: number) => error === 0), JSON.stringify(comparisons)).toBe(true);
    expect(comparisons.cursorPixels).toBe(0);
    const screenReads = await app.evaluate(() => (globalThis as any).scrollUiSourceAudit);
    expect(screenReads.filter((entry: any) => entry.types.includes('screen'))).toHaveLength(2);
    expect(screenReads.filter((entry: any) => entry.types.includes('window')).every((entry: any) => entry.size.width === 0 && entry.size.height === 0)).toBe(true);
    const report = { scope: 'primary-desktop-picker-then-owned-window', display, geometry, snapshot: { width: data.imageWidth, height: data.imageHeight },
      overlayBounds, nativeBounds, pixelRegion, first: { width: first.width, height: first.height, frames: first.frames },
      final: { width: final.width, height: final.height, frames: final.frames }, comparisons,
      offsets, cancelRetried: true, editorVisible: true, historyCount: 1, sourceAudit: screenReads,
      audio: false, camera: false, clipboard: false };
    await writeFile(info.outputPath('scroll-ui-acceptance.json'), JSON.stringify(report, null, 2));
    const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'scroll-ui-acceptance.json'), JSON.stringify(report, null, 2));
    await writeFile(join(artifacts, 'scroll-ui-saved.png'), Buffer.from(saved.value.dataUrl.split(',')[1], 'base64'));
    // Only an owned generated document reference, never the desktop snapshot.
    await writeFile(info.outputPath('owned-document-reference.png'), Buffer.from(reference.dataUrl.split(',')[1], 'base64'));
  } finally {
    const main = app.windows().find(page => page.url().includes('/dist/index.html'));
    await main?.evaluate(() => window.easyshot.stopAutoScroll()).catch(() => {});
    await target?.close().catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
