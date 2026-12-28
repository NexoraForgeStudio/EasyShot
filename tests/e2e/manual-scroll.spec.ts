import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setAutoQuickAccess, startCapture, stubDirectScroll } from './annotation-fixture';

async function prepare(app: ElectronApplication, page: Page, chrome = false, axis: 'vertical' | 'horizontal' = 'vertical') {
  await stubDirectScroll(app);
  const frames = await page.evaluate(({ chrome, axis }) => [0, 43, 86, 700, -43, -86, 129].map(start => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 120;
    const context = canvas.getContext('2d')!, image = context.createImageData(64, 120);
    for (let y = 0; y < 120; y++) for (let x = 0; x < 64; x++) {
      const seed = Math.imul(y + (axis === 'vertical' ? start : 0) + 13, 2654435761) ^ Math.imul(x + (axis === 'horizontal' ? start : 0) + 11, 1597334677);
      image.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * 64 + x) * 4);
    }
    context.putImageData(image, 0, 0);
    if (chrome) {
      context.fillStyle = '#28394a'; context.fillRect(0, 0, 64, 16);
      context.fillRect(0, 108, 64, 12); context.fillRect(0, 16, 12, 92);
    }
    return canvas.toDataURL();
  }), { chrome, axis });
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, BrowserWindow }, { frames, module }) => {
    const main = BrowserWindow.getAllWindows()[0];
    const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
    ScrollInput.prototype.bounds = async () => ({ x: process.env.EASYSHOT_TEST_MOVED ? 1 : 0, y: 0, width: 64, height: 120 });
    for (const method of ['start', 'step', 'stop']) ScrollInput.prototype[method] = async () => { throw new Error('Manual capture must not post native input'); };
    systemPreferences.getMediaAccessStatus = () => process.env.EASYSHOT_TEST_DENIED ? 'denied' : 'granted';
    process.env.EASYSHOT_TEST_READS = '0';
    desktopCapturer.getSources = async options => {
      if (options.thumbnailSize?.width !== 320) {
        process.env.EASYSHOT_TEST_READS = String(Number(process.env.EASYSHOT_TEST_READS) + 1);
        if (BrowserWindow.getAllWindows().length > 1 && main.isVisible()) throw new Error('Main window flashed during capture');
        if (process.env.EASYSHOT_TEST_PENDING) await new Promise(resolve => setTimeout(resolve, 800));
      }
      if (process.env.EASYSHOT_TEST_CLOSED) return [];
      let image = nativeImage.createFromDataURL(frames[Number(process.env.EASYSHOT_TEST_FRAME ?? 0)]);
      if (process.env.EASYSHOT_TEST_RESIZE) image = image.resize({ width: 63 });
      return [{ id: 'window:101:0', name: 'Manual fixture', thumbnail: image, display_id: '', appIcon: null }];
    };
  }, { frames, module: new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href });
  await startCapture(page, '滚动截图');
  await page.getByRole('button', { name: '更多来源', exact: true }).click();
  await page.getByRole('tab', { name: '窗口', exact: true }).click();
  await page.getByRole('button', { name: '选择 Manual fixture', exact: true }).click();
  await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
  await expect(page.getByRole('img', { name: '拖动选择滚动内容区域', exact: true })).toBeVisible();
}
async function open() {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-manual-scroll-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  // A finished capture now shows a Quick Access card by default, and this file counts the windows a
  // manual scroll session owns; the card is covered by quick-access.spec.ts instead.
  await setAutoQuickAccess(page, false);
  return { root, app, page };
}
async function close(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog, BrowserWindow }) => {
    dialog.showMessageBoxSync = () => 1;
    BrowserWindow.getAllWindows()[0]?.webContents.send('easyshot:auto-control', 'cancel');
  });
  await app.close(); await rm(root, { recursive: true, force: true });
}
async function start(app: ElectronApplication, page: Page) {
  const next = app.waitForEvent('window');
  await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
  const monitor = await next;
  await expect(monitor.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
  return monitor;
}
function previewSize(monitor: Page) {
  return monitor.getByRole('img', { name: '长截图实时预览', exact: true })
    .evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight }));
}
function thumbnail(width: number, height: number) {
  const scale = Math.min(1, 220 / width, 280 / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
async function history(page: Page) {
  return page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; });
}

