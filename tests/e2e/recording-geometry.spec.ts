import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';
const exec = promisify(execFile), probe = ffprobe;

async function exported(file: string) {
  const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', file])).stdout);
  const stream = result.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  return { width: Number(stream.width), height: Number(stream.height), codec: String(stream.codec_name) };
}
async function openTimeline(page: Page, id: string) {
  await openRecorder(page, id);
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
  // Rotation, mirroring and crop live in the canvas panel's collapsed picture section.
  await page.locator('summary').filter({ hasText: '裁剪与画面位置' }).click();
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}

test('a quarter turn and both mirrors move real pixels, swap the output frame, persist as v13 and leave the original file alone', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-geometry-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openTimeline(page, clip.id);
    const status = page.getByRole('status').filter({ hasText: '方向后输出' });
    await expect(status).toContainText('320 × 180');
    await page.getByRole('button', { name: '顺时针 90°', exact: true }).click();
    await expect(status).toContainText('180 × 320');
    await expect(page.getByRole('button', { name: '顺时针 90°', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '逆时针 90°', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(13);
    expect(saved.ok && saved.value?.edit.timeline?.geometry).toEqual({ rotation: 90, flipHorizontal: false, flipVertical: false });
    // transpose=1 maps input (x, y) to output (179 - y, x) on a 320x180 source.
    const turned = join(output, 'turn.mp4');
    await exportMp4(app, page, turned);
    expect(await exported(turned)).toEqual({ width: 180, height: 320, codec: 'h264' });
    const [block, marker, background] = await decodedRecordingPixels(page, turned, 0.3, [[119, 80], [159, 20], [59, 240]]);
    expect(Math.min(...block.slice(0, 3))).toBeGreaterThan(170);
    expect(Math.min(...marker.slice(0, 3))).toBeGreaterThan(170);
    expect(Math.max(...background.slice(0, 3))).toBeLessThan(90);
    const mirrored = join(output, 'mirror.mp4');
    await page.getByRole('button', { name: '水平镜像', exact: true }).click();
    await expect(status).toContainText('180 × 320');
    await exportMp4(app, page, mirrored);
    expect(await exported(mirrored)).toEqual({ width: 180, height: 320, codec: 'h264' });
    // hflip after the turn reflects about the rotated vertical axis: x becomes 179 - x.
    const [nowWhite, nowDark] = await decodedRecordingPixels(page, mirrored, 0.3, [[60, 80], [119, 80]]);
    expect(Math.min(...nowWhite.slice(0, 3))).toBeGreaterThan(170);
    expect(Math.max(...nowDark.slice(0, 3))).toBeLessThan(90);
    const straight = join(output, 'straight.mp4');
    await page.getByRole('button', { name: '恢复原始方向', exact: true }).click();
    await expect(status).toContainText('320 × 180');
    await exportMp4(app, page, straight);
    expect(await exported(straight)).toEqual({ width: 320, height: 180, codec: 'h264' });
    const [homeBlock, homeOutside] = await decodedRecordingPixels(page, straight, 0.3, [[80, 60], [240, 120]]);
    expect(Math.min(...homeBlock.slice(0, 3))).toBeGreaterThan(170);
    expect(Math.max(...homeOutside.slice(0, 3))).toBeLessThan(90);
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('the crop rectangle keeps meaning in source pixels when a quarter turn follows it', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-geometry-crop-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    await openTimeline(page, clip.id);
    await page.getByLabel('后期裁剪 X', { exact: true }).fill('100');
    await page.getByLabel('后期裁剪宽度', { exact: true }).fill('200');
    await page.getByRole('button', { name: '应用后期裁剪', exact: true }).click();
    await page.getByRole('button', { name: '顺时针 90°', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '方向后输出' })).toContainText('180 × 200');
    const file = join(output, 'crop-turn.mp4');
    await exportMp4(app, page, file);
    expect(await exported(file)).toEqual({ width: 180, height: 200, codec: 'h264' });
    // The white block sits at x 60–100 and the marker at x 15–25, both left of the crop, so every sample is background.
    const samples = await decodedRecordingPixels(page, file, 0.3, [[90, 100], [10, 10], [170, 190], [40, 150]]);
    for (const pixel of samples) expect(Math.max(...pixel.slice(0, 3))).toBeLessThan(90);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
