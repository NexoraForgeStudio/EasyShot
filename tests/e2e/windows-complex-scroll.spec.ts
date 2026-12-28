import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

async function setup(axis: 'vertical' | 'horizontal') {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-complex-scroll-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
  const offsets = [0, 43, 86, -43, -86, 129, 700];
  const frames = await page.evaluate(({ offsets, axis }) => offsets.map(offset => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
    const context = canvas.getContext('2d')!, image = context.createImageData(320, 240);
    for (let y = 0; y < 240; y++) for (let x = 0; x < 320; x++) {
      const fixed = x < 48 || x >= 300 || y < 24 || y >= 224;
      const seed = Math.imul(y + 200 + (!fixed && axis === 'vertical' ? offset : 0) + 13, 2654435761)
        ^ Math.imul(x + 200 + (!fixed && axis === 'horizontal' ? offset : 0) + 11, 1597334677);
      image.data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * 320 + x) * 4);
    }
    context.putImageData(image, 0, 0); return canvas.toDataURL('image/png');
  }), { offsets, axis });
  await app.evaluate(({ app, ipcMain, desktopCapturer, nativeImage }, frames) => {
    const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
    const { WindowFrames } = require(path.join(app.getAppPath(), 'dist-electron/electron/window-frames.js'));
    const { ScrollInput } = require(path.join(app.getAppPath(), 'dist-electron/electron/scroll-input.js'));
    ipcMain.removeHandler('easyshot:scroll-target');
    ipcMain.handle('easyshot:scroll-target', () => ({ ok: true, value: null }));
    Object.assign(globalThis, { complexScrollIndex: 0, complexScrollReads: 0 });
    const bounds = { x: 0, y: 0, width: 320, height: 240 };
    ScrollInput.prototype.bounds = async () => bounds;
    for (const method of ['focus', 'start', 'step']) ScrollInput.prototype[method] = async () => {
      throw new Error('Generated complex scrolling must not post native input');
    };
    WindowFrames.prototype.frame = async sourceId => {
      if (sourceId !== 'window:123:0') throw new Error('Unexpected synthetic source');
      (globalThis as any).complexScrollReads++;
      return { png: nativeImage.createFromDataURL(frames[(globalThis as any).complexScrollIndex]).toPNG(),
        width: 320, height: 240, target: { bounds, physical: bounds, displays: 'generated' } };
    };
    desktopCapturer.getSources = async () => [{ id: 'window:123:0', name: 'Generated fixed-edge document',
      display_id: '', appIcon: null, thumbnail: nativeImage.createFromDataURL(frames[0]) }];
  }, frames);
  await page.locator('.home-more > summary').click();
  await page.getByRole('button', { name: '滚动截图', exact: true }).click();
  await page.getByRole('button', { name: '更多来源', exact: true }).click();
  await page.getByRole('button', { name: '选择 Generated fixed-edge document', exact: true }).click();
  await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
  await page.getByText('高级选项', { exact: true }).click();
  await page.getByLabel('拼接方向', { exact: true }).selectOption(axis);
  await page.getByLabel('采集方式', { exact: true }).selectOption('frames');
  return { root, app, page, offsets };
}
async function history(page: Page) {
  const value = await page.evaluate(() => window.easyshot.history());
  if (!value.ok) throw new Error(value.error); return value.value;
}

