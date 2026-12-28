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
const exec = promisify(execFile), probe = ffprobe;

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function exported(file: string) {
  const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', file])).stdout);
  const stream = result.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  return { width: Number(stream.width), height: Number(stream.height), codec: String(stream.codec_name) };
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}

test('fill enlarges and crops the same picture that fit letterboxes, keeps the canvas size and saves as v18', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-fit-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('320');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await setInput(background.getByLabel('画面留白', { exact: true }), '0');
    await page.waitForTimeout(100);
    const readout = page.getByRole('status').filter({ hasText: '构图输出' });
    // 320 × 180 contained in a 320 × 320 canvas keeps its scale and lands at y 70.
    await expect(readout).toHaveText('构图输出：320 × 320');
    await expect(page.getByRole('button', { name: '适应画幅', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '填充画幅', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const fitted = join(output, 'fit.mp4');
    await exportMp4(app, page, fitted);
    expect(await exported(fitted)).toEqual({ width: 320, height: 320, codec: 'h264' });
    // (5, 5) is background, (10, 130) is the dark source at (10, 60) and (80, 130) is the white block at (80, 60).
    const [fitCorner, fitDark, fitBlock] = await decodedRecordingPixels(page, fitted, 0.4, [[5, 5], [10, 130], [80, 130]]);
    for (const channel of fitCorner.slice(0, 3)) expect(channel).toBeGreaterThan(200);
    expect(Math.max(...fitDark.slice(0, 3))).toBeLessThan(90);
    for (const channel of fitBlock.slice(0, 3)) expect(channel).toBeGreaterThan(200);
    // Cover scales the height to 320, so the 16:9 picture becomes 568 wide and loses 124 px on each side.
    await page.getByRole('button', { name: '填充画幅', exact: true }).click();
    await expect(readout).toHaveText('构图输出：320 × 320 · 填充放大至 568 × 320 后居中裁切');
    const filled = join(output, 'fill.mp4');
    await exportMp4(app, page, filled);
    expect(await exported(filled)).toEqual({ width: 320, height: 320, codec: 'h264' });
    const [fillCorner, fillMoved, fillOutside] = await decodedRecordingPixels(page, filled, 0.4, [[5, 5], [10, 130], [80, 130]]);
    expect(Math.max(...fillCorner.slice(0, 3))).toBeLessThan(90);
    for (const channel of fillMoved.slice(0, 3)) expect(channel).toBeGreaterThan(200);
    expect(Math.max(...fillOutside.slice(0, 3))).toBeLessThan(90);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(18);
    expect(saved.ok && saved.value?.edit.timeline?.composition?.fit).toBe('cover');
    // Returning to the default mode drops the field entirely, so the project keeps its older version.
    await page.getByRole('button', { name: '适应画幅', exact: true }).click();
    await expect(readout).toHaveText('构图输出：320 × 320');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    const reverted = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(reverted.ok && reverted.value?.version).toBe(3);
    expect(reverted.ok && reverted.value?.edit.timeline?.composition?.fit).toBeUndefined();
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('fill stays available on a merged project and refuses an overflow past the shared pixel budget', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-fit-budget-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('4000');
    await setInput(page.getByLabel('录屏背景设置', { exact: true }).getByLabel('画面留白', { exact: true }), '0');
    await page.waitForTimeout(100);
    await page.getByRole('button', { name: '填充画幅', exact: true }).click();
    // 1:1 at 4000 px from a 16:9 source would enlarge to 7112 × 4000, which is 28 megapixels.
    await expect(page.getByRole('status').filter({ hasText: '构图输出' })).toContainText('1600');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: '填充放大的画面' })).toBeVisible();
    const file = join(output, 'moderate.mp4');
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('1024');
    await expect(page.getByRole('status').filter({ hasText: '构图输出' })).toHaveText('构图输出：1024 × 1024 · 填充放大至 1820 × 1024 后居中裁切');
    await exportMp4(app, page, file);
    expect(await exported(file)).toEqual({ width: 1024, height: 1024, codec: 'h264' });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
