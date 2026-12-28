import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dragRegion, regionToolData } from './region-selection';

async function setup(empty = false) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-scroll-ui-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
  const frames = await page.evaluate(() => [0, 240, 480].map(offset => {
    const canvas = document.createElement('canvas'); canvas.width = 964; canvas.height = 722;
    const context = canvas.getContext('2d')!, data = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const seed = Math.imul(y + offset + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
      data.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * canvas.width + x) * 4);
    }
    context.putImageData(data, 0, 0); return canvas.toDataURL();
  }));
  const geometry = await app.evaluate(({ app, screen, desktopCapturer, nativeImage, BrowserWindow }, { frames, empty }) => {
    const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
    const { ScrollInput } = require(path.join(app.getAppPath(), 'dist-electron/electron/scroll-input.js'));
    const { WindowFrames } = require(path.join(app.getAppPath(), 'dist-electron/electron/window-frames.js'));
    const display = screen.getPrimaryDisplay(), bounds = { x: display.bounds.x + 32, y: display.bounds.y + 32, width: 640, height: 480 };
    const calls: any[] = [];
    Object.assign(globalThis, { syntheticScrollFrame: 0, syntheticScrollMoved: false, syntheticScrollCalls: calls });
    ScrollInput.prototype.windows = async () => empty ? [] : [{ id: '123', name: 'Owned synthetic document', bounds }];
    ScrollInput.prototype.bounds = async () => ({ ...bounds, x: bounds.x + ((globalThis as any).syntheticScrollMoved ? 10 : 0) });
    ScrollInput.prototype.focus = async () => calls.push({ focus: true, overlays: BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().includes('tool=region')).length });
    ScrollInput.prototype.start = async () => { throw new Error('Synthetic direct UI must not post native input'); };
    WindowFrames.prototype.frame = async () => {
      const png = nativeImage.createFromDataURL(frames[(globalThis as any).syntheticScrollFrame]).toPNG();
      calls.push({ frame: true });
      return { png, width: 964, height: 722, target: { bounds, physical: { x: 0, y: 0, width: 964, height: 722 }, displays: 'synthetic' } };
    };
    desktopCapturer.getSources = async options => {
      if (options.types.includes('window')) {
        if (options.thumbnailSize?.width !== 0 || options.thumbnailSize?.height !== 0) throw new Error('UI picker must enumerate metadata without window thumbnails');
        calls.push({ windowsMetadata: true });
        return empty ? [] : [{ id: 'window:123:0', name: 'Owned synthetic document', thumbnail: nativeImage.createEmpty(), display_id: '', appIcon: null }];
      }
      return screen.getAllDisplays().map(display => {
        const image = nativeImage.createFromDataURL(frames[0]).resize({ width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) });
        return { id: `screen:${display.id}:0`, name: 'Synthetic screen', thumbnail: image, display_id: String(display.id), appIcon: null };
      });
    };
    return { bounds, displayBounds: display.bounds };
  }, { frames, empty });
  return { root, app, page, geometry };
}

