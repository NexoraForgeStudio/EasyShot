import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('opt-in owned fixed controls and embedded reverse scrolling produce an exact cursor-free content PNG', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_COMPLEX_SCROLL !== 'owned-window-only',
    'Separate owned-window complex capture/input consent required');
  test.setTimeout(120000);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-live-complex-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  let target: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const main = await app.firstWindow();
    await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const bundle = await build({ entryPoints: ['tests/windows-live-complex-scroll.browser.ts'], bundle: true, write: false,
      format: 'iife', globalName: 'ComplexScroll', footer: { js: 'globalThis.ComplexScroll = ComplexScroll;' } });
    await main.addInitScript({ content: bundle.outputFiles[0].text }); await main.reload();
    await main.evaluate(() => window.easyshot.setQuickAccessEnabled(false));
    target = await electron.launch({ args: [resolve('tests/e2e/windows-complex-scroll-target.cjs')],
      env: { ...process.env, EASYSHOT_COMPLEX_TARGET_DATA: join(root, 'target') } });
    const targetPage = await target.firstWindow();
    await expect(targetPage.locator('main canvas')).toBeVisible();
    const geometry = await target.evaluate(({ screen }) => {
      const window = (globalThis as any).ownedComplexWindow, bounds = window.getBounds(), display = screen.getPrimaryDisplay();
      if (bounds.x < display.bounds.x || bounds.y < display.bounds.y || bounds.x + bounds.width > display.bounds.x + display.bounds.width
        || bounds.y + bounds.height > display.bounds.y + display.bounds.height) throw new Error('Owned target must fit primary display');
      const handle = window.getNativeWindowHandle();
      return { id: handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()), scale: display.scaleFactor };
    });
    const reference = await targetPage.evaluate(() => (globalThis as any).complexReference());
    const sourceId = await app.evaluate(async ({ desktopCapturer }, id) => {
      const original = desktopCapturer.getSources.bind(desktopCapturer), calls: any[] = [];
      Object.assign(globalThis, { complexCaptureAudit: calls });
      desktopCapturer.getSources = async options => {
        if (options.types.some(type => type !== 'window') || options.thumbnailSize?.width !== 0 || options.thumbnailSize?.height !== 0) {
          throw new Error('Owned-only scope forbids desktop or window-thumbnail capture');
        }
        calls.push(options.types); return original(options);
      };
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      const source = sources.find(source => source.id.split(':')[1] === id);
      if (!source) throw new Error('Owned target unavailable'); return source.id;
    }, geometry.id);
    await main.evaluate(id => (window as any).ComplexScroll.prepare(id), sourceId);
    await writeFile(info.outputPath('complex-checkpoint.json'), JSON.stringify({ phase: 'prepared', reference: { ...reference, dataUrl: undefined } }));
    const wheelTo = async (position: number) => {
      const previous = await targetPage.locator('main').evaluate(element => element.scrollTop);
      await targetPage.mouse.move(reference.viewport.x + reference.viewport.width / 2, reference.viewport.y + reference.viewport.height / 2);
      await targetPage.mouse.wheel(0, position - previous);
      await expect.poll(() => targetPage.locator('main').evaluate(element => element.scrollTop)).toBe(position);
      await targetPage.waitForTimeout(180);
      expect(await targetPage.evaluate(() => scrollY)).toBe(0);
    };
    await wheelTo(280);
    const detected = await main.evaluate(() => (window as any).ComplexScroll.detect());
    await writeFile(info.outputPath('complex-checkpoint.json'), JSON.stringify({ phase: 'detected', detected }));
    expect(detected.offset).toBe(80 * geometry.scale);
    expect(detected.region.width).toBe(reference.width);
    expect(detected.region.height).toBe(reference.viewport.height * geometry.scale);
    expect(Math.abs(detected.region.x - reference.viewport.x * geometry.scale)).toBeLessThanOrEqual(4);
    expect(Math.abs(detected.region.y - reference.viewport.y * geometry.scale)).toBeLessThanOrEqual(4);
    await wheelTo(200);
    const initial = await main.evaluate(() => (window as any).ComplexScroll.begin());
    let min = 200, max = 200, count = 1;
    const visits: any[] = [];
    for (const position of [280, 360, 280, 200, 120, 40, 120, 200, 440]) {
      const span = max - min; min = Math.min(min, position); max = Math.max(max, position);
      if (max - min > span) count++;
      await wheelTo(position);
      const frame = await main.evaluate(() => (window as any).ComplexScroll.next());
      expect(frame.count).toBe(count);
      expect(frame.width).toBe(initial.width);
      expect(frame.height).toBe(initial.height + (max - min) * geometry.scale);
      visits.push({ position, ...frame });
      await writeFile(info.outputPath('complex-checkpoint.json'), JSON.stringify({ phase: 'capturing', detected, visits }));
    }
    expect(await main.evaluate(() => window.easyshot.history())).toMatchObject({ ok: true, value: [] });
    const finished = await main.evaluate(() => (window as any).ComplexScroll.finish());
    const verified = await main.evaluate(async ({ actual, reference, start }) => {
      const decode = async (src: string) => {
        const image = new Image(); await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('PNG decode failed')); image.src = src; });
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); return { canvas, context };
      };
      const output = await decode(actual), referenceImage = await decode(reference);
      const a = output.context.getImageData(0, 0, output.canvas.width, output.canvas.height).data;
      const b = referenceImage.context.getImageData(0, start, output.canvas.width, output.canvas.height).data;
      let changed = 0, largest = 0, cursorPixels = 0;
      for (let i = 0; i < a.length; i += 4) {
        const error = Math.max(...[0, 1, 2, 3].map(channel => Math.abs(a[i + channel] - b[i + channel])));
        if (error) changed++; largest = Math.max(largest, error);
        if ([0, 1, 2].every(channel => a[i + channel] > 240) || [0, 1, 2].every(channel => a[i + channel] < 16)) cursorPixels++;
      }
      return { width: output.canvas.width, height: output.canvas.height, changed, largest, cursorPixels };
    }, { actual: finished.captured.dataUrl, reference: reference.dataUrl, start: min * geometry.scale });
    expect(verified.changed, JSON.stringify(verified)).toBe(0);
    expect(verified.cursorPixels).toBe(0);
    const history = await main.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value.length).toBe(1);
    const audit = await app.evaluate(() => (globalThis as any).complexCaptureAudit);
    expect(audit).toEqual([['window']]);
    const report = { scope: 'owned-window-only', nativeAcquisition: 'WGC', embeddedScrolling: true, bodyScroll: 0,
      fixedEdges: detected, scale: geometry.scale, visits, verified, historyCount: 1, sourceMetadataCalls: audit.length,
      desktopCaptured: false, audio: false, camera: false, clipboard: false };
    await writeFile(info.outputPath('complex-window-acceptance.json'), JSON.stringify(report, null, 2));
    const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'complex-window-acceptance.json'), JSON.stringify(report, null, 2));
    await writeFile(join(artifacts, 'complex-window.png'), Buffer.from(finished.captured.dataUrl.split(',')[1], 'base64'));
  } catch (error) {
    await writeFile(info.outputPath('complex-failure.txt'), String(error)).catch(() => {});
    throw error;
  } finally {
    await app.windows().find(page => page.url().includes('/dist/index.html'))?.evaluate(() => window.easyshot.stopAutoScroll()).catch(() => {});
    await target?.close().catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(error =>
      console.error('Owned test temporary data cleanup failed:', String(error)));
  }
});
