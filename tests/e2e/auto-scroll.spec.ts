import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCapture, stubDirectScroll } from './annotation-fixture';

async function fixture(app: ElectronApplication, page: Page, mode: 'normal' | 'denied' | 'endless' | 'resize' | 'geometry') {
  // Quick Access ships enabled; these scenarios count windows, so opt out before capturing.
  const quick = await page.evaluate(() => window.easyshot.setQuickAccessEnabled(false));
  if (!quick.ok) throw new Error(quick.error);
  await stubDirectScroll(app);
  const frames = await page.evaluate(() => {
    return [0, 43, 86, 90].map(start => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 120;
      const ctx = c.getContext('2d')!, image = ctx.createImageData(64, 120);
      for (let y = 0; y < 120; y++) for (let x = 0; x < 64; x++) {
        const seed = Math.imul(y + start + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
        image.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * 64 + x) * 4);
      }
      ctx.putImageData(image, 0, 0); return c.toDataURL();
    });
  });
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen }, { frames, mode, module }) => {
    const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
    let index = 0;
    ScrollInput.prototype.bounds = async () => ({ x: 0, y: 0, width: 64, height: 120 });
    ScrollInput.prototype.start = async () => { if (mode === 'denied') throw new Error('需要辅助功能授权'); };
    ScrollInput.prototype.step = async () => { index = Math.min(index + 1, 3); if (mode === 'endless') await new Promise(resolve => setTimeout(resolve, 1500)); };
    ScrollInput.prototype.stop = async () => {};
    systemPreferences.getMediaAccessStatus = () => 'granted';
    if (mode === 'geometry') {
      const display = screen.getAllDisplays()[0];
      screen.getDisplayMatching = () => ({ ...display, scaleFactor: 2 });
    }
    desktopCapturer.getSources = async options => {
      if (mode === 'geometry' && options.thumbnailSize?.width !== 320
        && (options.thumbnailSize?.width !== 128 || options.thumbnailSize?.height !== 240)) throw new Error('Native window size was not requested');
      let image = nativeImage.createFromDataURL(frames[index]);
      if (mode === 'resize' && index > 0) image = image.resize({ width: 63 });
      return [{ id: 'window:101:0', name: 'Automatic fixture', thumbnail: image, display_id: '', appIcon: null }];
    };
  }, { frames, mode, module: new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href });
  await startCapture(page, '滚动截图');
  await page.getByRole('button', { name: '更多来源', exact: true }).click();
  await page.getByRole('tab', { name: '窗口', exact: true }).click();
  await page.getByRole('button', { name: '选择 Automatic fixture', exact: true }).click();
  await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
  await page.getByText('高级选项', { exact: true }).click();
  await page.getByLabel('采集方式', { exact: true }).selectOption('automatic');
}

test('scroll preview requests native window dimensions instead of enlarging to the largest display', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-geometry-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'geometry');
    await expect(page.getByRole('img', { name: '拖动选择滚动内容区域', exact: true })).toBeVisible();
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('automatic window scrolling grows real pixel preview, stops without duplicates and enters editor only on finish', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'normal');
    const nextWindow = app.waitForEvent('window');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    const monitor = await nextWindow;
    const preview = monitor.getByRole('img', { name: '长截图实时预览', exact: true });
    await expect(preview).toBeVisible();
    await expect(monitor.getByRole('button')).toHaveCount(1);
    await expect(monitor.getByRole('button', { name: '停止并保留', exact: true })).toHaveCount(0);
    await expect(monitor.getByRole('button', { name: '取消并丢弃', exact: true })).toHaveCount(0);
    expect((await monitor.locator('.scroll-monitor').innerText()).trim()).toBe('');
    await monitor.screenshot({ path: testInfo.outputPath('auto-scroll-monitor.png') });
    const rejected = await monitor.evaluate(() => window.easyshot.startAutoScroll('window:101:0', { x: 0, y: 0, width: 64, height: 120 }, { width: 64, height: 120 }));
    expect(rejected.ok).toBe(false);
    await expect(page.getByRole('status')).toContainText('连续 3 次', { timeout: 20000 });
    await expect(page.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    expect(await page.getByRole('img', { name: '长截图实时预览', exact: true }).evaluate(img => (img as HTMLImageElement).naturalHeight)).toBe(210);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 210 px');
    const correct = await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const image = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 64, 210);
      for (let y = 0; y < 210; y++) for (let x = 0; x < 64; x++) {
        const seed = Math.imul(y + 13, 2654435761) ^ Math.imul(x + 11, 1597334677), i = (y * 64 + x) * 4;
        if (image.data[i] !== (seed >>> 8) % 240 || image.data[i + 1] !== (seed >>> 16) % 240 || image.data[i + 2] !== (seed >>> 24) % 240) return false;
      }
      return true;
    });
    expect(correct).toBe(true);
  } finally {
    await app.evaluate(({ dialog, BrowserWindow }) => { dialog.showMessageBoxSync = () => 1; BrowserWindow.getAllWindows()[0]?.webContents.send('easyshot:auto-control', 'cancel'); });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('automatic permission denial is explicit, restores the main window and creates no history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-denied-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'denied');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('辅助功能');
    await expect(page.getByRole('button', { name: '开始自动滚动', exact: true })).toBeEnabled();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(0);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('cancel while scrolling discards pixels and ignores an in-flight scroll result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-cancel-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'endless');
    const nextWindow = app.waitForEvent('window');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    const monitor = await nextWindow;
    await expect(monitor.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '取消并丢弃', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已取消');
    await page.waitForTimeout(1800);
    await expect(page.getByRole('button', { name: '开始自动滚动', exact: true })).toBeEnabled();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(0);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.evaluate(({ dialog, BrowserWindow }) => { dialog.showMessageBoxSync = () => 1; BrowserWindow.getAllWindows()[0]?.webContents.send('easyshot:auto-control', 'cancel'); });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('stop while scrolling retains accepted pixels without writing history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-stop-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'endless');
    const nextWindow = app.waitForEvent('window');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    const monitor = await nextWindow;
    await expect(monitor.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '停止并保留', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已停止');
    await expect(page.getByRole('button', { name: '完成并编辑', exact: true })).toBeEnabled();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(0);
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    // Automatic capture sends one wheel step before the first frame to learn the fixed-chrome band,
    // and that step is the first stitched addition: the retained image is 120 + 43.
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 163 px');
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('automatic capture also supports direct floating finish without a second confirmation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-finish-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'endless');
    const nextWindow = app.waitForEvent('window');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    const monitor = await nextWindow;
    const preview = monitor.getByRole('img', { name: '长截图实时预览', exact: true });
    await expect(preview).toBeVisible();
    await expect(monitor.locator('.button.primary')).toHaveCount(0);
    await preview.click();
    // Same probe step as above: the floating finish keeps both accepted frames.
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 163 px');
    await expect(page.getByRole('dialog', { name: '滚动截图', exact: true })).toHaveCount(0);
    const result = await page.evaluate(() => window.easyshot.history());
    expect(result.ok && result.value.length).toBe(1);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('a changed source size stops explicitly and retains the first accepted frame', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-auto-resize-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await fixture(app, page, 'resize');
    await page.getByRole('button', { name: '开始自动滚动', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('尺寸发生变化');
    await expect(page.getByRole('button', { name: '完成并编辑', exact: true })).toBeEnabled();
    expect(app.windows()).toHaveLength(1);
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 120 px');
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
