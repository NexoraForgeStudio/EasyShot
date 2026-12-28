import { test, expect, _electron as electron } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels, recordingToneAmplitudes } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';
const exec = promisify(execFile), probe = ffprobe;

async function exported(file: string) {
  const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', file])).stdout);
  const video = result.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  return { duration: Number(result.format.duration), frames: Number(video.nb_read_frames), width: Number(video.width), height: Number(video.height), codec: String(video.codec_name) };
}
async function openTimeline(page: import('@playwright/test').Page, id: string) {
  await openRecorder(page, id);
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
}
// The seed paints red until 0.8 s of its own clock, green until 1.6 s and blue after, and the capture starts
// slightly behind that clock, so every sample here stays at least 0.3 s inside a colour band.
const channel = (pixel: number[]) => pixel.slice(0, 3).indexOf(Math.max(...pixel.slice(0, 3)));

test('a reversed timeline exports mirrored picture and mirrored original audio as project v16 without touching the source', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-reverse-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false });
    const seconds = clip.durationMs / 1000;
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openTimeline(page, clip.id);
    await expect(page.getByRole('status').filter({ hasText: `输出 ${seconds.toFixed(3)} 秒` })).toBeVisible();
    const toggle = page.getByRole('button', { name: '反向播放整条时间线', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('status').filter({ hasText: '倒放' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: `输出 ${seconds.toFixed(3)} 秒` })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(16);
    expect(saved.ok && saved.value?.edit.timeline?.reverse).toBe(true);
    const mp4 = join(output, 'reversed.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const info = await exported(mp4);
    expect(Math.abs(info.duration - seconds)).toBeLessThan(0.15);
    expect(Math.abs(info.frames - Math.round(clip.durationMs / 1000 * 30))).toBeLessThanOrEqual(4);
    const colourAt = async (file: string, at: number) => channel((await decodedRecordingPixels(page, file, at, [[160, 90]]))[0]);
    expect([await colourAt(mp4, 0.3), await colourAt(mp4, seconds - 1.2), await colourAt(mp4, seconds - 0.3)]).toEqual([2, 1, 0]);
    // The seed rises 440 → 880 → 1320 Hz, so a reversed track must open on the highest tone and end on the lowest.
    const [high, lowLeak, low, highLeak] = await recordingToneAmplitudes(page, mp4,
      [{ at: 0.3, frequency: 1320 }, { at: 0.3, frequency: 440 }, { at: seconds - 0.3, frequency: 440 }, { at: seconds - 0.3, frequency: 1320 }]);
    expect(high).toBeGreaterThan(0.05); expect(lowLeak).toBeLessThan(0.02);
    expect(low).toBeGreaterThan(0.05); expect(highLeak).toBeLessThan(0.02);
    const gif = join(output, 'reversed.gif');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, gif);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 GIF', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 GIF 已导出' })).toBeVisible();
    const gifInfo = await exported(gif);
    expect(Math.abs(gifInfo.frames - Math.round(seconds * 12))).toBeLessThanOrEqual(3);
    expect([gifInfo.width, gifInfo.height, gifInfo.codec]).toEqual([320, 180, 'gif']);
    const decodedGif = join(output, 'reversed-as-h264.mp4');
    await exec(ffmpeg, ['-v', 'error', '-i', gif, '-c:v', h264Encoder, decodedGif]);
    expect(await colourAt(decodedGif, 0.3)).toBe(2);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('时间线渲染预览', { exact: true }).evaluate(v => (v as HTMLVideoElement).duration), { timeout: 30000 }).toBeCloseTo(seconds, 1);
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('a reversed loop replays the mirrored order every cycle, stays at v16 across a relaunch, and an explicit off switch renders forward', async () => {
  let { app, page, root } = await setup();
  const output = await mkdtemp(join(tmpdir(), 'easyshot-reverse-loop-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const seconds = clip.durationMs / 1000;
    await openTimeline(page, clip.id);
    await page.getByRole('button', { name: '循环 2 次', exact: true }).click();
    await page.getByRole('button', { name: '反向播放整条时间线', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: `输出 ${(seconds * 2).toFixed(3)} 秒` })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(16);
    expect(saved.ok && saved.value?.edit.timeline?.reverse).toBe(true);
    expect(saved.ok && saved.value?.edit.timeline?.repeat).toBe(2);
    const mp4 = join(output, 'looped-reverse.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    expect(Math.abs((await exported(mp4)).duration - seconds * 2)).toBeLessThan(0.15);
    // Forward is red, green, blue twice; reversing the joined output mirrors each cycle, so every half opens on blue.
    const colourAt = async (file: string, at: number) => channel((await decodedRecordingPixels(page, file, at, [[160, 90]]))[0]);
    expect([await colourAt(mp4, 0.3), await colourAt(mp4, seconds - 0.3), await colourAt(mp4, seconds + 0.3), await colourAt(mp4, seconds * 2 - 0.3)]).toEqual([2, 0, 2, 0]);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await openTimeline(page, clip.id);
    await expect(page.getByRole('button', { name: '反向播放整条时间线', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('status').filter({ hasText: '循环 2 次' })).toBeVisible();
    await page.getByRole('button', { name: '反向播放整条时间线', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '倒放' })).toBeHidden();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const off = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(off.ok && off.value?.version).toBe(16);
    expect(off.ok && off.value?.edit.timeline?.reverse).toBe(false);
    const plain = join(output, 'forward-again.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, plain);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    expect([await colourAt(plain, 0.3), await colourAt(plain, seconds - 0.3)]).toEqual([0, 2]);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
