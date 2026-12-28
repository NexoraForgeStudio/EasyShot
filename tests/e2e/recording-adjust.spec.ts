import { test, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';

test.skip(true, '工作室调色面板已移除（2026-11-01 决策：整 spec 先跳过）');
const exec = promisify(execFile), probe = ffprobe;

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
// The seeded screen is pure red for the first 0.8 s, so every colour claim is a channel swap or a scale.
async function red(page: Page, file: string) {
  const [pixel] = await decodedRecordingPixels(page, file, 0.4, [[160, 90]]);
  return { r: pixel![0], g: pixel![1], b: pixel![2] };
}

test('the grade reaches real pixels: hue rotates, saturation greys out and brightness scales, and the project saves as v19', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-adjust-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const panel = page.getByLabel('画面调色', { exact: true });
    for (const [label, value] of [['调色不透明度', '100'], ['调色亮度', '0'], ['调色对比度', '0'], ['调色饱和度', '0'], ['调色色相', '0']] as const)
      await expect(panel.getByLabel(label, { exact: true })).toHaveValue(value);
    await expect(panel.getByRole('status').filter({ hasText: '调色输出' })).toHaveText('调色输出：保持原片色彩');
    await expect(panel.getByRole('button', { name: '恢复原片色彩', exact: true })).toBeDisabled();

    const plain = join(output, 'plain.mp4');
    await exportMp4(app, page, plain);
    const { r, g, b } = await red(page, plain);
    expect(r).toBeGreaterThan(200); expect(g).toBeLessThan(60); expect(b).toBeLessThan(60);

    // −100 % brightness pulls the top of the range to mid grey and leaves black at zero.
    await setInput(panel.getByLabel('调色亮度', { exact: true }), '-100');
    await expect(panel.getByRole('status').filter({ hasText: '调色输出' })).toHaveText('调色输出：亮度 -100');
    const dim = join(output, 'dark.mp4');
    await exportMp4(app, page, dim);
    const dark = await red(page, dim);
    expect(dark.r).toBeGreaterThan(70); expect(dark.r).toBeLessThan(185); expect(dark.g).toBeLessThan(60);

    await panel.getByRole('button', { name: '恢复原片色彩', exact: true }).click();
    await expect(panel.getByRole('status').filter({ hasText: '调色输出' })).toHaveText('调色输出：保持原片色彩');
    // A half turn moves red to cyan.
    await setInput(panel.getByLabel('调色色相', { exact: true }), '180');
    const turned = join(output, 'hue.mp4');
    await exportMp4(app, page, turned);
    const cyan = await red(page, turned);
    expect(cyan.r).toBeLessThan(120); expect(cyan.g).toBeGreaterThan(120); expect(cyan.b).toBeGreaterThan(120);
    await setInput(panel.getByLabel('调色色相', { exact: true }), '0');
    // No saturation means no channel dominance: the three channels agree.
    await setInput(panel.getByLabel('调色饱和度', { exact: true }), '-100');
    const grey = join(output, 'grey.mp4');
    await exportMp4(app, page, grey);
    const flat = await red(page, grey);
    expect(Math.abs(flat.r - flat.g)).toBeLessThan(40); expect(Math.abs(flat.g - flat.b)).toBeLessThan(40);

    await setInput(panel.getByLabel('调色对比度', { exact: true }), '60');
    await expect(panel.getByRole('status').filter({ hasText: '调色输出' })).toHaveText('调色输出：对比度 +60、饱和度 -100');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(19);
    expect(saved.ok && saved.value?.edit.timeline?.adjust).toEqual({ opacity: 100, brightness: 0, contrast: 60, saturation: -100, hue: 0 });
    // Resetting writes nothing back, so the project returns to the version its other fields need.
    await panel.getByRole('button', { name: '恢复原片色彩', exact: true }).click();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    const reverted = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(reverted.ok && reverted.value?.version).toBe(2);
    expect(reverted.ok && reverted.value?.edit.timeline?.adjust).toBeUndefined();
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'))).toEqual(source);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('opacity shows the composition background through the picture and dims toward black without one', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-opacity-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '画布', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('320');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await background.getByRole('button', { name: '#ffffff', exact: true }).click();
    await setInput(background.getByLabel('画面留白', { exact: true }), '0');
    await page.waitForTimeout(100);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const panel = page.getByLabel('画面调色', { exact: true });
    await setInput(panel.getByLabel('调色不透明度', { exact: true }), '50');
    await expect(panel.getByRole('status').filter({ hasText: '调色输出' })).toHaveText('调色输出：不透明度 50%');
    const over = join(output, 'over-white.mp4');
    await exportMp4(app, page, over);
    const [corner, blended] = await decodedRecordingPixels(page, over, 0.4, [[5, 5], [160, 160]]);
    for (const channel of corner!) expect(channel).toBeGreaterThan(200);
    expect(blended![0]).toBeGreaterThan(200);
    expect(blended![1]).toBeGreaterThan(90); expect(blended![1]).toBeLessThan(170);
    expect(Math.abs(blended![1] - blended![2])).toBeLessThan(40);
    // With no background layer the same 50 % can only blend toward black.
    await page.getByRole('button', { name: '画布', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).uncheck();
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const bare = join(output, 'bare.mp4');
    await exportMp4(app, page, bare);
    const dim = await red(page, bare);
    expect(dim.r).toBeGreaterThan(90); expect(dim.r).toBeLessThan(190);
    expect(dim.g).toBeLessThan(60); expect(dim.b).toBeLessThan(60);
    const info = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', over])).stdout);
    expect(info.streams.find((s: { codec_type: string }) => s.codec_type === 'video').width).toBe(320);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