for (const axis of ['vertical', 'horizontal'] as const) {
  test(`Windows ${axis} fixed edges require confirmation; reverse visits do not duplicate saved content`, async ({}, info) => {
    test.skip(process.platform !== 'win32', 'Windows generated complex scrolling');
    const { root, app, page, offsets } = await setup(axis);
    try {
      await app.evaluate(() => { (globalThis as any).complexScrollIndex = 1; });
      await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
      await expect(page.getByTestId('fixed-edge-candidate')).toBeVisible();
      await expect(page.getByLabel('拼接区域width', { exact: true })).toHaveValue('320');
      await expect(page.getByLabel('拼接区域height', { exact: true })).toHaveValue('240');
      await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toBeDisabled();
      expect(await history(page)).toHaveLength(0);
      await page.getByRole('button', { name: '确认排除固定边缘', exact: true }).click();
      for (const [key, value] of [['x', 48], ['y', 24], ['width', 252], ['height', 200]] as const) {
        await expect(page.getByLabel(`拼接区域${key}`, { exact: true })).toHaveValue(String(value));
      }
      await page.getByRole('button', { name: '开始拼接', exact: true }).click();
      await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
      let min = 0, max = 0, count = 1;
      const moves: { offset: number; width: number; height: number; frames: number }[] = [];
      for (const index of [1, 2, 1, 0, 3, 4, 3, 0, 5]) {
        const oldSpan = max - min, offset = offsets[index];
        min = Math.min(min, offset); max = Math.max(max, offset);
        if (max - min > oldSpan) count++;
        await app.evaluate((_electron, index) => { (globalThis as any).complexScrollIndex = index; }, index);
        await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
        await expect(page.getByRole('button', { name: '捕获下一帧', exact: true })).toBeEnabled();
        await expect(page.getByText(`已拼接 ${count} 帧`, { exact: true })).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        const width = axis === 'horizontal' ? 252 + max - min : 252, height = axis === 'vertical' ? 200 + max - min : 200;
        await expect(page.locator('.stitch-summary strong')).toHaveText(`${width} × ${height} px`);
        moves.push({ offset, width, height, frames: count });
      }
      // Missing overlap must preserve the last accepted union, never fabricate rows.
      await app.evaluate(() => { (globalThis as any).complexScrollIndex = 6; });
      await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText(/重叠|匹配/);
      await expect(page.getByText(`已拼接 ${count} 帧`, { exact: true })).toBeVisible();
      expect(await history(page)).toHaveLength(0);
      const width = axis === 'horizontal' ? 467 : 252, height = axis === 'vertical' ? 415 : 200;
      await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
      await expect(page.getByTestId('image-dimensions')).toHaveText(`${width} × ${height} px`);
      const entries = await history(page); expect(entries).toHaveLength(1);
      const result = await page.evaluate(id => window.easyshot.openCapture(id), entries[0].id);
      expect(result.ok).toBe(true); if (!result.ok) throw new Error(result.error);
      const checked = await app.evaluate(({ nativeImage }, { png, axis, width, height }) => {
        const image = nativeImage.createFromDataURL(png), data = image.toBitmap();
        let changed = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const docX = x + 48 + 200 - (axis === 'horizontal' ? 86 : 0);
          const docY = y + 24 + 200 - (axis === 'vertical' ? 86 : 0);
          const seed = Math.imul(docY + 13, 2654435761) ^ Math.imul(docX + 11, 1597334677);
          const expected = [(seed >>> 24) % 240, (seed >>> 16) % 240, (seed >>> 8) % 240, 255];
          const at = (y * width + x) * 4;
          if (expected.some((value, channel) => data[at + channel] !== value)) changed++;
        }
        return { size: image.getSize(), changed };
      }, { png: result.value.dataUrl, axis, width, height });
      expect(checked).toEqual({ size: { width, height }, changed: 0 });
      await writeFile(info.outputPath(`complex-${axis}.json`), JSON.stringify({ scope: 'generated-images', moves, checked,
        fixedEdgesConfirmed: true, missingOverlapPreserved: true, historyCount: 1, nativeInput: false, osCapture: false }, null, 2));
    } finally {
      await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await app.close(); await rm(root, { recursive: true, force: true });
    }
  });
}

