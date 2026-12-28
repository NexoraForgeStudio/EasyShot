import { test, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test.skip(true, '工作室元素面板已移除（2026-11-01 决策：整 spec 先跳过）');

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}

test('a vector rectangle and system emoji become timed v21 layers and burn into the export', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-element-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', exact: true }).click();
    const panel = page.getByLabel('元素图层', { exact: true });
    await panel.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    let inspector = page.getByLabel('属性面板', { exact: true });
    await inspector.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    await setInput(inspector.getByLabel('图层消失时间（秒）', { exact: true }), '0.500');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '元素', exact: true }).click();
    await panel.getByRole('button', { name: '添加 Emoji 元素', exact: true }).click();
    inspector = page.getByLabel('属性面板', { exact: true });
    await expect(page.locator('.studio-overlay-track.element [data-layer-kind="element"]')).toHaveCount(2);
    await inspector.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '基础', exact: true }).click();
    await inspector.getByLabel('图层 Emoji 字符', { exact: true }).fill('🎯');
    await setInput(inspector.getByLabel('图层中心 X（%）', { exact: true }), '5');
    await setInput(inspector.getByLabel('图层中心 Y（%）', { exact: true }), '10');
    await setInput(inspector.getByLabel('图层宽度（%）', { exact: true }), '20');
    await setInput(inspector.getByLabel('图层高度（%）', { exact: true }), '20');
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'element-layers.png'), fullPage: true });
    }

    const exported = join(output, 'elements.mp4');
    await exportMp4(app, page, exported);
    const inside = await decodedRecordingPixels(page, exported, 0.25, [[160, 90]]);
    expect(inside[0][0]).toBeGreaterThan(170);
    expect(inside[0][1]).toBeGreaterThan(60);
    expect(inside[0][2]).toBeGreaterThan(40);
    const after = await decodedRecordingPixels(page, exported, 0.7, [[160, 90]]);
    expect(after[0][0]).toBeGreaterThan(200);
    expect(after[0][1]).toBeLessThan(80);
    expect(after[0][2]).toBeLessThan(80);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(21);
    expect(saved.ok && saved.value?.edit.timeline?.elements).toHaveLength(2);
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0]).toMatchObject({
      kind: 'rectangle', start: 0, end: 500, x: 0.5, y: 0.5, width: 0.2, height: 0.2, rotation: 0, opacity: 100, color: '#e56b5e',
    });
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[1]).toMatchObject({
      kind: 'emoji', value: '🎯', start: 0, x: 0.05, y: 0.1, width: 0.2, height: 0.2,
    });
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'))).toEqual(source);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('the sticker catalogue searches across categories and saves the chosen native emoji', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', exact: true }).click();
    const panel = page.getByLabel('元素图层', { exact: true });
    const categories = panel.getByRole('group', { name: '贴纸分类', exact: true });
    await expect(categories.getByRole('button')).toHaveCount(13);
    await expect(panel.getByRole('button', { name: '添加点赞贴纸', exact: true })).toBeVisible();
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'element-sticker-library.png'), fullPage: true });
    }
    await categories.getByRole('button', { name: '表情', exact: true }).click();
    await expect(panel.getByRole('button', { name: '添加开心贴纸', exact: true })).toBeVisible();
    await panel.getByLabel('搜索贴纸', { exact: true }).fill('爱心');
    await expect(panel.getByRole('button', { name: '添加爱心贴纸', exact: true })).toBeVisible();
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'element-sticker-search.png'), fullPage: true });
    await panel.getByRole('button', { name: '添加爱心贴纸', exact: true }).click();
    const inspector = page.getByLabel('属性面板', { exact: true });
    await expect(inspector.getByLabel('图层 Emoji 字符', { exact: true })).toHaveValue('❤️');
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'element-sticker-layer.png'), fullPage: true });

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(21);
    expect(saved.ok && saved.value?.edit.timeline?.elements).toMatchObject([{ kind: 'emoji', value: '❤️', width: 0.12, height: 0.12 }]);
  } finally { await finish(app, root); }
});

test('a vector arrow burns its stroke into the export', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-arrow-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByLabel('元素图层', { exact: true }).getByRole('button', { name: '添加箭头元素', exact: true }).click();
    await expect(page.getByLabel('元素轨道', { exact: true }).locator('[data-layer-kind="element"]')).toHaveCount(1);

    const exported = join(output, 'arrow.mp4');
    await exportMp4(app, page, exported);
    const pixels = await decodedRecordingPixels(page, exported, 0.25, [[160, 90], [150, 90], [170, 90]]);
    expect(Math.max(...pixels.map(pixel => pixel[1]))).toBeGreaterThan(55);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('a local raster is normalized, embedded as project v22 and burned without a remote source', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-image-element-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', description: '形状、Emoji 与本地图片' }).click();
    const panel = page.getByLabel('元素图层', { exact: true });
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');canvas.width = 4;canvas.height = 3;
      const context = canvas.getContext('2d')!;context.fillStyle = '#ff00ff';context.fillRect(0, 0, 4, 3);
      return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
    });
    await panel.getByLabel('导入本地图片元素文件', { exact: true }).setInputFiles({
      name: 'local-sticker.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    });
    await expect(page.getByLabel('元素轨道', { exact: true }).locator('[data-layer-kind="element"]')).toHaveCount(1);
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'image-element.png'), fullPage: true });
    }

    const exported = join(output, 'image-element.mp4');
    await exportMp4(app, page, exported);
    const pixels = await decodedRecordingPixels(page, exported, 0.25, [[160, 90]]);
    expect(pixels[0][0]).toBeGreaterThan(200);
    expect(pixels[0][1]).toBeLessThan(70);
    expect(pixels[0][2]).toBeGreaterThan(200);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(22);
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0]).toMatchObject({
      kind: 'image', image: { width: 4, height: 3, name: 'local-sticker.png' },
    });
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0].image?.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(saved.ok && saved.value?.edit.timeline?.elements)).not.toMatch(/https?:\/\//);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
