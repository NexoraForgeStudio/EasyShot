import { test, expect, _electron as electron } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels, recordingToneAmplitudes } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpeg, ffprobe } from '../fixtures/media-engine';
const exec = promisify(execFile);

function wav() {
  const samples = 4 * 48000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length - 8, 4);bytes.write('WAVEfmt ', 8);bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);bytes.writeUInt16LE(1, 22);bytes.writeUInt32LE(48000, 24);bytes.writeUInt32LE(96000, 28);
  bytes.writeUInt16LE(2, 32);bytes.writeUInt16LE(16, 34);bytes.write('data', 36);bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 600 * i / 48000) * 6553), 44 + i * 2);
  return bytes;
}
test('post-record crop and original volume/fades persist as v4 and produce exact decoded dimensions, pixels and measured audio envelopes', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-post-output-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, spatial: true });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '背景', exact: true }).click();await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await rail.getByRole('button', { name: '速度', exact: true }).click();await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('2');
    await rail.getByRole('button', { name: '背景', exact: true }).click();await page.locator('summary').filter({ hasText: '裁剪与画面位置' }).click();
    for (const [name, value] of [['后期裁剪 X', '40'], ['后期裁剪 Y', '20'], ['后期裁剪宽度', '160'], ['后期裁剪高度', '100']]) await page.getByLabel(name, { exact: true }).fill(value);
    await page.getByRole('button', { name: '应用后期裁剪', exact: true }).click();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    // Use the save API for 50% source volume and 0.4-second fades.
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id).then(project => {
      if (!project.ok || !project.value?.edit.timeline) throw new Error(project.error ?? 'Missing recording');
      const timeline = { ...project.value.edit.timeline, audio: { volume: 0.5, muted: false, fadeIn: 400, fadeOut: 400 } };
      return window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, project.value.revision);
    }), clip.id);
    expect(saved.ok && saved.value?.version).toBe(4);expect(saved.ok && saved.value?.edit.timeline?.crop).toEqual({ x: 40, y: 20, width: 160, height: 100 });
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();await openRecorder(page, clip.id);
    const file = join(output, 'crop.mp4');await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const pixels = await decodedRecordingPixels(page, file, 0.5, [[30, 30], [0, 0]]);
    expect(Math.min(...pixels[0].slice(0, 3))).toBeGreaterThan(220);expect(Math.max(...pixels[1].slice(0, 3))).toBeLessThan(60);
    const [early, middle, late] = await recordingToneAmplitudes(page, file, [{ at: 0, frequency: 440 }, { at: 1.1, frequency: 880 }, { at: 1.8, frequency: 1320 }]);
    expect(middle).toBeGreaterThan(0.08);expect(middle).toBeLessThan(0.12);expect(early).toBeLessThan(0.04);expect(late).toBeLessThan(0.04);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('时间线渲染预览', { exact: true }).evaluate(v => [(v as HTMLVideoElement).videoWidth, (v as HTMLVideoElement).videoHeight])).toEqual([160, 100]);
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(source);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('managed local music mixes on the output clock, survives removal of the selected file and offline restart, and import cancellation is not success', async () => {
  const fixture = await setup(), { page, root } = fixture;let app = fixture.app;
  const output = await mkdtemp(join(tmpdir(), 'easyshot-music-output-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true }), selected = join(output, '配乐.wav');await writeFile(selected, wav());
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, selected);
    const imported = await page.evaluate(id => window.easyshot.importRecordingMusic(id), clip.id);
    if (!imported.ok || !imported.value) throw new Error(imported.error ?? 'Music import failed');
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!project.ok || !project.value) throw new Error(project.error ?? 'Project did not load');
    const timeline = {
      source: 'master' as const, segments: [{ start: 0, end: 2000 }],
      camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      audio: { volume: 1, muted: true, fadeIn: 0, fadeOut: 0, music: { asset: imported.value, volume: 0.5, start: 500, offset: 500, fadeIn: 100, fadeOut: 100 } },
    };
    const saved = await page.evaluate(({ id, edit, timeline, revision }) => window.easyshot.saveRecordingEdit(id, { ...edit, timeline }, revision), { id: clip.id, edit: project.value.edit, timeline, revision: project.value.revision });
    if (!saved.ok) throw new Error(saved.error);
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    const cancelled = await page.evaluate(id => window.easyshot.importRecordingMusic(id), clip.id);
    expect(cancelled.ok).toBe(true);expect(cancelled.value).toBeNull();
    const kept = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(kept.ok && kept.value?.edit.timeline?.audio?.music?.asset.name).toBe('配乐.wav');await unlink(selected);
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    const reopened = await app.firstWindow(), persisted = await reopened.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!persisted.ok || !persisted.value?.edit.timeline) throw new Error('Music project did not reopen');
    expect(persisted.value.edit.timeline.audio?.music?.asset.name).toBe('配乐.wav');
    const file = join(output, 'music.mp4');await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await reopened.evaluate(p => window.easyshot.exportRecordingTimeline(p.id, p.edit.timeline!, p.revision, 'mp4'), persisted.value);
    expect(result.ok).toBe(true);
    const [silence, music, original] = await recordingToneAmplitudes(reopened, file, [{ at: 0.1, frequency: 600 }, { at: 1.1, frequency: 600 }, { at: 1.1, frequency: 880 }]);
    expect(silence).toBeLessThan(0.005);expect(music).toBeGreaterThan(0.08);expect(music).toBeLessThan(0.12);expect(original).toBeLessThan(0.005);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('AAC music keeps both tone gains with reversed cuts, crop, independent camera and background, while GIF stays silent and bad imports fail', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-music-composition-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: true, spatial: true });
    const source = join(output, 'tone.wav'), selected = join(output, 'tone.m4a');await writeFile(source, wav());
    await exec(ffmpeg, ['-v', 'error', '-i', source, '-c:a', 'aac', '-b:a', '160k', '-f', 'mp4', selected]);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, selected);
    const imported = await page.evaluate(id => window.easyshot.importRecordingMusic(id), clip.id);
    if (!imported.ok || !imported.value) throw new Error('AAC import failed');
    const timeline = {
      source: 'screen' as const, segments: [{ start: 1600, end: 2400 }, { start: 0, end: 800 }],
      camera: { visible: true, x: 0.75, y: 0.65, width: 0.23, height: 0.32 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      crop: { x: 40, y: 20, width: 160, height: 100 },
      composition: { enabled: true, aspect: '1:1' as const, width: 240, zooms: [], frame: { background: 'solid' as const, color: '#ff00ff', colorEnd: '#087f72', padding: 20, radius: 0, shadow: 'none' as const } },
      audio: { volume: 0.5, muted: false, fadeIn: 0, fadeOut: 0, music: { asset: imported.value, volume: 0.5, start: 100, offset: 0, fadeIn: 200, fadeOut: 200 } },
    };
    for (const format of ['mp4', 'gif'] as const) {
      const file = join(output, `mixed.${format}`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
      const result = await page.evaluate(({ id, timeline, format }) => window.easyshot.exportRecordingTimeline(id, timeline, 0, format), { id: clip.id, timeline, format });
      if (!result.ok) throw new Error(result.error);
      const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])).stdout);
      expect(info.streams.find((s: { codec_type: string }) => s.codec_type === 'video').width).toBe(240);
      expect(Math.abs(Number(info.format.duration) - 1.6)).toBeLessThan(0.13);
      if (format === 'mp4') {
        const tones = await recordingToneAmplitudes(page, file, [{ at: 0.35, frequency: 600 }, { at: 0.35, frequency: 1320 }, { at: 1.1, frequency: 440 }]);
        for (const amplitude of tones) { expect(amplitude).toBeGreaterThan(0.08);expect(amplitude).toBeLessThan(0.12); }
        const pixels = await decodedRecordingPixels(page, file, 0.4, [[5, 5], [65, 95]]);
        expect(pixels[0][0]).toBeGreaterThan(200);expect(pixels[0][2]).toBeGreaterThan(200);expect(Math.min(...pixels[1].slice(0, 3))).toBeGreaterThan(220);
      } else expect(info.streams.some((s: { codec_type: string }) => s.codec_type === 'audio')).toBe(false);
    }
    const bad = join(output, 'bad.mp3');await writeFile(bad, 'not audio');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, bad);
    const rejected = await page.evaluate(id => window.easyshot.importRecordingMusic(id), clip.id);expect(rejected.ok).toBe(false);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('real MP3 music decodes through the bundled engine and adds measured sound to a source without audio', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-mp3-output-'));
  try {
    const clip = await seedTimelineRecording(page, {}), bytes = await readFile(resolve('tests/fixtures/music-tone.mp3'));
    const selected = join(output, 'tone.mp3');await writeFile(selected, bytes);
    // Owned 600-Hz / 0.2-amplitude sine fixture, encoded with LAME; no test-time encoder dependency.
    await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, selected);
    const imported = await page.evaluate(id => window.easyshot.importRecordingMusic(id), clip.id);
    if (!imported.ok || !imported.value) throw new Error('MP3 import failed');
    expect(imported.value.bytes).toBe(bytes.length);await unlink(selected);
    const listed = await page.evaluate(() => window.easyshot.recordings());
    expect(listed.ok && listed.value.find(value => value.id === clip.id)?.totalBytes).toBe(clip.totalBytes + bytes.length);
    const timeline = {
      source: 'screen' as const, segments: [{ start: 0, end: 1600 }],
      camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music: { asset: imported.value, volume: 0.5, start: 200, offset: 100, fadeIn: 0, fadeOut: 0 } },
    };
    const file = join(output, 'mp3-music.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await page.evaluate(({ id, timeline }) => window.easyshot.exportRecordingTimeline(id, timeline, 0, 'mp4'), { id: clip.id, timeline });
    if (!result.ok) throw new Error(result.error);
    const [silence, tone] = await recordingToneAmplitudes(page, file, [{ at: 0, frequency: 600 }, { at: 0.7, frequency: 600 }]);
    expect(silence).toBeLessThan(0.005);expect(tone).toBeGreaterThan(0.08);expect(tone).toBeLessThan(0.12);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