for (const axis of ['vertical', 'horizontal'] as const) {
  for (const method of ['continuous', 'frames'] as const) {
    test(`${method} ${axis} capture extends both ends and revisits accepted content without duplicates`, async () => {
      const { root, app, page } = await open();
      try {
        await prepare(app, page, false, axis);
        const selector = page.getByLabel('拼接方向', { exact: true });
        await expect(selector).toHaveValue('vertical');
        await selector.selectOption(axis);
        await page.getByText('高级选项', { exact: true }).click();
        if (axis === 'horizontal') await expect(page.getByLabel('采集方式').locator('option[value="automatic"]')).toHaveJSProperty('disabled', true);
        let monitor: Page | undefined;
        if (method === 'continuous') monitor = await start(app, page);
        else {
          await page.getByLabel('采集方式').selectOption('frames');
          await page.getByRole('button', { name: '开始拼接', exact: true }).click();
          await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
        }
        let min = 0, max = 0, count = 1;
        for (const [index, startAt] of [[1, 43], [2, 86], [1, 43], [0, 0], [4, -43], [5, -86], [4, -43], [0, 0], [1, 43], [2, 86], [6, 129]]) {
          const span = max - min;
          min = Math.min(min, startAt); max = Math.max(max, startAt);
          if (max - min > span) count++;
          const reads = await app.evaluate((_, index) => { process.env.EASYSHOT_TEST_FRAME = String(index); return Number(process.env.EASYSHOT_TEST_READS); }, index);
          if (monitor) await expect.poll(() => app.evaluate(() => Number(process.env.EASYSHOT_TEST_READS))).toBeGreaterThan(reads + 2);
          else {
            const next = page.getByRole('button', { name: '捕获下一帧', exact: true });
            await next.click();
            await expect.poll(() => app.evaluate(() => Number(process.env.EASYSHOT_TEST_READS))).toBeGreaterThan(reads);
            await expect(next).toBeEnabled();
          }
          if (monitor) await expect.poll(() => previewSize(monitor)).toEqual(axis === 'vertical' ? thumbnail(64, 120 + max - min) : thumbnail(64 + max - min, 120));
          else await expect(page.getByText(`已拼接 ${count} 帧`, { exact: true })).toBeVisible();
          await expect(page.getByRole('alert')).toHaveCount(0);
        }
        expect(await history(page)).toBe(0);
        if (monitor) {
          expect((await monitor.locator('.scroll-monitor').innerText()).trim()).toBe('');
          await monitor.getByRole('img', { name: '长截图实时预览', exact: true }).click();
        } else await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
        const width = axis === 'horizontal' ? 279 : 64, height = axis === 'vertical' ? 335 : 120;
        await expect(page.getByTestId('image-dimensions')).toHaveText(`${width} × ${height} px`);
        expect(await page.getByLabel('截图编辑画布').evaluate((canvas, { axis, width, height }) => {
          const pixels = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height).data;
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const seed = Math.imul(y - (axis === 'vertical' ? 86 : 0) + 13, 2654435761) ^ Math.imul(x - (axis === 'horizontal' ? 86 : 0) + 11, 1597334677);
            const at = (y * width + x) * 4;
            if (pixels[at] !== (seed >>> 8) % 240 || pixels[at + 1] !== (seed >>> 16) % 240 || pixels[at + 2] !== (seed >>> 24) % 240 || pixels[at + 3] !== 255) return false;
          }
          return true;
        }, { axis, width, height })).toBe(true);
        expect(await history(page)).toBe(1);
      } finally { await close(app, root); }
    });
  }
}

test('manual continuous capture keeps the main hidden through pauses, stitches exact pixels and never requires native input', async ({}, info) => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    expect(await page.evaluate(() => typeof Reflect.get(window.easyshot, 'startManualScroll'))).toBe('function');
    const monitor = await start(app, page);
    expect((await monitor.locator('.scroll-monitor').innerText()).trim()).toBe('');
    await monitor.mouse.move(100, 50);
    await expect.poll(async () => ({
      sampling: Number(await app.evaluate(() => process.env.EASYSHOT_TEST_READS)) > 7,
      errors: await page.getByRole('alert').allTextContents(),
      windows: app.windows().length,
    })).toEqual({ sampling: true, errors: [], windows: 2 });
    expect(await (await app.browserWindow(page)).evaluate(window => window.isVisible())).toBe(false);
    await expect.poll(() => previewSize(monitor)).toEqual({ width: 64, height: 120 });
    const step = await page.evaluate(() => window.easyshot.stepAutoScroll());
    expect(!step.ok && step.error).toMatch(/手动|连续/);
    const duplicate = await page.evaluate(() => window.easyshot.startManualScroll('window:101:0', { x: 0, y: 0, width: 64, height: 120 }, { width: 64, height: 120 }));
    expect(duplicate.ok).toBe(false);
    for (const [frame, height] of [[1, 163], [2, 206]]) {
      await app.evaluate((_, index) => { process.env.EASYSHOT_TEST_FRAME = String(index); }, frame);
      await expect.poll(() => previewSize(monitor)).toEqual({ width: 64, height });
    }
    expect(await history(page)).toBe(0);
    const shown = await monitor.getByRole('img', { name: '长截图实时预览', exact: true }).evaluate(image => {
      const preview = image.parentElement!;
      return { width: Math.round(image.getBoundingClientRect().width), panel: Math.round(preview.getBoundingClientRect().width), clipped: image.getBoundingClientRect().height > preview.clientHeight, followed: Math.abs(preview.scrollTop + preview.clientHeight - preview.scrollHeight) <= 1 };
    });
    expect(shown).toEqual({ width: shown.panel, panel: shown.panel, clipped: true, followed: true });
    await monitor.screenshot({ path: info.outputPath('manual-scroll-monitor.png') });
    await page.getByRole('button', { name: '停止并保留', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已停止连续');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    expect(await history(page)).toBe(0);
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 206 px');
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const data = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 64, 206).data;
      for (let y = 0; y < 206; y++) for (let x = 0; x < 64; x++) {
        const seed = Math.imul(y + 13, 2654435761) ^ Math.imul(x + 11, 1597334677), i = (y * 64 + x) * 4;
        if (data[i] !== (seed >>> 8) % 240 || data[i + 1] !== (seed >>> 16) % 240 || data[i + 2] !== (seed >>> 24) % 240) return false;
      }
      return true;
    })).toBe(true);
    expect(await history(page)).toBe(1);
  } finally { await close(app, root); }
});

