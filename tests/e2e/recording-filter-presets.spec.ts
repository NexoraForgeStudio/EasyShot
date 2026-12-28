import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室滤镜预设已移除（2026-11-01 决策：整 spec 先跳过）');

test('filter presets update the shared grade sliders and a mono preset changes real MP4 pixels', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-filter-preset-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const presets = page.getByRole('group', { name: '滤镜预设' });
    await expect(presets.getByRole('button')).toHaveCount(6);
    await presets.getByRole('button', { name: '黑白', exact: true }).click();
    await expect(page.getByLabel('调色饱和度', { exact: true })).toHaveValue('-100');
    await expect(presets.getByRole('button', { name: '黑白', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline?.adjust) throw new Error('Filter preset did not save');
    expect(saved.value.edit.timeline.adjust.saturation).toBe(-100);

    const mp4 = join(output, 'filter.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const [pixel] = await decodedRecordingPixels(page, mp4, 0.5, [[160, 90]]);
    expect(Math.max(...pixel.slice(0, 3)) - Math.min(...pixel.slice(0, 3))).toBeLessThan(8);

    await presets.getByRole('button', { name: '原片', exact: true }).click();
    await expect(page.getByLabel('调色饱和度', { exact: true })).toHaveValue('0');
    await expect(page.getByRole('status').filter({ hasText: '保持原片色彩' })).toBeVisible();
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
