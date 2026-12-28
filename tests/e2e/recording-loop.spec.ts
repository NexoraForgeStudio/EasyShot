import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels, recordingToneAmplitudes } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpeg, ffprobe } from '../fixtures/media-engine';
const exec = promisify(execFile), probe = ffprobe;

async function exported(file: string) {
  const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', file])).stdout);
  const video = result.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  return { duration: Number(result.format.duration), frames: Number(video.nb_read_frames), width: Number(video.width), height: Number(video.height) };
}

test('a three-cycle loop persists as v15 and replays picture, audio and cut order in the export, GIF and preview', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-loop-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('2');
    await expect(page.getByRole('status').filter({ hasText: '输出 2.000 秒' })).toBeVisible();
    await page.getByRole('button', { name: '循环 3 次', exact: true }).click();
    await expect(page.getByLabel('循环次数', { exact: true })).toHaveValue('3');
    await expect(page.getByRole('status').filter({ hasText: '循环 3 次' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '输出 6.000 秒' })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(15);expect(saved.ok && saved.value?.edit.timeline?.repeat).toBe(3);
    const mp4 = join(output, 'loop.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const info = await exported(mp4);
    expect(Math.abs(info.duration - 6)).toBeLessThan(0.2);expect(Math.abs(info.frames - 180)).toBeLessThanOrEqual(6);
    // Red holds until 0.8 s and green until 1.6 s of every cycle, so cycle 2 and 3 must show cycle 1 colours.
    const firstRed = await decodedRecordingPixels(page, mp4, 0.3, [[160, 90]]);
    expect(firstRed[0][0]).toBeGreaterThan(200);expect(firstRed[0][1]).toBeLessThan(60);
    const secondGreen = await decodedRecordingPixels(page, mp4, 3, [[160, 90]]);
    expect(secondGreen[0][1]).toBeGreaterThan(200);expect(secondGreen[0][0]).toBeLessThan(60);
    const secondRed = await decodedRecordingPixels(page, mp4, 2.3, [[160, 90]]);
    expect(secondRed[0][0]).toBeGreaterThan(200);expect(secondRed[0][2]).toBeLessThan(60);
    const lastBlue = await decodedRecordingPixels(page, mp4, 5.9, [[160, 90]]);
    expect(lastBlue[0][2]).toBeGreaterThan(200);expect(lastBlue[0][0]).toBeLessThan(60);
    // The original 440 Hz stretch is gone after 2 s, so hearing it again at 2.4 s is only possible from a replay.
    const [early, repeated, repeatedLeak, middle] = await recordingToneAmplitudes(page, mp4,
      [{ at: 0.4, frequency: 440 }, { at: 2.4, frequency: 440 }, { at: 2.4, frequency: 880 }, { at: 3.2, frequency: 880 }]);
    expect(early).toBeGreaterThan(0.05);expect(repeated).toBeGreaterThan(0.05);
    expect(repeatedLeak).toBeLessThan(0.02);expect(middle).toBeGreaterThan(0.05);
    const gif = join(output, 'loop.gif');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, gif);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 GIF', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 GIF 已导出' })).toBeVisible();
    const gifInfo = await exported(gif);
    expect(Math.abs(gifInfo.frames - 72)).toBeLessThanOrEqual(4);expect([gifInfo.width, gifInfo.height]).toEqual([320, 180]);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('时间线渲染预览', { exact: true }).evaluate(v => (v as HTMLVideoElement).duration), { timeout: 30000 }).toBeCloseTo(6, 1);
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('an out-of-range or over-budget loop reports an invalid length and is refused before ffmpeg without rewriting the project', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-loop-refuse-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const manifest = join(root, 'recordings/projects', clip.id, 'project.json'), before = await readFile(manifest);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('循环次数', { exact: true }).fill('8');
    await expect(page.getByRole('status').filter({ hasText: '输出 无效 秒' })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('循环次数');await expect(page.getByRole('alert')).toBeFocused();
    expect(await readFile(manifest)).toEqual(before);
    await page.getByLabel('循环次数', { exact: true }).fill('2.5');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('循环次数');
    expect(await readFile(manifest)).toEqual(before);
    await page.locator('[data-studio-tab=speed]').click();
    const inspector = page.locator('.compact-segment-list');
    const height = await inspector.evaluate(node => node.clientHeight);
    // Eleven cuts times six cycles is 66 render branches, one over the 64-branch budget.
    await page.getByRole('button', { name: '循环 6 次', exact: true }).click();
    for (let cut = 1; cut <= 10; cut++) {
      await page.getByLabel('选择片段', {exact:true}).selectOption(String(cut-1));
      // Cut boundaries are integer milliseconds, so keep the entered seconds exact.
      await page.getByLabel('时间线播放头（秒）', { exact: true }).fill(String(cut * 200 / 1000));
      await page.getByRole('button', { name: '在播放头拆分', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: `保留 ${cut + 1} 段` })).toBeVisible();
    }
    await expect(page.getByRole('status').filter({ hasText: '输出 无效 秒' })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(inspector.locator('.compact-segment-row')).toHaveCount(1);
    expect(await inspector.evaluate(node => node.clientHeight)).toBe(height);
    await expect(page.getByRole('alert')).toContainText('64');
    const mp4 = join(output, 'must-not-exist.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('64');
    expect(await readFile(manifest)).toEqual(before);
    await expect(readFile(mp4)).rejects.toThrow();
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