test('manual cancel discards accepted and in-flight frames without creating history', async () => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    const monitor = await start(app, page);
    const reads = await app.evaluate(() => { process.env.EASYSHOT_TEST_PENDING = '1'; process.env.EASYSHOT_TEST_FRAME = '1'; return Number(process.env.EASYSHOT_TEST_READS); });
    await expect.poll(() => app.evaluate(() => Number(process.env.EASYSHOT_TEST_READS))).toBeGreaterThan(reads);
    await page.getByRole('button', { name: '取消并丢弃', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已取消连续');
    await page.waitForTimeout(1000);
    await expect(page.getByRole('button', { name: '开始滚动截图', exact: true })).toBeEnabled();
    await expect(page.getByRole('img', { name: '长截图实时预览', exact: true })).toHaveCount(0);
    expect(await history(page)).toBe(0);
    expect(app.windows()).toHaveLength(1);
  } finally { await close(app, root); }
});

test('floating finish opens the accepted long image directly and discards an in-flight frame without duplicate history', async ({}, info) => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    const monitor = await start(app, page);
    await app.evaluate(() => { process.env.EASYSHOT_TEST_FRAME = '1'; });
    await expect.poll(() => previewSize(monitor)).toEqual({ width: 64, height: 163 });
    await expect(monitor.getByRole('button', { name: '完成并编辑', exact: true })).toBeEnabled();
    await monitor.screenshot({ path: info.outputPath('direct-finish-monitor.png') });
    const reads = await app.evaluate(() => {
      process.env.EASYSHOT_TEST_PENDING = '1'; process.env.EASYSHOT_TEST_FRAME = '2';
      return Number(process.env.EASYSHOT_TEST_READS);
    });
    await expect.poll(() => app.evaluate(() => Number(process.env.EASYSHOT_TEST_READS))).toBeGreaterThan(reads);
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 163 px');
    await expect(page.getByRole('dialog', { name: '滚动截图', exact: true })).toHaveCount(0);
    expect(await (await app.browserWindow(page)).evaluate(window => window.isVisible())).toBe(true);
    await page.waitForTimeout(1000);
    expect(await history(page)).toBe(1);
    expect(app.windows()).toHaveLength(1);
  } finally { await close(app, root); }
});

test('floating finish reports retention failure and leaves the accepted preview available for recovery', async () => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    const monitor = await start(app, page);
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('easyshot:retain');
      ipcMain.handle('easyshot:retain', () => ({ ok: false, error: '无法写入长截图：磁盘空间不足' }));
    });
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('磁盘空间不足');
    await expect(page.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '完成并编辑', exact: true })).toBeEnabled();
    await expect(page.getByRole('list', { name: '长截图步骤', exact: true }).getByRole('listitem').nth(2)).toHaveAttribute('aria-current', 'step');
    expect(await history(page)).toBe(0);
    expect(await (await app.browserWindow(page)).evaluate(window => window.isVisible())).toBe(true);
  } finally { await close(app, root); }
});

