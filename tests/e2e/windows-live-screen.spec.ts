import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';
import { regionPixels } from '../../src/shared/desktop';
import { dragRegionFraction, regionToolData } from './region-selection';

for (const mode of ['screen', 'region', 'drawing'] as const) {
  test(`opt-in primary ${mode} capture validates real HUD controls and excludes the protected toolbar`, async ({}, info) => {
    test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_CAPTURE !== (mode === 'drawing' ? 'primary-drawing' : 'primary-screen'),
      'Separate primary-screen consent required; ordinary regression cannot capture the desktop');
    test.setTimeout(120000);
    const root = await mkdtemp(join(tmpdir(), 'easyshot-live-primary-'));
    const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
    let main: Awaited<ReturnType<typeof app.firstWindow>> | undefined;
    try {
      main = await app.firstWindow();
      await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
      const bundle = await build({ entryPoints: ['tests/windows-live-screen.browser.ts'], bundle: true, write: false,
        format: 'iife', globalName: 'LivePrimary', footer: { js: 'globalThis.LivePrimary = LivePrimary;' } });
      await main.addInitScript({ content: bundle.outputFiles[0].text }); await main.reload();
      await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
      await main.evaluate(async () => {
        const prefs = await window.easyshot.recordingPreferences();
        if (!prefs.ok) throw new Error(prefs.error);
        const saved = await window.easyshot.setRecordingPreferences({ ...prefs.value, microphone: false, camera: false, systemAudio: false, countdownSeconds: 0 });
        if (!saved.ok) throw new Error(saved.error);
        await window.easyshot.setRecordingQuickAccessEnabled(false);
      });
      const target = await app.evaluate(async ({ BrowserWindow, screen, desktopCapturer }, mode) => {
        const display = screen.getPrimaryDisplay();
        const cover = new BrowserWindow({ show: false, frame: false, skipTaskbar: true, alwaysOnTop: true,
          backgroundColor: '#1266cc', webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
        Object.assign(globalThis, { primaryCaptureCover: cover });
        cover.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        cover.webContents.on('will-navigate', event => event.preventDefault());
        cover.setContentProtection(false);
        cover.setBounds(display.bounds);
        cover.setAlwaysOnTop(true, 'screen-saver');
        cover.setIgnoreMouseEvents(true);
        const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#1266cc}canvas{display:block;width:100%;height:100%}</style>
<canvas></canvas><script>
const canvas=document.querySelector('canvas'),c=canvas.getContext('2d');let frames=0;
function draw(){const w=Math.round(innerWidth*devicePixelRatio),h=Math.round(innerHeight*devicePixelRatio);
if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
c.fillStyle='#1266cc';c.fillRect(0,0,w/2,h);c.fillStyle='#22aa55';c.fillRect(w/2,0,w/2,h);
c.fillStyle='white';c.font=Math.round(h*.035)+'px sans-serif';c.fillText('PRIMARY SCREEN TEST — AUDIO AND CAMERA DISABLED',w*.05,h*.1);
const x=w*.12+(performance.now()/1000*105)%(w*.6);c.fillRect(x,h*.45,w*.07,h*.07);
globalThis.primaryPaintStats={frames:++frames,x};requestAnimationFrame(draw)}draw();
</script>`;
        await cover.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        cover.show(); cover.focus();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Test cover did not enter full screen')), 5000);
          cover.once('enter-full-screen', () => { clearTimeout(timer); resolve(); });
          cover.setFullScreen(true);
        });
        await cover.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const bounds = cover.getBounds();
        if (['x', 'y', 'width', 'height'].some(key => Math.abs((bounds as any)[key] - (display.bounds as any)[key]) > 2)) throw new Error('Cover does not fill the selected primary display; capture aborted');
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find(source => source.display_id === String(display.id));
        if (!source) throw new Error('Selected primary source unavailable');
        const physical = screen.dipToScreenRect(null, display.bounds);
        const region = mode !== 'screen' ? { sourceId: source.id, displayId: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor,
          rect: { x: display.bounds.width * .1, y: display.bounds.height * .2, width: display.bounds.width * .8, height: display.bounds.height * .6 } } : undefined;
        return { sourceId: source.id, width: physical.width, height: physical.height, displayId: display.id, bounds: display.bounds, physical, region };
      }, mode);

      let interactiveSelection: unknown;
      if (mode === 'drawing') {
        // The production Windows selection handler now requests zero-sized
        // Electron metadata then samples only the chosen native monitor.
        const openSelection = async () => {
          await main!.evaluate(sourceId => {
            (window as any).liveSelection = undefined;
            void window.easyshot.selectRecordingRegion(sourceId).then(result => { (window as any).liveSelection = result; });
          }, target.sourceId);
          await expect.poll(() => app.windows().some(page => page.url().includes('tool=region'))).toBe(true);
          const overlay = app.windows().find(page => page.url().includes('tool=region'))!;
          await expect(overlay.locator('.region-window')).toBeVisible();
          const data = await regionToolData(overlay);
          expect(data.width).toBe(target.bounds.width); expect(data.height).toBe(target.bounds.height);
          expect(data.imageWidth).toBe(target.width); expect(data.imageHeight).toBe(target.height);
          return overlay;
        };
        const canceledOverlay = await openSelection();
        await canceledOverlay.keyboard.press('Escape').catch(error => {
          // Cancel destroys this actual overlay before Playwright sends keyup.
          if (!canceledOverlay.isClosed()) throw error;
        });
        await expect.poll(() => main!.evaluate(() => (window as any).liveSelection?.ok)).toBe(true);
        expect(await main.evaluate(() => (window as any).liveSelection.value)).toBe(null);
        const overlay = await openSelection();
        await dragRegionFraction(overlay, .1, .2, .8, .6);
        await expect.poll(() => main!.evaluate(() => (window as any).liveSelection !== undefined)).toBe(true);
        const selected = await main.evaluate(() => (window as any).liveSelection);
        expect(selected.ok, selected.error).toBe(true); expect(selected.value).toBeTruthy();
        expect(selected.value.sourceId).toBe(target.sourceId);
        expect(selected.value.displayId).toBe(target.displayId);
        target.region = selected.value;
        const selectedCrop = regionPixels(target.region!.rect, target.bounds, target);
        const expectedCrop = { x: Math.round(target.width * .1), y: Math.round(target.height * .2),
          width: Math.round(target.width * .8), height: Math.round(target.height * .6) };
        for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(selectedCrop[key] - expectedCrop[key])).toBeLessThanOrEqual(2);
        interactiveSelection = { canceled: true, retried: true, region: target.region, expectedCrop, selectedCrop };
        await expect.poll(() => app.windows().some(page => page.url().includes('tool=region'))).toBe(false);
      }
      const started = await main.evaluate(target => (window as any).LivePrimary.startPrimaryScreen(target), target);
      const crop = target.region ? regionPixels(target.region.rect, target.bounds, target) : { x: 0, y: 0, width: target.width, height: target.height };
      expect(started.dimensions).toEqual({ width: crop.width, height: crop.height });
      await expect.poll(() => app.windows().some(page => page.url().includes('tool=record-controls'))).toBe(true);
      const controls = app.windows().find(page => page.url().includes('tool=record-controls'))!;
      await expect(controls.getByRole('button', { name: '暂停录制', exact: true })).toBeVisible();
      // Mark only our real HUD renderer. The marker is click-through and does
      // not alter the actual permission/content-protection implementation.
      await controls.evaluate(() => {
        const marker = document.createElement('div'); marker.id = 'live-protection-marker';
        marker.style.cssText = 'position:fixed;left:8px;top:8px;width:40px;height:40px;background:#ff00ff;z-index:2147483647;pointer-events:none;';
        document.body.append(marker);
      });
      const controlsId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=record-controls'))!.webContents.id);
      const hud = await app.evaluate(async ({ BrowserWindow, screen, app }, { mode, target, controlsId }) => {
        const control = BrowserWindow.getAllWindows().find(window => window.webContents.id === controlsId);
        const cover = (globalThis as any).primaryCaptureCover;
        if (!control || !cover || !control.isVisible()) throw new Error('Real recording HUD is not visible');
        if (mode !== 'screen') {
          const region = target.region!;
          const bounds = control.getBounds();
          control.setBounds({ ...bounds,
            x: Math.round(target.bounds.x + region.rect.x + (region.rect.width - bounds.width) / 2),
            y: Math.round(target.bounds.y + region.rect.y + region.rect.height - bounds.height - 16) });
        }
        control.moveTop();
        const path = process.getBuiltinModule('path');
        const require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
        const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
        const id = (window: any) => { const handle = window.getNativeWindowHandle(); return handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()); };
        const controlId = id(control), coverId = id(cover);
        const order = await new Promise<any[]>((resolve, reject) => process.getBuiltinModule('child_process').execFile(
          nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'desktop'), ['--window-stack', controlId, coverId],
          { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
        if (order.length !== 2 || order[0].id !== controlId || order.some(window => !window.visible || window.minimized)) throw new Error('HUD is not above the opaque cover in native Z order');
        const image = await control.webContents.capturePage();
        const size = image.getSize(), content = control.getContentBounds(), px = Math.round(28 * size.width / content.width), py = Math.round(28 * size.height / content.height);
        const bitmap = image.toBitmap(), offset = (py * size.width + px) * 4;
        return { bounds: screen.dipToScreenRect(control, control.getBounds()), marker: [...bitmap.subarray(offset, offset + 4)], image: image.toPNG().toString('base64'), nativeOrderVerified: true };
      }, { mode, target, controlsId });
      expect(hud.marker[0]).toBeGreaterThan(220); expect(hud.marker[1]).toBeLessThan(30); expect(hud.marker[2]).toBeGreaterThan(220);
      await writeFile(info.outputPath('visible-owned-hud.png'), Buffer.from(hud.image, 'base64'));

      let drawing: { persistentAt: number; transientAt: number; expiredAt: number; clearedAt: number;
        toolbar: { x: number; y: number; width: number; height: number }; nativeOrderVerified: boolean } | undefined;
      if (mode === 'drawing') {
        await controls.getByRole('button', { name: '开始实时标注', exact: true }).click();
        await expect.poll(() => app.windows().some(page => page.url().includes('tool=record-drawing'))).toBe(true);
        const tools = app.windows().find(page => page.url().includes('tool=record-drawing'))!;
        const annotation = app.windows().find(page => page.url().includes('tool=record-annotation'))!;
        await expect(tools.getByRole('toolbar', { name: '实时标注', exact: true })).toBeVisible();
        const toolbar = await app.evaluate(({ BrowserWindow, screen }, target) => {
          const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=record-drawing'))!;
          const bounds = window.getBounds(), region = target.region!;
          window.setBounds({ ...bounds, x: Math.round(target.bounds.x + region.rect.x + (region.rect.width - bounds.width) / 2),
            y: Math.round(target.bounds.y + region.rect.y + 8) });
          window.moveTop();
          return screen.dipToScreenRect(window, window.getBounds());
        }, target);
        await tools.evaluate(() => {
          const marker = document.createElement('div');
          marker.style.cssText = 'position:fixed;left:8px;top:8px;width:40px;height:40px;background:#ff00ff;z-index:2147483647;pointer-events:none;';
          document.body.append(marker);
        });
        const visibleDrawing = await app.evaluate(async ({ BrowserWindow, app }) => {
          const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=record-drawing'))!;
          const cover = (globalThis as any).primaryCaptureCover;
          const id = (window: any) => { const handle = window.getNativeWindowHandle(); return handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()); };
          const windowId = id(window), coverId = id(cover);
          const path = process.getBuiltinModule('path');
          const require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
          const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
          const order = await new Promise<any[]>((resolve, reject) => process.getBuiltinModule('child_process').execFile(
            nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'desktop'), ['--window-stack', windowId, coverId],
            { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
          if (order.length !== 2 || order[0].id !== windowId || order.some(window => !window.visible || window.minimized)) throw new Error('Drawing toolbar is not above the opaque cover');
          const image = await window.webContents.capturePage(), size = image.getSize(), bounds = window.getContentBounds();
          const offset = (Math.round(28 * size.height / bounds.height) * size.width + Math.round(28 * size.width / bounds.width)) * 4;
          return { pixel: [...image.toBitmap().subarray(offset, offset + 4)], image: image.toPNG().toString('base64') };
        });
        expect(visibleDrawing.pixel[0]).toBeGreaterThan(220); expect(visibleDrawing.pixel[1]).toBeLessThan(30); expect(visibleDrawing.pixel[2]).toBeGreaterThan(220);
        await writeFile(info.outputPath('visible-owned-drawing.png'), Buffer.from(visibleDrawing.image, 'base64'));
        await tools.getByRole('button', { name: '矩形', exact: true }).click();
        await expect(tools.getByRole('button', { name: '矩形', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await tools.getByRole('button', { name: '红色', exact: true }).click();
        await tools.getByRole('button', { name: '粗线', exact: true }).click();
        await expect(tools.getByRole('button', { name: '粗线', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await tools.getByLabel('标注保留时间', { exact: true }).selectOption('0');
        const draw = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
          const canvas = annotation.getByLabel('实时标注画布', { exact: true });
          await expect(canvas).toBeVisible();
          const box = await canvas.boundingBox(); if (!box) throw new Error('Missing actual drawing canvas');
          await annotation.mouse.move(box.x + from.x * box.width, box.y + from.y * box.height);
          await annotation.mouse.down();
          await annotation.mouse.move(box.x + to.x * box.width, box.y + to.y * box.height, { steps: 12 });
          await annotation.mouse.up();
          await expect(annotation.getByRole('alert')).toHaveCount(0);
        };
        await draw({ x: .12, y: .2 }, { x: .34, y: .32 });
        await expect.poll(() => main!.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().annotationPhases.includes('end'))).toBe(true);
        await main.waitForTimeout(600);
        const elapsed = () => main!.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().elapsed / 1000);
        const persistentAt = await elapsed();
        await tools.getByRole('button', { name: '直线', exact: true }).click();
        await expect(tools.getByRole('button', { name: '直线', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await tools.getByLabel('标注保留时间', { exact: true }).selectOption('1500');
        await draw({ x: .62, y: .65 }, { x: .86, y: .65 });
        await main.waitForTimeout(650); const transientAt = await elapsed();
        await main.waitForTimeout(1700); const expiredAt = await elapsed();
        await tools.getByRole('button', { name: '清除实时标注', exact: true }).click();
        await expect.poll(() => main!.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().annotationPhases.includes('clear'))).toBe(true);
        await main.waitForTimeout(650); const clearedAt = await elapsed();
        await tools.getByRole('button', { name: '关闭绘图工具栏', exact: true }).click();
        await expect(controls.getByRole('button', { name: '开始实时标注', exact: true })).toBeVisible();
        drawing = { persistentAt, transientAt, expiredAt, clearedAt, toolbar, nativeOrderVerified: true };
      }
      await expect.poll(() => main!.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().elapsed)).toBeGreaterThan(5000);
      await controls.getByRole('button', { name: '暂停录制', exact: true }).click();
      await expect(controls.getByRole('button', { name: '继续录制', exact: true })).toBeVisible();
      const paused = await main.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().elapsed);
      await main.waitForTimeout(800);
      expect(Math.abs((await main.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().elapsed)) - paused)).toBeLessThan(2);
      await controls.getByRole('button', { name: '继续录制', exact: true }).click();
      await expect(controls.getByRole('button', { name: '暂停录制', exact: true })).toBeVisible();
      await expect.poll(() => main!.evaluate(() => (window as any).LivePrimary.snapshotPrimaryScreen().elapsed)).toBeGreaterThan(10000);
      await controls.getByRole('button', { name: '停止并预览', exact: true }).click();
      await expect.poll(() => main!.evaluate(() => Boolean((window as any).LivePrimary.snapshotPrimaryScreen().clip))).toBe(true);
      const recorded = await main.evaluate(() => (window as any).LivePrimary.releasePrimaryScreen());
      expect(recorded.failures).toEqual([]); expect(recorded.tracksStopped).toBe(true);
      await expect.poll(() => app.windows().some(page => /tool=record-(drawing|annotation|controls)/.test(page.url()))).toBe(false);
      expect(recorded.states).toEqual(['recording', 'paused', 'recording', 'finishing', 'finished']);
      const paint = await app.evaluate(async () => {
        const cover = (globalThis as any).primaryCaptureCover;
        const result = await cover.webContents.executeJavaScript('globalThis.primaryPaintStats');
        cover.destroy(); (globalThis as any).primaryCaptureCover = undefined;
        return result;
      });
      await writeFile(info.outputPath('primary-paint.json'), JSON.stringify(paint, null, 2));
      const raw = join(root, 'data', 'recordings', `${recorded.clip.id}.webm`);
      await copyFile(raw, info.outputPath('primary-source.webm'));
      const rawInfo = await promisify(execFile)(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', raw]);
      await writeFile(info.outputPath('primary-source-info.json'), rawInfo.stdout);
      const output = info.outputPath(`live-primary-${mode}.mp4`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      const exported = await main.evaluate(async id => {
        const timer = setTimeout(() => { void window.easyshot.cancelExport(); }, 25000);
        try { return await window.easyshot.exportRecording(id, { format: 'mp4' }); } finally { clearTimeout(timer); }
      }, recorded.clip.id);
      expect(exported.ok, exported.ok ? '' : exported.error).toBe(true);
      const meta = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
      await writeFile(info.outputPath('primary-output-info.json'), JSON.stringify(meta, null, 2));
      const video = meta.streams.find((stream: any) => stream.codec_type === 'video');
      expect(video, 'Export contains no video stream').toBeTruthy();
      expect(video.codec_name).toBe('h264'); expect(video.width).toBe(Math.ceil(crop.width / 2) * 2); expect(video.height).toBe(Math.ceil(crop.height / 2) * 2);
      expect(meta.streams.some((stream: any) => stream.codec_type === 'audio')).toBe(false);
      expect(Number(meta.format.duration)).toBeGreaterThan(9);
      expect(Math.abs(Number(meta.format.duration) - recorded.clip.durationMs / 1000)).toBeLessThan(.7);
      const samples = await main.evaluate(async ({ bytes, crop, physical, hud, drawing }) => {
        const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' }));
        try {
          await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Cannot decode primary test')); video.src = url; });
          await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = 4; });
          const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
          const points = [hud.x + 28 * hud.width / 820, hud.x + hud.width * .25, hud.x + hud.width * .55, hud.x + hud.width * .75];
          const toolbar = points.map(globalX => {
            const x = Math.round(globalX - physical.x - crop.x), y = Math.round(hud.y + hud.height * .35 - physical.y - crop.y);
            if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) throw new Error('HUD sample lies outside selected crop');
            const actual = [...context.getImageData(x, y, 1, 1).data];
            const expected = globalX - physical.x < physical.width / 2 ? [18, 102, 204] : [34, 170, 85];
            return { actual, expected, difference: Math.max(...expected.map((value, i) => Math.abs(value - actual[i]))) };
          });
          const motion: number[] = [];
          for (const at of [1, 4, 8]) {
            await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
            context.drawImage(video, 0, 0);
            const y = Math.round(physical.height * .48 - crop.y);
            const row = context.getImageData(0, y, canvas.width, 1).data, white: number[] = [];
            for (let x = 0; x < canvas.width; x++) if (row[x * 4] > 220 && row[x * 4 + 1] > 220 && row[x * 4 + 2] > 220) white.push(x);
            motion.push(white.length ? white.reduce((a, b) => a + b) / white.length : -1);
          }
          const ink: { at: number; persistent: number; transient: number }[] = [], drawingToolbar: number[][] = [], drawingMotion: number[] = [];
          if (drawing) {
            for (const at of [drawing.persistentAt, drawing.transientAt, drawing.expiredAt, drawing.clearedAt]) {
              await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
              context.drawImage(video, 0, 0);
              const red = (x: number, y: number) => {
                const pixels = context.getImageData(Math.round(canvas.width * x) - 6, Math.round(canvas.height * y) - 6, 13, 13).data;
                let count = 0;
                for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 160 && pixels[i + 1] < 130 && pixels[i + 2] < 130) count++;
                return count;
              };
              ink.push({ at, persistent: red(.23, .2), transient: red(.74, .65) });
              const x = Math.round(drawing.toolbar.x + 28 * drawing.toolbar.width / 780 - physical.x - crop.x);
              const y = Math.round(drawing.toolbar.y + 28 * drawing.toolbar.height / 80 - physical.y - crop.y);
              drawingToolbar.push([...context.getImageData(x, y, 1, 1).data]);
              const row = context.getImageData(0, Math.round(physical.height * .48 - crop.y), canvas.width, 1).data, white: number[] = [];
              for (let x = 0; x < canvas.width; x++) if (row[x * 4] > 220 && row[x * 4 + 1] > 220 && row[x * 4 + 2] > 220) white.push(x);
              drawingMotion.push(white.length ? white.reduce((a, b) => a + b) / white.length : -1);
            }
          }
          return { toolbar, motion, ink, drawingToolbar, drawingMotion };
        } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
      }, { bytes: [...await readFile(output)], crop, physical: target.physical, hud: hud.bounds, drawing });
      await writeFile(info.outputPath('primary-samples.json'), JSON.stringify(samples, null, 2));
      expect(samples.toolbar.every((sample: any) => sample.difference < 35), JSON.stringify(samples.toolbar)).toBe(true);
      expect(samples.motion.every((position: number) => position >= 0)).toBe(true);
      expect(Math.max(...samples.motion) - Math.min(...samples.motion)).toBeGreaterThan(video.width * .05);
      if (drawing) {
        expect(samples.ink[0].persistent, JSON.stringify(samples.ink)).toBeGreaterThan(15);
        expect(samples.ink[0].transient).toBe(0);
        expect(samples.ink[1].persistent).toBeGreaterThan(15); expect(samples.ink[1].transient).toBeGreaterThan(15);
        expect(samples.ink[2].persistent).toBeGreaterThan(15); expect(samples.ink[2].transient).toBe(0);
        expect(samples.ink[3].persistent).toBe(0); expect(samples.ink[3].transient).toBe(0);
        for (const pixel of samples.drawingToolbar) {
          expect(Math.max(...[18, 102, 204].map((expected, index) => Math.abs(expected - pixel[index])))).toBeLessThan(35);
        }
        expect(samples.drawingMotion.every((position: number) => position >= 0)).toBe(true);
        expect(Math.max(...samples.drawingMotion) - Math.min(...samples.drawingMotion)).toBeGreaterThan(video.width * .05);
      }
      const report = JSON.stringify({ scope: 'primary-screen', mode, audio: false, camera: false, target: { displayId: target.displayId, bounds: target.bounds, physical: target.physical },
        crop, capture: recorded.capture, states: recorded.states, tracksStopped: recorded.tracksStopped, hudNativeOrder: hud.nativeOrderVerified,
        interactiveSelection, drawing, annotationPhases: recorded.annotationPhases, inkSamples: samples.ink, drawingToolbarSamples: samples.drawingToolbar, drawingMotion: samples.drawingMotion,
        toolbarExclusionSamples: samples.toolbar, motion: samples.motion, output: { width: video.width, height: video.height, fps: video.avg_frame_rate, frames: video.nb_read_frames, duration: meta.format.duration } }, null, 2);
      await writeFile(info.outputPath('primary-acceptance.json'), report);
      const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
      await copyFile(output, join(artifacts, `live-primary-${mode}.mp4`));
      await copyFile(info.outputPath('visible-owned-hud.png'), join(artifacts, `live-primary-${mode}-hud.png`));
      if (drawing) await copyFile(info.outputPath('visible-owned-drawing.png'), join(artifacts, `live-primary-${mode}-toolbar.png`));
      await writeFile(join(artifacts, `live-primary-${mode}.json`), report);
    } finally {
      await main?.evaluate(() => (window as any).LivePrimary?.releasePrimaryScreen()).catch(() => {});
      await main?.evaluate(() => window.easyshot.cancelExport()).catch(() => {});
      await app.evaluate(({ dialog }) => { (globalThis as any).primaryCaptureCover?.destroy(); dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await app.close(); await rm(root, { recursive: true, force: true });
    }
  });
}
