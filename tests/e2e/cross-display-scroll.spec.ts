import { test, expect } from '@playwright/test';
import { setup, finish, startCapture } from './annotation-fixture';

test('cross-display scrolling normalizes mixed DPI and stitches exact content across the display seam without retaining intermediate frames', async () => {
  const { app, page, root } = await setup();
  try {
    const frames = await page.evaluate(() => [0, 43].map(offset => [1, 2].map((scale, display) => {
      const c = document.createElement('canvas');c.width = 64 * scale;c.height = 120 * scale;const ctx = c.getContext('2d')!, image = ctx.createImageData(c.width, c.height);
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const seed = Math.imul(Math.floor(y / scale) + offset + 13, 2654435761) ^ Math.imul(Math.floor(x / scale) + display * 64 + 11, 1597334677);
        image.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * c.width + x) * 4);
      }
      ctx.putImageData(image, 0, 0);return c.toDataURL();
    })));
    await app.evaluate(({ screen, desktopCapturer, nativeImage, systemPreferences }, frames) => {
      const base = screen.getAllDisplays()[0], displays = [1, 2].map((id, i) => ({ ...base, id, bounds: { x: -64 + i * 64, y: 0, width: 64, height: 120 }, size: { width: 64, height: 120 }, scaleFactor: id }));
      screen.getAllDisplays = () => displays;systemPreferences.getMediaAccessStatus = () => 'granted';
      // Each display is captured at its own pixel size now, so one capture round is one request per
      // distinct size: 64x120 for display 1 and 128x240 for display 2. Round 1 is the next frame.
      const sizes = displays.map(d => `${Math.ceil(d.size.width * d.scaleFactor)}x${Math.ceil(d.size.height * d.scaleFactor)}`);
      let round = 0, started = false;
      desktopCapturer.getSources = async options => {
        const { width, height } = options.thumbnailSize ?? { width: 0, height: 0 };
        if (width === 320) return [];
        const index = Math.max(0, sizes.indexOf(`${width}x${height}`));
        if (index === 0) { if (started) round++; else started = true; }
        return displays.map((d, i) => ({ id: `screen:${d.id}:0`, display_id: String(d.id), name: `Display ${d.id}`, thumbnail: nativeImage.createFromDataURL(frames[Math.min(round, 1)][i]), appIcon: null }));
      };
    }, frames);
    await startCapture(page, '滚动截图');await page.getByRole('button', { name: '更多来源', exact: true }).click();await page.getByRole('tab', { name: '屏幕', exact: true }).click();
    await page.getByRole('button', { name: '选择跨显示器桌面', exact: true }).click();await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
    await expect(page.getByRole('button', { name: '开始自动滚动', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '开始滚动截图', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '开始拼接', exact: true }).click();await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '43 行' })).toBeVisible();
    const history = await page.evaluate(() => window.easyshot.history());expect(history.ok && history.value.length).toBe(0);
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();await expect(page.getByTestId('image-dimensions')).toHaveText('128 × 163 px');
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const pixels = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 128, 163).data;
      for (let y = 0; y < 163; y++) for (let x = 0; x < 128; x++) {
        const seed = Math.imul(y + 13, 2654435761) ^ Math.imul(x + 11, 1597334677), at = (y * 128 + x) * 4;
        if (pixels[at] !== (seed >>> 8) % 240 || pixels[at + 1] !== (seed >>> 16) % 240 || pixels[at + 2] !== (seed >>> 24) % 240) return false;
      }
      return true;
    })).toBe(true);
  } finally { await finish(app, root); }
});

test('display reconfiguration with unchanged overall dimensions rejects new frames without corrupting the assembled preview', async () => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ screen, desktopCapturer, nativeImage, systemPreferences }) => {
      const base = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...base, id: 1, bounds: { x: 0, y: 0, width: 64, height: 120 }, size: { width: 64, height: 120 }, scaleFactor: 1 }];
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'screen:1:0', display_id: '1', name: 'Test', appIcon: null, thumbnail: nativeImage.createFromBitmap(Buffer.alloc(64 * 120 * 4, 255), { width: 64, height: 120 }) }];
    });
    await startCapture(page, '滚动截图');await page.getByRole('button', { name: '更多来源', exact: true }).click();await page.getByRole('tab', { name: '屏幕', exact: true }).click();
    await page.getByRole('button', { name: '选择跨显示器桌面', exact: true }).click();await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
    await page.getByRole('button', { name: '开始拼接', exact: true }).click();await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
    await app.evaluate(({ screen }) => {const original = screen.getAllDisplays;screen.getAllDisplays = () => original().map(d => ({ ...d, scaleFactor: 2 }));});
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();await expect(page.getByRole('alert')).toContainText('显示器');
    await expect(page.getByText('已拼接 1 帧', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});
