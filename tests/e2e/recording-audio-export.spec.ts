import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { recordingToneAmplitudes, seedTimelineRecording } from './recording-timeline-fixture';

test('audio export applies the retained cut in real WAV output', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-audio-export-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('1.5');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await expect(page.getByRole('group', { name: '音频导出选项' })).toBeVisible();
    await page.getByLabel('音频导出格式', { exact: true }).selectOption('wav');

    const wav = join(output, 'mixed.wav');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, wav);
    await page.getByRole('button', { name: '导出混合音频', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '混合音频已导出' })).toBeVisible();
    const bytes = await readFile(wav);
    expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString()).toBe('WAVE');
    const [first, second] = await recordingToneAmplitudes(page, wav, [{ at: 0.1, frequency: 440 }, { at: 1.1, frequency: 880 }]);
    expect(first).toBeGreaterThan(0.12);
    expect(second).toBeGreaterThan(0.12);
    expect(await page.evaluate(async bytes => {
      const audio = await new AudioContext().decodeAudioData(Uint8Array.from(bytes).buffer);
      return audio.duration;
    }, [...bytes])).toBeCloseTo(1.5, 1);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('audio export produces a decodable MP3 with the selected timeline duration', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-mp3-export-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByLabel('音频导出格式', { exact: true }).selectOption('mp3');
    const mp3 = join(output, 'mixed.mp3');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp3);
    await page.getByRole('button', { name: '导出混合音频', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '混合音频已导出' })).toBeVisible();
    const bytes = await readFile(mp3);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(bytes.subarray(0, 3))).toBe('ID3');
    const [amplitude] = await recordingToneAmplitudes(page, mp3, [{ at: 0.2, frequency: 440 }]);
    expect(amplitude).toBeGreaterThan(0.08);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
