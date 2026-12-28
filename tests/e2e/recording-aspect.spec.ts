import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';
import { mkdtemp, rm } from 'node:fs/promises';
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
async function openComposition(page: Page, id: string) {
  await openRecorder(page, id);
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}

test('an exact custom frame sizes the real export, reports an illegal height before saving, persists as v14 and survives an app relaunch', async () => {
  const fixture = await setup(); let { page } = fixture; const { root } = fixture;
  const output = await mkdtemp(join(tmpdir(), 'easyshot-aspect-custom-'));
  let running = fixture.app;
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    await openComposition(page, clip.id);
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('custom');
    const height = page.getByLabel('构图输出高度（像素）', { exact: true });
    await expect(height).toBeVisible();
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('480');
    await height.fill('300');
    const readout = page.getByRole('status').filter({ hasText: '构图输出' });
    await expect(readout).toContainText('480 × 300');
    // The shared even-pixel rule has to be visible while drafting, not only at save time.
    await height.fill('301');
    await expect(readout).toContainText('偶数');
    await height.fill('300');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(14);
    expect(saved.ok && saved.value?.edit.timeline?.composition).toMatchObject({ enabled: true, aspect: 'custom', width: 480, height: 300 });
    const mp4 = join(output, 'custom.mp4');
    await exportMp4(running, page, mp4);
    expect(await exported(mp4)).toEqual({ width: 480, height: 300, codec: 'h264' });
    await running.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, join(output, 'custom.gif'));
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 GIF', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 GIF 已导出' })).toBeVisible();
    expect(await exported(join(output, 'custom.gif'))).toEqual({ width: 480, height: 300, codec: 'gif' });
    await running.close();
    running = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await running.firstWindow();
    await openComposition(page, clip.id);
    await expect(page.getByLabel('视频输出画幅', { exact: true })).toHaveValue('custom');
    await expect(page.getByLabel('构图输出宽度（像素）', { exact: true })).toHaveValue('480');
    await expect(page.getByLabel('构图输出高度（像素）', { exact: true })).toHaveValue('300');
    await expect(page.getByRole('status').filter({ hasText: '构图输出' })).toContainText('480 × 300');
  } finally { await finish(running, root);await rm(output, { recursive: true, force: true }); }
});

test('a widened landscape and portrait preset sizes the export from the width alone and an added quarter turn leaves that frame untouched', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-aspect-presets-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    await openComposition(page, clip.id);
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    const width = page.getByLabel('构图输出宽度（像素）', { exact: true });
    const readout = page.getByRole('status').filter({ hasText: '构图输出' });
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('4:3');
    await width.fill('640');
    await expect(readout).toContainText('640 × 480');
    // A ratio draft must not smuggle a height: switching back to a preset hides and drops the field.
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('custom');
    await expect(page.getByLabel('构图输出高度（像素）', { exact: true })).toHaveValue('480');
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('3:4');
    await expect(page.getByLabel('构图输出高度（像素）', { exact: true })).toHaveCount(0);
    await expect(readout).toContainText('640 × 854');
    const portrait = join(output, 'portrait.mp4');
    await exportMp4(app, page, portrait);
    expect(await exported(portrait)).toEqual({ width: 640, height: 854, codec: 'h264' });
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit.timeline?.composition).toMatchObject({ aspect: '3:4', width: 640 });
    expect(saved.ok && 'height' in (saved.value?.edit.timeline?.composition ?? {})).toBe(false);
    await page.locator('summary').filter({ hasText: '裁剪与画面位置' }).click();
    await page.getByRole('button', { name: '顺时针 90°', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '方向后输出' })).toContainText('180 × 320');
    const turned = join(output, 'portrait-turned.mp4');
    await exportMp4(app, page, turned);
    expect(await exported(turned)).toEqual({ width: 640, height: 854, codec: 'h264' });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