test('Windows fixed-edge detection leaves original selection unchanged on failure or discarded candidate', async () => {
  test.skip(process.platform !== 'win32', 'Windows generated edge detection');
  const { root, app, page } = await setup('vertical');
  try {
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('滚动');
    await expect(page.getByTestId('fixed-edge-candidate')).toHaveCount(0);
    await app.evaluate(() => { (globalThis as any).complexScrollIndex = 1; });
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await expect(page.getByTestId('fixed-edge-candidate')).toBeVisible();
    await page.getByRole('button', { name: '保留原区域', exact: true }).click();
    for (const [key, value] of [['x', 0], ['y', 0], ['width', 320], ['height', 240]] as const) {
      await expect(page.getByLabel(`拼接区域${key}`, { exact: true })).toHaveValue(String(value));
    }
    await expect(page.getByTestId('fixed-edge-candidate')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toBeEnabled();
    expect(await history(page)).toHaveLength(0);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows continuous capture with confirmed fixed edges tracks reversals without extra image growth', async () => {
  test.skip(process.platform !== 'win32', 'Windows generated continuous reverse capture');
  const { root, app, page } = await setup('vertical');
  try {
    await app.evaluate(() => { (globalThis as any).complexScrollIndex = 1; });
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await page.getByRole('button', { name: '确认排除固定边缘', exact: true }).click();
    await page.getByLabel('采集方式', { exact: true }).selectOption('continuous');
    await page.getByRole('button', { name: '开始滚动截图', exact: true }).click();
    await expect.poll(() => app.windows().some(page => page.url().includes('tool=scroll'))).toBe(true);
    const monitor = app.windows().find(page => page.url().includes('tool=scroll'))!;
    const progress = () => monitor.evaluate(async () => {
      const data = await window.easyshot.toolWindowData(); if (!data.ok) throw new Error(data.error); return data.value.scroll;
    });
    await expect.poll(async () => (await progress())?.frames).toBe(1);
    let min = 43, max = 43, count = 1;
    for (const [index, offset] of [[2, 86], [1, 43], [0, 0], [3, -43], [4, -86], [3, -43], [0, 0], [5, 129]]) {
      const span = max - min; min = Math.min(min, offset); max = Math.max(max, offset);
      if (max - min > span) count++;
      const reads = await app.evaluate((_electron, index) => {
        (globalThis as any).complexScrollIndex = index; return (globalThis as any).complexScrollReads;
      }, index);
      await expect.poll(() => app.evaluate(() => (globalThis as any).complexScrollReads)).toBeGreaterThan(reads + 2);
      await expect.poll(async () => (await progress())?.height).toBe(200 + max - min);
      await expect.poll(async () => (await progress())?.frames).toBe(count);
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
    expect(await history(page)).toHaveLength(0);
    await monitor.getByRole('button', { name: '完成并编辑', exact: true }).click().catch(error => { if (!monitor.isClosed()) throw error; });
    await expect(page.getByTestId('image-dimensions')).toHaveText('252 × 415 px');
    const entries = await history(page); expect(entries).toHaveLength(1);
    const saved = await page.evaluate(id => window.easyshot.openCapture(id), entries[0].id);
    expect(saved.ok).toBe(true); if (!saved.ok) throw new Error(saved.error);
    const differences = await app.evaluate(({ nativeImage }, png) => {
      const data = nativeImage.createFromDataURL(png).toBitmap();
      let changed = 0;
      for (let y = 0; y < 415; y++) for (let x = 0; x < 252; x++) {
        const seed = Math.imul(y + 24 + 200 - 86 + 13, 2654435761) ^ Math.imul(x + 48 + 200 + 11, 1597334677);
        const expected = [(seed >>> 24) % 240, (seed >>> 16) % 240, (seed >>> 8) % 240, 255];
        if (expected.some((value, channel) => data[(y * 252 + x) * 4 + channel] !== value)) changed++;
      }
      return changed;
    }, saved.value.dataUrl);
    expect(differences).toBe(0);
  } finally {
    await page.evaluate(() => window.easyshot.stopAutoScroll()).catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows complex long screenshot retains its preview after storage failure and saves only once after retry', async () => {
  test.skip(process.platform !== 'win32', 'Windows generated storage recovery');
  const { root, app, page } = await setup('vertical');
  try {
    await app.evaluate(() => { (globalThis as any).complexScrollIndex = 1; });
    await page.getByRole('button', { name: '检测固定边缘', exact: true }).click();
    await page.getByRole('button', { name: '确认排除固定边缘', exact: true }).click();
    await page.getByRole('button', { name: '开始拼接', exact: true }).click();
    await page.getByLabel('捕获倒计时', { exact: true }).selectOption('0');
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
    await expect(page.locator('.stitch-summary strong')).toHaveText('252 × 243 px');
    await app.evaluate(({ app }) => {
      const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { CaptureStore } = require(path.join(app.getAppPath(), 'dist-electron/electron/storage.js'));
      const original = CaptureStore.prototype.add;
      (globalThis as any).complexSaveBlocked = true;
      CaptureStore.prototype.add = function(...args: any[]) {
        if ((globalThis as any).complexSaveBlocked) return Promise.reject(new Error('Generated disk-full failure'));
        return original.apply(this, args);
      };
    });
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Generated disk-full failure');
    await expect(page.locator('.stitch-summary strong')).toHaveText('252 × 243 px');
    await expect(page.getByRole('img', { name: '长截图实时预览', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '完成并编辑', exact: true })).toBeEnabled();
    expect(await history(page)).toHaveLength(0);
    await app.evaluate(() => { (globalThis as any).complexSaveBlocked = false; });
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('252 × 243 px');
    expect(await history(page)).toHaveLength(1);
    await expect(page.getByRole('dialog', { name: '滚动截图', exact: true })).toHaveCount(0);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
