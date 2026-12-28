import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';

test.skip(true, '工作室模糊背景已移除（2026-11-01 决策：整 spec 先跳过）');

test('a blurred video background blurs the screen behind itself in the exported MP4', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-blur-recording-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true }), file = join(output, 'blurred.mp4');
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('custom');
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('480');
    await page.getByLabel('构图输出高度（像素）', { exact: true }).fill('360');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await background.getByRole('button', { name: '磨砂玻璃', exact: true }).click();
    await expect(background.getByRole('button', { name: '磨砂玻璃', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(100);
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('1.2');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    // The screen is pure red at 0.4 s: the margin must be the blurred red plus the frost tint, never the
    // plain background colour, while the inset picture keeps its own red untouched.
    const [margin, content] = await decodedRecordingPixels(page, file, 0.4, [[5, 5], [240, 180]]);
    expect(margin[0]).toBeGreaterThan(200);
    expect(margin[1]).toBeGreaterThan(40); expect(margin[1]).toBeLessThan(140);
    expect(margin[2]).toBeGreaterThan(40); expect(margin[2]).toBeLessThan(140);
    expect(content[0]).toBeGreaterThan(200);
    expect(content[1]).toBeLessThan(40); expect(content[2]).toBeLessThan(40);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
