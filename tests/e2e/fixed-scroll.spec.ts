import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'node:path';
import { setup, finish, stubDirectScroll, startCapture, saveImageFile } from './annotation-fixture';

function thumbnail(width: number, height: number) {
  const scale = Math.min(1, 220 / width, 280 / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
async function prepare(app: ElectronApplication, page: Page, kind: 'browser' | 'chat' | 'code') {
  await stubDirectScroll(app);
  const result = await app.evaluate(async ({ BrowserWindow }, kind) => {
    const fixture = new BrowserWindow({ width: 320, height: 240, useContentSize: true, show: false, webPreferences: { backgroundThrottling: false } });
    try {
      await fixture.loadURL('data:text/html,' + encodeURIComponent(`<html><style>*{box-sizing:border-box}body{margin:0;background:#314559;overflow:hidden}header,footer,aside{position:fixed;color:white;font:12px sans-serif}header{top:0;left:0;height:24px;width:100%;padding:4px}footer{bottom:0;height:16px;width:100%}aside{left:0;top:24px;width:48px;bottom:16px}main{position:fixed;left:48px;right:20px;top:24px;bottom:16px;overflow:hidden}canvas{display:block;image-rendering:pixelated}</style><header>${kind} · workspace</header><aside>Nav<br>One<br>Two<br>Three</aside><main><canvas width="252" height="1000"></canvas></main><footer>Ready · local</footer></html>`));
      await fixture.webContents.executeJavaScript(`(() => {
        const canvas = document.querySelector('canvas'), context = canvas.getContext('2d'), image = context.createImageData(252, 1000);
        for (let y = 0; y < 1000; y++) for (let x = 0; x < 252; x++) {
          const seed = Math.imul(y + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
          image.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * 252 + x) * 4);
        }
        context.putImageData(image, 0, 0); context.font = ${JSON.stringify(kind === 'code' ? '11px monospace' : '12px sans-serif')};
        for (let y = 0; y < 1000; y += 32) {
          context.fillStyle = ${JSON.stringify(kind === 'chat' ? '#d8eee8' : '#ffffff')}; context.fillRect(12, y + 4, 220, 20);
          context.fillStyle = '#202832'; context.fillText(${JSON.stringify(kind)} + ' row ' + y + ' reference ' + (y * 17 + 3), 16, y + 18);
        }
        // Endpoint colors isolate seam correctness from platform color-profile rounding.
        const exact = context.getImageData(0, 0, 252, 1000);
        for (let at = 0; at < exact.data.length; at++) if (at % 4 !== 3) exact.data[at] = exact.data[at] < 128 ? 0 : 255;
        context.putImageData(exact, 0, 0);
      })()`);
      fixture.setContentSize(320, 326);
      await fixture.webContents.executeJavaScript('(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); })()');
      const expected = (await fixture.webContents.capturePage({ x: 48, y: 24, width: 252, height: 286 })).toDataURL();
      fixture.setContentSize(320, 240);
      const frames: string[] = [];
      for (const offset of [0, 43, 86]) {
        await fixture.webContents.executeJavaScript(`(async () => { document.querySelector('main').scrollTop = ${offset}; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); })()`);
        frames.push((await fixture.webContents.capturePage()).toDataURL());
      }
      return { frames, expected };
    } finally { fixture.destroy(); }
  }, kind);
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }, { frames, module }) => {
    const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
    ScrollInput.prototype.bounds = async () => ({ x: 0, y: 0, width: 320, height: 240 });
    systemPreferences.getMediaAccessStatus = () => 'granted';
    process.env.EASYSHOT_FIXED_FRAME = '0';
    desktopCapturer.getSources = async () => [{
      id: 'window:101:0', name: 'Fixed content fixture', display_id: '', appIcon: null,
      thumbnail: nativeImage.createFromDataURL(frames[Number(process.env.EASYSHOT_FIXED_FRAME)]),
    }];
  }, { frames: result.frames, module: new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href });
  await startCapture(page, '滚动截图');
  await page.getByRole('button', { name: '更多来源', exact: true }).click();
  await page.getByRole('button', { name: '选择 Fixed content fixture', exact: true }).click();
  await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
  await page.getByText('高级选项', { exact: true }).click();
  await page.getByLabel('采集方式', { exact: true }).selectOption('frames');
  const scale = await app.evaluate(({ nativeImage }, png) => nativeImage.createFromDataURL(png).getSize().width / 320, result.frames[0]);
  return { expected: result.expected, scale };
}

