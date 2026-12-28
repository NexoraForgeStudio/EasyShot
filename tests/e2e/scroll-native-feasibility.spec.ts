import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findDirectionalScrollOffset } from '../../src/shared/scroll';
import { setup, finish } from './annotation-fixture';

interface Sample { width: number; height: number; pixels: string }
const pixels = (sample: Sample) => ({ width: sample.width, height: sample.height, data: new Uint8ClampedArray(Buffer.from(sample.pixels, 'base64')) });
function difference(a: Sample, b: Sample) {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  const left = pixels(a).data, right = pixels(b).data;
  let total = 0, changed = 0;
  for (let i = 0; i < left.length; i += 4) {
    let largest = 0;
    for (let c = 0; c < 3; c++) { const error = Math.abs(left[i + c] - right[i + c]); total += error; largest = Math.max(largest, error); }
    if (largest > 20) changed++;
  }
  return { meanChannelError: total / (a.width * a.height * 3), changedPixels: changed };
}
async function paint(page: Page, offset: number) {
  await page.evaluate(async offset => {
    const canvas = document.querySelector('canvas')!;
    canvas.width = innerWidth; canvas.height = innerHeight;
    const context = canvas.getContext('2d')!;
    for (let y = 0; y < canvas.height; y += 8) for (let x = 0; x < canvas.width; x += 8) {
      const seed = Math.imul((y + offset) / 8 + 13, 2654435761) ^ Math.imul(x / 8 + 11, 1597334677);
      context.fillStyle = `rgb(${32 + ((seed >>> 8) % 192)},${32 + ((seed >>> 16) % 192)},${32 + ((seed >>> 24) % 192)})`;
      context.fillRect(x, y, 8, 8);
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, offset);
}

test('native screen feasibility measures underlay exclusion, repeat demand and scroll alignment without retaining desktop pixels', async ({}, info) => {
  test.skip(process.env.EASYSHOT_NATIVE_SCROLL !== '1', 'Opt-in physical capture probe; only owned ROI pixels are returned or retained in memory.');
  test.skip(process.platform !== 'darwin', 'The existing native acquisition candidate requires macOS 13+.');
  const { app, root } = await setup(false, false, []);
  let target: ElectronApplication | undefined;
  try {
    const permission = await app.evaluate(({ systemPreferences }) => systemPreferences.getMediaAccessStatus('screen'));
    expect(permission, 'Screen Recording must already be granted; this probe never requests or changes it').toBe('granted');
    target = await electron.launch({ args: [join(process.cwd(), 'tests/e2e/scroll-native-target.cjs')], env: { ...process.env, EASYSHOT_PROBE_DATA: join(root, 'native-probe-target') } });
    const targetPage = await target.firstWindow();
    await paint(targetPage, 0);
    const bounds = await target.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds());
    const roi = { x: bounds.x + 32, y: bounds.y + 32, width: 576, height: 416 };
    const reference = async (): Promise<Sample> => {
      const png = await target!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage({ x: 32, y: 32, width: 576, height: 416 })).toDataURL());
      return app.evaluate(({ nativeImage }, png) => {
        const image = nativeImage.createFromDataURL(png).resize({ width: 576, height: 416, quality: 'best' });
        return { ...image.getSize(), pixels: image.toBitmap().toString('base64') };
      }, png);
    };
    const before = await reference();
    const geometry = await app.evaluate(async ({ BrowserWindow, screen }, roi) => {
      const display = screen.getDisplayMatching(roi);
      if (roi.x < display.bounds.x || roi.y < display.bounds.y || roi.x + roi.width > display.bounds.x + display.bounds.width || roi.y + roi.height > display.bounds.y + display.bounds.height) throw new Error('Owned probe ROI must fit one display');
      BrowserWindow.getAllWindows().forEach(window => window.hide());
      const overlay = new BrowserWindow({ x: roi.x + 128, y: roi.y + 80, width: 180, height: 100, frame: false, hasShadow: false, webPreferences: { sandbox: true, contextIsolation: true } });
      overlay.setAlwaysOnTop(true, 'screen-saver');
      await overlay.loadURL('data:text/html,<html style="background:rgb(255,0,200)"></html>');
      return { id: String(display.id), bounds: display.bounds, scaleFactor: display.scaleFactor, displayCount: screen.getAllDisplays().length };
    }, roi);
    const baseline = await app.evaluate(async ({ desktopCapturer, nativeImage }, { roi, geometry }) => {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(geometry.bounds.width * geometry.scaleFactor), height: Math.round(geometry.bounds.height * geometry.scaleFactor) } });
      const source = sources.find(source => source.display_id === geometry.id);
      if (!source) throw new Error('Probe display source is missing');
      const size = source.thumbnail.getSize(), sx = size.width / geometry.bounds.width, sy = size.height / geometry.bounds.height;
      const image = source.thumbnail.crop({ x: Math.round((roi.x - geometry.bounds.x) * sx), y: Math.round((roi.y - geometry.bounds.y) * sy), width: Math.round(roi.width * sx), height: Math.round(roi.height * sy) }).resize({ width: roi.width, height: roi.height, quality: 'best' });
      return { ...image.getSize(), pixels: nativeImage.createFromBuffer(image.toPNG()).toBitmap().toString('base64') };
    }, { roi, geometry });
    const unfiltered = difference(before, baseline);
    expect(unfiltered.changedPixels, 'Control baseline must really cover the owned underlay').toBeGreaterThan(10000);
    await app.evaluate(async ({ nativeImage }, { roi, geometry, module, binary }) => {
      const { RecordingScreen } = await import(module);
      const capture = new RecordingScreen(binary);
      const state = { capture, count: 0, frame: undefined, error: '' };
      Reflect.set(globalThis, '__gs3NativeProbe', state);
      await capture.start(geometry.id, 15, (bytes: Uint8Array) => {
        const full = nativeImage.createFromBuffer(Buffer.from(bytes)), size = full.getSize();
        const sx = size.width / geometry.bounds.width, sy = size.height / geometry.bounds.height;
        const image = full.crop({ x: Math.round((roi.x - geometry.bounds.x) * sx), y: Math.round((roi.y - geometry.bounds.y) * sy), width: Math.round(roi.width * sx), height: Math.round(roi.height * sy) }).resize({ width: roi.width, height: roi.height, quality: 'best' });
        Reflect.set(state, 'frame', { ...image.getSize(), pixels: image.toBitmap().toString('base64') }); state.count++;
      }, (error: Error) => { state.error = error.message; }, true);
    }, { roi, geometry, module: pathToFileURL(join(process.cwd(), 'dist-electron/electron/recording-screen.js')).href, binary: join(process.cwd(), `vendor/input/${process.platform}-${process.arch}/easyshot-recording-screen`) });
    const read = () => app.evaluate((): Sample => {
      const state = Reflect.get(globalThis, '__gs3NativeProbe');
      if (state.error) throw new Error(state.error);
      if (!state.frame) throw new Error('Native probe has no frame');
      return state.frame;
    });
    const first = await read(), filtered = difference(before, first);
    expect(filtered.meanChannelError, 'Excluded controls must reveal actual underlying content, not a black or transparent patch').toBeLessThan(8);
    const next = async () => {
      const count = await app.evaluate(() => { const state = Reflect.get(globalThis, '__gs3NativeProbe'); state.capture.next(); return state.count; });
      await expect.poll(() => app.evaluate(() => { const state = Reflect.get(globalThis, '__gs3NativeProbe'); if (state.error) throw new Error(state.error); return state.count; }), { timeout: 8000 }).toBeGreaterThan(count);
      return read();
    };
    const repeat = await next();
    expect(findDirectionalScrollOffset(pixels(first), pixels(repeat), 'vertical').offset).toBe(0);
    await paint(targetPage, 32);
    const second = await next(), secondReference = await reference();
    expect(findDirectionalScrollOffset(pixels(first), pixels(second), 'vertical').offset).toBe(32);
    expect(difference(secondReference, second).meanChannelError).toBeLessThan(8);
    await paint(targetPage, 0);
    const reversed = await next();
    expect(findDirectionalScrollOffset(pixels(second), pixels(reversed), 'vertical').offset).toBe(-32);
    const metrics = { displayCount: geometry.displayCount, scaleFactor: geometry.scaleFactor, roi: { width: roi.width, height: roi.height }, unfiltered, filtered, repeatOffset: 0, forwardOffset: 32, reverseOffset: -32, encoding: 'existing JPEG 0.92; not a lossless screenshot transport', crossDisplaySynchronizationVerified: false };
    await info.attach('native-scroll-feasibility-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(JSON.stringify(metrics));
  } finally {
    try { await app.evaluate(async () => { await Reflect.get(globalThis, '__gs3NativeProbe')?.capture.stop(); }); }
    finally { try { await target?.close(); } finally { await finish(app, root); } }
  }
});
