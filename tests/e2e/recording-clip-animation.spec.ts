import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室片段转场面板已移除（2026-11-01 决策：整 spec 先跳过）');

test('selected source clip fades to black in the live canvas and the real MP4, then reopens as v27', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-clip-animation-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '主轨视频属性' }).getByRole('tab', { name: '动画', exact: true }).click();
    await page.getByLabel('片段淡入', { exact: true }).check();
    await page.getByLabel('片段淡出', { exact: true }).check();
    await page.getByLabel('片段动画时长（毫秒）', { exact: true }).fill('300');
    await panel.getByRole('tablist', { name: '主轨视频属性' }).getByRole('tab', { name: '时间', exact: true }).click();

    const canvas = page.getByLabel('实时合成预览', { exact: true });
    const pixelAt = (x: number, y: number) => canvas.evaluate((element, point) => [...(element as HTMLCanvasElement).getContext('2d')!.getImageData(point.x, point.y, 1, 1).data], { x, y });
    const playhead = panel.getByLabel('时间线播放头（秒）', { exact: true });
    await playhead.fill('0.05');
    await expect.poll(async () => (await pixelAt(160, 90))[0]).toBeLessThan(45);
    await playhead.fill('1.2');
    await expect.poll(async () => (await pixelAt(160, 90))[0] + (await pixelAt(160, 90))[1]).toBeGreaterThan(100);
    // The recording is a little over 2.6 s, so mirror the 0.05 s fade-in sample off the real timeline end.
    const timelineEnd = Number(await playhead.evaluate(element => element.getAttribute('max')));
    await playhead.fill((timelineEnd - 0.05).toFixed(3));
    await expect.poll(async () => (await pixelAt(160, 90))[2]).toBeLessThan(45);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value) throw new Error('Animated clip project did not save');
    expect(saved.value.version).toBe(27);
    expect(saved.value.edit.timeline?.segments[0].animation).toEqual({ fadeIn: true, fadeOut: true, duration: 300 });

    const mp4 = join(output, 'clip-animation.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const [start] = await decodedRecordingPixels(page, mp4, 0.05, [[160, 90]]);
    expect(start[0]).toBeLessThan(50);
    const [middle] = await decodedRecordingPixels(page, mp4, 1.2, [[160, 90]]);
    expect(middle[0] + middle[1]).toBeGreaterThan(100);
    const [finalPixels] = await decodedRecordingPixels(page, mp4, 2.58, [[160, 90]]);
    expect(Math.max(finalPixels[0], finalPixels[1], finalPixels[2])).toBeLessThan(80);

    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page, clip.id);
    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
    await expect(panel.getByRole('tablist', { name: '主轨视频属性' }).getByRole('tab', { name: '动画', exact: true })).toBeVisible();
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
