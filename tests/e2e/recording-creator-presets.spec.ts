import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室创作者预设面板已移除（2026-11-01 决策：整 spec 先跳过）');

test('watermark, meme captions, camera split-screen and output size presets survive real export', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-creator-presets-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: true, events: false, spatial: true });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加水印文字', exact: true }).click();
    await page.getByRole('button', { name: '添加 Meme 上下标题', exact: true }).click();
    await rail.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await page.getByLabel('显示独立摄像头', { exact: true }).check();
    await page.getByRole('button', { name: '左右分屏', exact: true }).click();
    await rail.getByRole('button', { name: '画布', exact: true }).click();
    await page.getByRole('button', { name: '1080p 横屏', exact: true }).click();
    await expect(page.getByLabel('构图输出宽度（像素）', { exact: true })).toHaveValue('1920');

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline) throw new Error('Creator presets did not save');
    expect(saved.value.edit.timeline.texts?.map(layer => layer.text)).toEqual(['EasyShot', '上方标题', '下方标题']);
    expect(saved.value.edit.timeline.camera).toMatchObject({ visible: true, x: .5, y: 0, width: .5, height: 1 });

    const mp4 = join(output, 'creator-presets.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const pixels = await decodedRecordingPixels(page, mp4, 0.5, [[100, 450], [1500, 450], [300, 100], [300, 950]]);
    expect(pixels[1][1] + pixels[1][2]).toBeGreaterThan(180);
    expect(pixels[2][0] + pixels[2][1] + pixels[2][2]).toBeLessThan(120);
    expect(pixels[3][0] + pixels[3][1] + pixels[3][2]).toBeLessThan(120);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