test('fixed window chrome does not block capture or leave an old footer across the stitched document', async () => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page, true);
    const monitor = await start(app, page);
    await app.evaluate(() => { process.env.EASYSHOT_TEST_FRAME = '1'; });
    // The fixture paints a 16-row title bar and a 12-row footer onto every frame. The stitch narrows to
    // the 92 rows that actually move, so the document is 92 + 43 rather than 120 + 43: neither bar is
    // repeated once per captured frame.
    await expect.poll(() => previewSize(monitor)).toEqual({ width: 64, height: 135 });
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 135 px');
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const data = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 64, 135).data;
      // Output row 0 is frame row 16, and the seed is keyed on the frame row plus the scroll start.
      for (let y = 0; y < 135; y++) for (let x = 12; x < 64; x++) {
        const seed = Math.imul(y + 16 + 13, 2654435761) ^ Math.imul(x + 11, 1597334677), i = (y * 64 + x) * 4;
        if (data[i] !== (seed >>> 8) % 240 || data[i + 1] !== (seed >>> 16) % 240 || data[i + 2] !== (seed >>> 24) % 240) return false;
      }
      return true;
    })).toBe(true);
  } finally { await close(app, root); }
});

test('manual sampling stitches only the selected content region with exact cropped seam pixels', async () => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    await page.getByText('高级选项', { exact: true }).click();
    for (const [key, value] of Object.entries({ x: 8, y: 10, width: 48, height: 90 })) {
      await page.getByLabel(`拼接区域${key}`, { exact: true }).fill(String(value));
    }
    const monitor = await start(app, page);
    await expect.poll(() => previewSize(monitor)).toEqual({ width: 48, height: 90 });
    await app.evaluate(() => { process.env.EASYSHOT_TEST_FRAME = '1'; });
    await expect.poll(() => previewSize(monitor)).toEqual({ width: 48, height: 133 });
    await page.getByRole('button', { name: '停止并保留', exact: true }).click();
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('48 × 133 px');
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const data = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 48, 133).data;
      for (let y = 0; y < 133; y++) for (let x = 0; x < 48; x++) {
        const seed = Math.imul(y + 10 + 13, 2654435761) ^ Math.imul(x + 8 + 11, 1597334677), i = (y * 48 + x) * 4;
        if (data[i] !== (seed >>> 8) % 240 || data[i + 1] !== (seed >>> 16) % 240 || data[i + 2] !== (seed >>> 24) % 240) return false;
      }
      return true;
    })).toBe(true);
  } finally { await close(app, root); }
});

for (const failure of ['RESIZE', 'CLOSED', 'MOVED', 'OVERLAP']) {
  test(`manual ${failure.toLowerCase()} failure restores main and preserves accepted preview`, async () => {
    const { root, app, page } = await open();
    try {
      await prepare(app, page);
      const monitor = await start(app, page);
      await app.evaluate(() => { process.env.EASYSHOT_TEST_FRAME = '1'; });
      await expect.poll(() => previewSize(monitor)).toEqual({ width: 64, height: 163 });
      await app.evaluate((_, failure) => {
        if (failure === 'OVERLAP') process.env.EASYSHOT_TEST_FRAME = '3';
        else process.env[`EASYSHOT_TEST_${failure}`] = '1';
      }, failure);
      // A page that scrolls past the last overlap is a scrolling state, not a failed capture: the
      // session keeps every accepted row and asks the user to ease back, so only the three real
      // capture failures raise an alert.
      if (failure === 'OVERLAP') await expect(page.getByRole('status')).toContainText('正在重新对齐');
      else await expect(page.getByRole('alert')).toContainText(failure === 'RESIZE' ? '尺寸' : failure === 'CLOSED' ? '关闭' : '位置');
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
      await expect(page.getByText('64 × 163 px', { exact: true })).toBeVisible();
      expect(await history(page)).toBe(0);
      await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
      await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 163 px');
    } finally { await close(app, root); }
  });
}

test('manual startup validates permissions, selection and source without hiding main or creating history', async () => {
  const { root, app, page } = await open();
  try {
    await prepare(app, page);
    await page.getByText('高级选项', { exact: true }).click();
    for (const source of ['screen:1:0', 'desktop:all']) {
      const result = await page.evaluate(source => window.easyshot.startManualScroll(source, { x: 0, y: 0, width: 64, height: 120 }, { width: 64, height: 120 }), source);
      expect(!result.ok && result.error).toMatch(/窗口/);
    }
    await page.getByLabel('拼接区域width', { exact: true }).fill('1');
    await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('8 × 20');
    await page.getByLabel('拼接区域width', { exact: true }).fill('64');
    await app.evaluate(() => { process.env.EASYSHOT_TEST_MOVED = '1'; });
    await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('位置');
    await app.evaluate(() => { delete process.env.EASYSHOT_TEST_MOVED; });
    // Screen Recording is a macOS-only gate: checkCapturePermission returns early on every other platform, because
    // Windows desktop capture needs no user grant at all. The denied stub there is inert by design, so the
    // window-stays-visible outcome is asserted where the OS actually has a permission to refuse.
    if (process.platform === 'darwin') {
      await app.evaluate(() => { process.env.EASYSHOT_TEST_DENIED = '1'; });
      await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('屏幕录制');
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
      expect(await history(page)).toBe(0);
    }
  } finally { await close(app, root); }
});