for (const kind of ['browser', 'chat', 'code'] as const) {
  test(`${kind} fixed-edge candidates require confirmation and actual saved PNG preserves every retained content pixel`, async ({}, info) => {
    const { app, page, root } = await setup(false, false, []);
    try {
      const { expected, scale } = await prepare(app, page, kind);
      if (kind === 'chat') {
        for (const [key, value] of [['x', 8], ['y', 8], ['width', 304], ['height', 224]] as const) await page.getByLabel(`拼接区域${key}`, { exact: true }).fill(String(value * scale));
      }
      await app.evaluate(() => { process.env.EASYSHOT_FIXED_FRAME = '1'; });
      await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
      await expect(page.getByTestId('fixed-edge-candidate')).toBeVisible();
      await expect(page.locator('.scroll-region-preview')).toHaveCSS('overflow', 'hidden');
      await expect(page.getByLabel('拼接区域width')).toHaveValue(String((kind === 'chat' ? 304 : 320) * scale));
      await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toBeDisabled();
      await page.screenshot({ path: info.outputPath('fixed-edge-confirmation.png') });
      expect(await page.evaluate(async () => { const result = await window.easyshot.history(); return result.ok && result.value.length; })).toBe(0);
      await page.getByRole('button', { name: '确认排除固定边缘', exact: true }).click();
      for (const [key, value] of [['x', 48], ['y', 24], ['width', 252], ['height', 200]] as const) await expect(page.getByLabel(`拼接区域${key}`, { exact: true })).toHaveValue(String(value * scale));
      await page.getByRole('button', { name: '开始拼接', exact: true }).click();
      await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
      await app.evaluate(() => { process.env.EASYSHOT_FIXED_FRAME = '2'; });
      await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
      await expect(page.getByText('已拼接 2 帧', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
      await expect(page.getByTestId('image-dimensions')).toHaveText(`${252 * scale} × ${286 * scale} px`);
      const saved = join(root, 'fixed-result.png');
      await app.evaluate(({ dialog }, saved) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved }); }, saved);
      await saveImageFile(page);
      await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
      expect(await app.evaluate(({ nativeImage }, { saved, expected, scale }) => {
        const actual = nativeImage.createFromPath(saved), reference = nativeImage.createFromDataURL(expected);
        const a = actual.toBitmap(), b = reference.toBitmap(), differences = [];
        let changed = 0;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { changed++; if (differences.length < 5) differences.push({ x: Math.floor(i / 4) % (252 * scale), y: Math.floor(i / 4 / (252 * scale)), channel: i % 4, actual: a[i], expected: b[i] }); }
        return { dimensions: actual.getSize(), reference: reference.getSize(), changed, differences };
      }, { saved, expected, scale })).toEqual({ dimensions: { width: 252 * scale, height: 286 * scale }, reference: { width: 252 * scale, height: 286 * scale }, changed: 0, differences: [] });
    } finally { await finish(app, root); }
  });

}

test('confirmed edges also feed manual continuous capture without requiring native scrolling input', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const { expected, scale } = await prepare(app, page, 'code');
    await page.getByLabel('采集方式', { exact: true }).selectOption('continuous');
    await app.evaluate(() => { process.env.EASYSHOT_FIXED_FRAME = '1'; });
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await expect(page.getByRole('button', { name: '开始滚动截图', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '确认排除固定边缘', exact: true }).click();
    const opened = app.waitForEvent('window');
    await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
    const monitor = await opened;
    await expect(monitor.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    await app.evaluate(() => { process.env.EASYSHOT_FIXED_FRAME = '2'; });
    await expect.poll(() => monitor.getByRole('img', { name: '长截图实时预览', exact: true })
      .evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight })))
      .toEqual(thumbnail(252 * scale, 243 * scale));
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click();
    // A 150% display makes 243 DIP content rows 364.5 device rows, and the crop the reference below is built
    // with truncates the same way the canvas does; a label cannot promise half a pixel.
    await expect(page.getByTestId('image-dimensions')).toHaveText(`${Math.floor(252 * scale)} × ${Math.floor(243 * scale)} px`);
    const exported = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    expect(await app.evaluate(({ nativeImage }, { expected, exported, scale }) =>
      nativeImage.createFromDataURL(exported).toBitmap().equals(nativeImage.createFromDataURL(expected).crop({ x: 0, y: 43 * scale, width: 252 * scale, height: 243 * scale }).toBitmap()), { expected, exported, scale })).toBe(true);
  } finally { await finish(app, root); }
});

test('unchanged detection reports an error and discarding a valid candidate keeps the original selection', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const { scale } = await prepare(app, page, 'browser');
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('滚动');
    await expect(page.getByTestId('fixed-edge-candidate')).toHaveCount(0);
    await expect(page.getByLabel('拼接区域width')).toHaveValue(String(320 * scale));
    await app.evaluate(() => { process.env.EASYSHOT_FIXED_FRAME = '1'; });
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await expect(page.getByTestId('fixed-edge-candidate')).toBeVisible();
    await page.getByRole('button', { name: '保留原区域', exact: true }).click();
    await expect(page.getByTestId('fixed-edge-candidate')).toHaveCount(0);
    await expect(page.getByLabel('拼接区域width')).toHaveValue(String(320 * scale));
    await expect(page.getByLabel('拼接区域height')).toHaveValue(String(240 * scale));
    await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toBeEnabled();
  } finally { await finish(app, root); }
});