test('Windows direct scroll UI cancels both overlays, rejects moved targets and completes a stitched image in the editor', async () => {
  test.skip(process.platform !== 'win32', 'Windows direct scrolling UI');
  test.setTimeout(90000);
  const { root, app, page, geometry } = await setup();
  try {
    const pick = async (start: boolean) => {
      if (start) await page.locator('.home-more > summary').click();
      await page.getByRole('button', { name: start ? '滚动截图' : '重新选择窗口', exact: true }).click();
      await expect.poll(() => app.windows().some(page => page.url().includes('tool=region'))).toBe(true);
      const overlay = app.windows().find(page => page.url().includes('tool=region'))!;
      await expect(overlay.locator('.region-window')).toBeVisible(); return overlay;
    };
    const cancel = async (overlay: any) => {
      await overlay.keyboard.press('Escape').catch((error: Error) => { if (!overlay.isClosed()) throw error; });
      await expect(page.getByRole('button', { name: '重新选择窗口', exact: true })).toBeEnabled();
      await expect.poll(() => app.windows().some(page => page.url().includes('tool=region'))).toBe(false);
      const history = await page.evaluate(() => window.easyshot.history()); expect(history.ok && history.value.length).toBe(0);
    };
    await cancel(await pick(true));
    const selected = async () => {
      const overlay = await pick(false), data = await regionToolData(overlay);
      expect(data.recordingMode).toBe('window');
      const target = data.snapTargets!.find(target => target.id === '123')!;
      await overlay.mouse.click(target.rect.x + 80, target.rect.y + 80).catch(error => { if (!overlay.isClosed()) throw error; });
      await expect.poll(async () => {
        const next = app.windows().find(page => page.url().includes('tool=region'));
        if (!next) return false;
        try { return (await regionToolData(next)).promptTitle === '框选滚动区域'; }
        catch (error) { if (!next.isClosed()) throw error; return false; }
      }).toBe(true);
      const frame = app.windows().find(page => page.url().includes('tool=region'))!;
      const frameData = await regionToolData(frame);
      expect(frameData.width).toBe(geometry.bounds.width); expect(frameData.height).toBe(geometry.bounds.height);
      expect(frameData.imageWidth).toBe(964); expect(frameData.imageHeight).toBe(722);
      expect(frameData.displayBounds).toEqual(geometry.displayBounds);
      return frame;
    };
    await cancel(await selected());
    const moved = await selected();
    await app.evaluate(() => { (globalThis as any).syntheticScrollMoved = true; });
    await dragRegion(moved, { x: 40, y: 40, width: 500, height: 380 });
    await expect(page.getByRole('alert')).toContainText('窗口位置或尺寸发生变化');
    expect((await page.evaluate(() => window.easyshot.history()))).toMatchObject({ ok: true, value: [] });
    await app.evaluate(() => { (globalThis as any).syntheticScrollMoved = false; });
    const frame = await selected();
    await dragRegion(frame, { x: 40, y: 40, width: 500, height: 380 });
    await expect.poll(() => app.windows().some(page => page.url().includes('tool=scroll'))).toBe(true);
    const monitor = app.windows().find(page => page.url().includes('tool=scroll'))!;
    const preview = monitor.getByRole('img', { name: '长截图实时预览', exact: true });
    await expect(preview).toBeVisible();
    const progress = async () => {
      if (monitor.isClosed()) throw new Error('Scroll monitor closed: ' + await page.locator('body').innerText());
      return monitor.evaluate(async () => {
        const data = await window.easyshot.toolWindowData(); if (!data.ok) throw new Error(data.error); return data.value.scroll;
      });
    };
    await expect.poll(async () => (await progress())?.frames).toBe(1);
    const first = (await progress())!;
    const oversize = await page.evaluate(() => window.easyshot.updateAutoScroll({
      dataUrl: 'x'.repeat(512 * 1024 + 1), width: 753, height: 572, frames: 1,
    }));
    expect(oversize.ok).toBe(false);
    const widePreview = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 241; canvas.height = 20;
      return window.easyshot.updateAutoScroll({ dataUrl: canvas.toDataURL('image/png'), width: 753, height: 572, frames: 1 });
    });
    expect(widePreview.ok).toBe(false); if (!widePreview.ok) expect(widePreview.error).toContain('长图预览尺寸超出上限');
    const previewLengths = [first.dataUrl.length];
    for (const index of [1, 2]) {
      await app.evaluate((_electron, index) => { (globalThis as any).syntheticScrollFrame = index; }, index);
      await expect.poll(async () => (await progress())?.frames).toBe(index + 1);
      previewLengths.push((await progress())!.dataUrl.length);
    }
    const final = (await progress())!;
    expect(final.height).toBe(first.height + 480); expect(final.width).toBe(first.width);
    expect(Math.max(...previewLengths), 'High-entropy PNG regression must exceed the old 200k character bound').toBeGreaterThan(200000);
    expect((await page.evaluate(() => window.easyshot.history()))).toMatchObject({ ok: true, value: [] });
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click().catch(error => { if (!monitor.isClosed()) throw error; });
    await expect(page.getByTestId('image-dimensions')).toHaveText(`${final.width} × ${final.height} px`);
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    const history = await page.evaluate(() => window.easyshot.history()); expect(history.ok && history.value.length).toBe(1);
    await expect.poll(() => app.windows().some(page => /tool=(region|scroll)/.test(page.url()))).toBe(false);
    const focus = await app.evaluate(() => (globalThis as any).syntheticScrollCalls.filter((call: any) => call.focus));
    expect(focus.length).toBe(3); expect(focus.every((call: any) => call.overlays === 0)).toBe(true);
  } finally {
    await page.evaluate(() => window.easyshot.stopAutoScroll()).catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows direct scroll UI exposes a recoverable empty-window state without capture or native input', async () => {
  test.skip(process.platform !== 'win32', 'Windows direct scrolling UI');
  const { root, app, page } = await setup(true);
  try {
    await page.locator('.home-more > summary').click();
    await page.getByRole('button', { name: '滚动截图', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('没有可滚动截图的窗口');
    await expect(page.getByRole('button', { name: '更多来源', exact: true })).toBeEnabled();
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
