import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels, recordingToneAmplitudes } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';
const exec = promisify(execFile), probe = ffprobe;

test('speed interval only retimes the selected range and can be resized, moved, saved and removed', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.4');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '添加速度区间', exact: true }).click();
    await page.getByLabel('速度区间起点（秒）', { exact: true }).fill('0.4');
    await page.getByLabel('速度区间终点（秒）', { exact: true }).fill('1.4');
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    const lane = page.getByLabel('速度轨道', { exact: true });
    await expect(lane.locator('.studio-speed-clip')).toHaveCount(1);
    const track = page.getByLabel('片段轨道', { exact: true });
    await expect(track.locator('.studio-clip')).toHaveCount(3);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(async id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(38);
    expect(saved.ok && saved.value?.edit.timeline?.segments).toEqual([{ start: 0, end: 400 }, { start: 400, end: 1400, speed: 2 }, { start: 1400, end: clip.durationMs }]);
    const preview = page.getByLabel('录制预览', { exact: true });
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.1');
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => preview.evaluate(video => (video as HTMLVideoElement).playbackRate)).toBe(1);
    await expect.poll(() => preview.evaluate(video => (video as HTMLVideoElement).playbackRate)).toBe(2);
    await expect.poll(() => preview.evaluate(video => (video as HTMLVideoElement).playbackRate)).toBe(1);
    await expect.poll(() => preview.evaluate(video => (video as HTMLVideoElement).paused)).toBe(true);
    await page.getByRole('button', { name: '锁定主轨', exact: true }).click();
    await expect(page.getByRole('button', { name: '添加速度区间', exact: true })).toBeDisabled();
    await expect(page.getByLabel('速度区间起点（秒）', { exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '解锁主轨', exact: true }).click();
    await page.getByLabel('速度区间终点（秒）', { exact: true }).fill('1.2');
    await expect(page.getByRole('slider', { name: '速度区间 1 终点手柄', exact: true })).toHaveAttribute('aria-valuenow', '1200');
    await page.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(page.getByLabel('速度区间终点（秒）', { exact: true })).toHaveValue('1.4');
    const handle = page.getByRole('slider', { name: '速度区间 1 终点手柄', exact: true });
    const box = (await lane.boundingBox())!, edge = (await handle.boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 - box.width * 0.05, edge.y + edge.height / 2, { steps: 5 });await page.mouse.up();
    expect(Number(await page.getByLabel('速度区间终点（秒）', { exact: true }).inputValue())).toBeLessThan(1.4);
    const interval = (await lane.locator('.studio-speed-clip').boundingBox())!;
    await page.mouse.move(interval.x + interval.width / 2, interval.y + interval.height / 2);await page.mouse.down();
    await page.mouse.move(interval.x + interval.width / 2 + box.width * 0.04, interval.y + interval.height / 2, { steps: 5 });await page.mouse.up();
    expect(Number(await page.getByLabel('速度区间起点（秒）', { exact: true }).inputValue())).toBeGreaterThan(0.4);
    await page.screenshot({ path: info.outputPath('speed-interval.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1000, 760));
    await expect(page.getByLabel('速度区间终点（秒）', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('speed-interval-narrow.png') });
    await page.getByRole('button', { name: '移除速度区间', exact: true }).click();
    await expect(lane.locator('.studio-speed-clip')).toHaveCount(0);
    await expect(track.locator('.studio-clip')).toHaveCount(3);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally { await finish(app, root); }
});
async function exported(file: string) {
  const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', file])).stdout);
  return { duration: Number(result.format.duration), frames: Number(result.streams.find((s: { codec_type: string }) => s.codec_type === 'video').nb_read_frames) };
}

test('multiple speed intervals keep independent rates when one is removed', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.4');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '添加速度区间', exact: true }).click();
    await page.getByLabel('速度区间终点（秒）', { exact: true }).fill('1.2');
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('1.5');
    await page.getByRole('button', { name: '添加速度区间', exact: true }).click();
    await page.getByRole('button', { name: '输出速率 0.5 倍', exact: true }).click();
    const lane = page.getByLabel('速度轨道', { exact: true });
    await expect(lane.locator('.studio-speed-clip')).toHaveCount(2);
    await expect(lane.getByRole('button', { name: '速度片段 2 倍', exact: true })).toBeVisible();
    await expect(lane.getByRole('button', { name: '速度片段 0.5 倍', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '移除速度区间', exact: true }).click();
    await expect(lane.locator('.studio-speed-clip')).toHaveCount(1);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit.timeline?.segments.filter(segment => segment.speed !== undefined)).toEqual([{ start: 400, end: 1200, speed: 2 }]);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('local speed exports every retained colour and preserves pitch on the retimed audio clock', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-speed-range-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false });
    const sourcePath = join(root, 'recordings/projects', clip.id, 'screen.webm'), original = await readFile(sourcePath);
    await openRecorder(page, clip.id);
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.4');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '添加速度区间', exact: true }).click();
    await page.getByLabel('速度区间终点（秒）', { exact: true }).fill('1.6');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page, clip.id);
    await expect(page.getByLabel('速度轨道', { exact: true }).locator('.studio-speed-clip')).toHaveCount(1);
    const file = join(output, 'local-speed.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const result = await exported(file), expected = clip.durationMs / 1000 - 0.6;
    expect(Math.abs(result.duration - expected)).toBeLessThan(0.15);
    expect(Math.abs(result.frames - expected * 30)).toBeLessThanOrEqual(3);
    for (const [at, channel] of [[0.2, 0], [0.8, 1], [1.4, 2]]) {
      const pixels = await decodedRecordingPixels(page, file, at, [[160, 90]]);
      expect(pixels[0][channel]).toBeGreaterThan(200);
      expect(pixels[0][(channel + 1) % 3]).toBeLessThan(60);
    }
    const tones = await recordingToneAmplitudes(page, file, [{ at: 0.1, frequency: 440 }, { at: 0.7, frequency: 880 }, { at: 0.7, frequency: 1760 }, { at: 1.3, frequency: 1320 }]);
    expect(tones[0]).toBeGreaterThan(0.05);expect(tones[1]).toBeGreaterThan(0.05);expect(tones[2]).toBeLessThan(0.02);expect(tones[3]).toBeGreaterThan(0.05);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('时间线渲染预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).duration), { timeout: 30000 }).toBeCloseTo(expected, 1);
    expect(await readFile(sourcePath)).toEqual(original);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('whole-timeline rate persists as v12, compresses picture and audio onto the output clock at preserved pitch, and the preview matches the export', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-speed-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('2');
    await expect(page.getByRole('status').filter({ hasText: '输出 2.000 秒' })).toBeVisible();
    await page.getByLabel('输出速率滑块', { exact: true }).fill('2');
    await expect(page.getByLabel('输出速率（倍）', { exact: true })).toHaveValue('2');
    await expect(page.getByRole('status').filter({ hasText: '输出 1.000 秒' })).toBeVisible();
    await page.getByRole('button', { name: '输出速率 0.5 倍', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '输出 4.000 秒' })).toBeVisible();
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(12);expect(saved.ok && saved.value?.edit.timeline?.speed).toBe(2);
    const fast = join(output, 'fast.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, fast);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const fastInfo = await exported(fast);
    expect(Math.abs(fastInfo.duration - 1)).toBeLessThan(0.15);expect(Math.abs(fastInfo.frames - 30)).toBeLessThanOrEqual(2);
    const red = await decodedRecordingPixels(page, fast, 0.3, [[160, 90]]);
    expect(red[0][0]).toBeGreaterThan(200);expect(red[0][2]).toBeLessThan(60);
    const blue = await decodedRecordingPixels(page, fast, 0.95, [[160, 90]]);
    expect(blue[0][2]).toBeGreaterThan(200);expect(blue[0][0]).toBeLessThan(60);
    const [tone440, leak880, tone880, shifted1760] = await recordingToneAmplitudes(page, fast,
      [{ at: 0.1, frequency: 440 }, { at: 0.1, frequency: 880 }, { at: 0.6, frequency: 880 }, { at: 0.6, frequency: 1760 }]);
    expect(tone440).toBeGreaterThan(0.05);expect(leak880).toBeLessThan(0.02);
    expect(tone880).toBeGreaterThan(0.05);expect(shifted1760).toBeLessThan(0.02);
    const slow = join(output, 'slow.mp4');
    await page.getByRole('button', { name: '输出速率 0.5 倍', exact: true }).click();
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, slow);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const slowInfo = await exported(slow);
    expect(Math.abs(slowInfo.duration - 4)).toBeLessThan(0.2);expect(Math.abs(slowInfo.frames - 120)).toBeLessThanOrEqual(4);
    const slowRed = await decodedRecordingPixels(page, slow, 1, [[160, 90]]);
    expect(slowRed[0][0]).toBeGreaterThan(200);
    const slowBlue = await decodedRecordingPixels(page, slow, 3.6, [[160, 90]]);
    expect(slowBlue[0][2]).toBeGreaterThan(200);
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('时间线渲染预览', { exact: true }).evaluate(v => (v as HTMLVideoElement).duration), { timeout: 30000 }).toBeCloseTo(1, 1);
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('an off-grid or out-of-range rate reports an invalid output length and blocks save and export without rewriting the project', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const manifest = join(root, 'recordings/projects', clip.id, 'project.json'), before = await readFile(manifest);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('输出速率（倍）', { exact: true }).fill('1.31');
    await expect(page.getByRole('status').filter({ hasText: '输出 无效 秒' })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('速率');await expect(page.getByRole('alert')).toBeFocused();
    expect(await readFile(manifest)).toEqual(before);
    await page.getByLabel('输出速率（倍）', { exact: true }).fill('5');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('速率');
    expect(await readFile(manifest)).toEqual(before);
  } finally { await finish(app, root); }
});

test('speed lane follows appearance and edits a local rate independently of the default', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    const lane = page.locator('.studio-speed-track');
    await expect(lane).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(value => window.easyshot.setAppearance(value), theme);
      await expect(page.locator('.studio-shell')).toHaveCSS('color-scheme', theme);
    }
    const defaults = page.locator('.studio-speed-default');
    await defaults.click();
    await page.getByRole('button', { name: '输出速率 0.75 倍', exact: true }).click();
    await expect(defaults).toContainText('0.75×');
    await page.locator('[data-studio-tab=canvas]').click();
    const range = lane.locator('.studio-speed-clip');
    await expect(range).toHaveCount(0);
    await lane.click({ position: { x: 170, y: 12 } });
    await expect(range).toHaveCount(1);
    await range.click();
    await page.getByRole('button', { name: '时间线速率 0.5 倍', exact: true }).click();
    await expect(range).toHaveAccessibleName('速度片段 0.5 倍');
    await expect(defaults).toContainText('0.75×');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(async id => {
      const result = await window.easyshot.recordingProject(id);
      if (!result.ok) throw Error(result.error);
      return result.value?.edit.timeline;
    }, clip.id);
    expect(saved?.speed).toBe(0.75);
    expect(saved?.segments.map(segment => segment.speed)).toEqual([undefined, 0.5, undefined]);
  } finally { await finish(app, root); }
});
