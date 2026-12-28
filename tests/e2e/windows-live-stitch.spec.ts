import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('opt-in owned Windows window acquisition, native scrolling and real pixel stitching persist one long PNG', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_STITCH !== 'owned-window-only',
    'Separate owned-window pixel capture and native wheel consent required');
  test.setTimeout(120000);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-live-stitch-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  let target: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const main = await app.firstWindow();
    await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const bundle = await build({ entryPoints: ['tests/windows-live-stitch.browser.ts'], bundle: true, write: false,
      format: 'iife', globalName: 'LiveStitch', footer: { js: 'globalThis.LiveStitch = LiveStitch;' } });
    await main.addInitScript({ content: bundle.outputFiles[0].text }); await main.reload();
    await main.evaluate(async () => { await window.easyshot.setQuickAccessEnabled(false); });
    target = await electron.launch({ args: [resolve('tests/e2e/windows-stitch-target.cjs')],
      env: { ...process.env, EASYSHOT_STITCH_TARGET_DATA: join(root, 'target') } });
    const targetPage = await target.firstWindow(); await expect(targetPage.locator('canvas')).toBeVisible();
    const geometry = await target.evaluate(({ screen }) => {
      const window = (globalThis as any).ownedStitchWindow, bounds = window.getBounds(), display = screen.getPrimaryDisplay(), handle = window.getNativeWindowHandle();
      if (bounds.x < display.bounds.x || bounds.y < display.bounds.y || bounds.x + bounds.width > display.bounds.x + display.bounds.width
        || bounds.y + bounds.height > display.bounds.y + display.bounds.height) throw new Error('Owned window must fit the primary monitor');
      return { id: handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()), bounds, scale: display.scaleFactor };
    });
    const marker = await target.evaluate(async ({ BrowserWindow, screen }) => {
      const source = (globalThis as any).ownedStitchWindow, bounds = source.getContentBounds();
      const cover = new BrowserWindow({ show: false, frame: false, focusable: false, skipTaskbar: true, width: 80, height: 50,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      (globalThis as any).ownedStitchCover = cover;
      cover.setBounds({ x: bounds.x + 110, y: bounds.y + 90, width: 80, height: 50 });
      cover.setContentProtection(false); cover.setIgnoreMouseEvents(true);
      cover.setAlwaysOnTop(true, 'screen-saver');
      await cover.loadURL('data:text/html,<html style="background:%23ff00ff"></html>');
      cover.showInactive();
      const picture = await cover.webContents.capturePage(), handle = cover.getNativeWindowHandle(), center = cover.getContentBounds();
      const scale = screen.getPrimaryDisplay().scaleFactor;
      return { id: handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()),
        x: Math.round((center.x - bounds.x + center.width / 2) * scale), y: Math.round((center.y - bounds.y + center.height / 2) * scale),
        pixel: [...picture.toBitmap().subarray(0, 4)] };
    });
    expect(marker.pixel.slice(0, 3)).toEqual([255, 0, 255]);
    const visibleOrder = await app.evaluate(async ({ app }, ids) => {
      const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      return new Promise<any[]>((resolve, reject) => process.getBuiltinModule('child_process').execFile(nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'desktop'),
        ['--window-stack', ...ids], { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
    }, [marker.id, geometry.id]);
    expect(visibleOrder[0].id).toBe(marker.id);
    expect(visibleOrder.every(window => window.visible && !window.minimized)).toBe(true);
    const sourceId = await app.evaluate(async ({ desktopCapturer }, id) => {
      const original = desktopCapturer.getSources.bind(desktopCapturer), audit: number[] = [];
      (globalThis as any).windowStitchMetadataAudit = audit;
      desktopCapturer.getSources = async options => {
        if (options.thumbnailSize?.width !== 0 || options.thumbnailSize?.height !== 0 || options.types.some(type => type !== 'window')) {
          throw new Error('Live owned-window scope forbids all nonzero thumbnails and screen enumeration');
        }
        audit.push(0); return original(options);
      };
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      const source = sources.find(source => source.id.split(':')[1] === id);
      if (!source) throw new Error('Owned target unavailable'); return source.id;
    }, geometry.id);
    const reference = await targetPage.evaluate(() => (globalThis as any).documentReference());
    const stitched = await main.evaluate(({ id, marker }) => (window as any).LiveStitch.stitchOwnedWindow(id, marker), { id: sourceId, marker: { x: marker.x, y: marker.y } });
    expect(stitched.result).toBe('unchanged'); expect(stitched.offsets.length).toBeGreaterThan(2);
    expect(stitched.offsets.slice(1).every((offset: number) => offset > 0 && offset < stitched.region.height)).toBe(true);
    const scroll = await targetPage.evaluate(() => ({ top: scrollY, wheels: (globalThis as any).nativeWheelStats.count, height: innerHeight }));
    expect(stitched.output.width).toBe(stitched.region.width);
    expect(Math.abs(stitched.output.height - (stitched.region.height + scroll.top * geometry.scale))).toBeLessThanOrEqual(2);
    const history = await main.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value.length).toBe(1);
    const workers = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.getTitle() === 'EasyShot private window frame worker').length);
    expect(workers).toBe(0);
    const comparisons = await main.evaluate(async ({ output, reference, region, samples }) => {
      const decode = async (url: string) => {
        const image = new Image(); await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('PNG decode failed')); image.src = url; });
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); return { canvas, context };
      };
      const stitched = await decode(output), doc = await decode(reference), first = await decode(samples[0].dataUrl), last = await decode(samples.at(-1).dataUrl);
      const matches: number[] = [], sourcePreservation: number[] = [];
      for (const fraction of [.1, .3, .6, .85]) {
        let x = Math.round(stitched.canvas.width * .4), y = Math.round(stitched.canvas.height * fraction);
        x += (3 - ((x + region.x) % 6) + 6) % 6; y += (3 - ((y + region.y) % 6) + 6) % 6;
        const actual = stitched.context.getImageData(x, y, 1, 1).data, expected = doc.context.getImageData(x + region.x, y + region.y, 1, 1).data;
        matches.push(Math.max(...[0, 1, 2].map(i => Math.abs(actual[i] - expected[i]))));
      }
      for (const [tile, y] of [[first, 12], [last, stitched.canvas.height - 12]] as const) {
        const actual = stitched.context.getImageData(12, y, 1, 1).data;
        const expected = tile.context.getImageData(12, tile === first ? 12 : last.canvas.height - 12, 1, 1).data;
        sourcePreservation.push(Math.max(...[0, 1, 2, 3].map(i => Math.abs(actual[i] - expected[i]))));
      }
      return { matches, sourcePreservation };
    }, { output: stitched.captured.dataUrl, reference: reference.dataUrl, region: stitched.region, samples: stitched.samples });
    expect(comparisons.matches.every((error: number) => error <= 20), JSON.stringify(comparisons)).toBe(true);
    expect(comparisons.sourcePreservation).toEqual([0, 0]);
    const audit = await app.evaluate(() => (globalThis as any).windowStitchMetadataAudit);
    expect(audit.length).toBeGreaterThanOrEqual(1); expect(audit.every((size: number) => size === 0)).toBe(true);
    const report = { scope: 'owned-window-only', audio: false, camera: false, clipboard: false, sourceId,
      scale: geometry.scale, source: { width: stitched.preview.width, height: stitched.preview.height }, region: stitched.region,
      offsets: stitched.offsets, scroll, output: stitched.output, comparisons, metadataCalls: audit.length, workersAfterStop: workers,
      occludingOwnedWindowVisible: true, capturedUnderlayPixel: stitched.markerPixel, cursorPixels: stitched.cursorPixels };
    await writeFile(info.outputPath('window-stitch-acceptance.json'), JSON.stringify(report, null, 2));
    const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'window-stitch-acceptance.json'), JSON.stringify(report, null, 2));
    await writeFile(join(artifacts, 'window-stitch.png'), Buffer.from(stitched.captured.dataUrl.split(',')[1], 'base64'));
  } finally {
    await app.evaluate(({ dialog }) => {
      // Normal application shutdown stops both the worker and native helper.
      dialog.showMessageBoxSync = () => 1;
    }).catch(() => {});
    const main = app.windows().find(page => page.url().includes('/dist/index.html'));
    await main?.evaluate(() => window.easyshot.stopAutoScroll()).catch(() => {});
    await target?.close().catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
