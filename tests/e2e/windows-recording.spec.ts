import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';
import { decodedRecordingPixels, recordingToneBandAmplitudes } from './recording-timeline-fixture';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-recording-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
  const bundle = await build({
    entryPoints: ['tests/windows-recording.browser.ts'], bundle: true, write: false, format: 'iife', globalName: 'WindowsRecording',
    footer: { js: 'globalThis.WindowsRecording = WindowsRecording;' },
  });
  await page.addInitScript({ content: bundle.outputFiles[0].text }); await page.reload();
  await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.easyshot.setRecordingQuickAccessEnabled(false))).toMatchObject({ ok: true });
  return { root, app, page };
}

for (const mode of ['silent', 'system', 'microphone', 'both'] as const) {
  test(`Windows generated ${mode} recording pauses, persists editable assets and exports real H.264/AAC`, async ({}, info) => {
    test.skip(process.platform !== 'win32', 'Windows recording pipeline');
    const { root, app, page } = await setup();
    try {
      const result = await page.evaluate(mode => (window as any).WindowsRecording.recordGenerated(mode), mode);
      expect(result.states).toEqual(['recording', 'paused', 'recording', 'finishing', 'finished']);
      expect(result.completed).toBe(1); expect(result.failures).toBe(0);
      expect(result.audioTracks).toBe(mode === 'silent' ? 0 : 1);
      const folder = join(root, 'data', 'recordings', 'projects', result.clip.id);
      const original = await readFile(join(folder, 'master.webm'));
      await writeFile(info.outputPath('generated-source.webm'), original);
      const sourceInfo = await promisify(execFile)(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', join(folder, 'master.webm')]);
      await writeFile(info.outputPath('source-info.json'), sourceInfo.stdout);
      expect(original.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      expect((await stat(join(folder, 'screen.webm'))).size).toBeGreaterThan(0);
      if (mode === 'both') expect((await stat(join(folder, 'camera.webm'))).size).toBeGreaterThan(0);
      const output = join(root, 'output.mp4');
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      const exported = await page.evaluate(async id => {
        const timer = setTimeout(() => { void window.easyshot.cancelExport(); }, 12000);
        try { return await window.easyshot.exportRecording(id, { format: 'mp4' }); }
        finally { clearTimeout(timer); }
      }, result.clip.id);
      expect(exported.ok, exported.ok ? '' : exported.error).toBe(true);
      expect(exported).toMatchObject({ ok: true, value: output });
      expect(await readFile(join(folder, 'master.webm'))).toEqual(original);
      const metadata = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
      const video = metadata.streams.find((stream: any) => stream.codec_type === 'video');
      const audio = metadata.streams.find((stream: any) => stream.codec_type === 'audio');
      expect(video).toMatchObject({ codec_name: 'h264', width: 320, height: 180 });
      expect(Number(metadata.format.duration)).toBeGreaterThan(1.4);
      expect(Number(metadata.format.duration)).toBeLessThan(3.5);
      if (mode === 'silent') expect(audio).toBeUndefined();
      else {
        expect(audio.codec_name).toBe('aac');
        const amplitudes = await recordingToneBandAmplitudes(page, output, [{ at: .4, frequency: 440 }, { at: .4, frequency: 880 }]);
        if (mode === 'system' || mode === 'both') expect(amplitudes[0]).toBeGreaterThan(.05);
        else expect(amplitudes[0]).toBeLessThan(.02);
        if (mode === 'microphone' || mode === 'both') expect(amplitudes[1]).toBeGreaterThan(.05);
        else expect(amplitudes[1]).toBeLessThan(.02);
        if (mode === 'both') for (const amplitude of amplitudes) expect(amplitude).toBeLessThan(.2);
      }
      if (mode === 'both') {
        const pixels = await decodedRecordingPixels(page, output, .4, [[277, 146]]);
        expect(pixels[0][0]).toBeGreaterThan(200); expect(pixels[0][1]).toBeLessThan(30); expect(pixels[0][2]).toBeGreaterThan(160);
      }
      expect((await readdir(join(root, 'data', 'recordings'))).filter(name => name.endsWith('.part'))).toEqual([]);
    } finally {
      await page.evaluate(() => window.easyshot.cancelExport()).catch(() => {});
      await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
      await app.close(); await rm(root, { recursive: true, force: true });
    }
  });
}

test('Windows recording startup failures and missing requested media release resources instead of publishing clips', async () => {
  test.skip(process.platform !== 'win32', 'Windows recording failure paths');
  const { root, app, page } = await setup();
  try {
    const results = await page.evaluate(() => (window as any).WindowsRecording.runStartupFailures());
    expect(results).toHaveLength(5);
    for (const result of results) { expect(result.stopped).toBe(true); expect(result.endCalls).toBe(1); }
    expect(results.find((result: any) => result.mode === 'codec').error).toContain('无法编码');
    expect(results.find((result: any) => result.mode === 'begin').error).toContain('Synthetic begin');
    expect(results.find((result: any) => result.mode === 'constructor').error).toContain('Synthetic constructor');
    expect(results.find((result: any) => result.mode === 'partial-start').error).toContain('Synthetic start');
    expect(await page.evaluate(() => (window as any).WindowsRecording.runAcquisitionFailures())).toHaveLength(4);
    expect(await page.evaluate(() => window.easyshot.recordings())).toMatchObject({ ok: true, value: [] });
    expect(await page.evaluate(() => window.easyshot.interruptedRecordings())).toMatchObject({ ok: true, value: 0 });
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

for (const fps of [15, 60]) test(`Windows generated ${fps} fps recordings retain their export cadence`, async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows capture-rate export');
  const { root, app, page } = await setup();
  try {
    const result = await page.evaluate(fps => (window as any).WindowsRecording.recordGenerated('silent', fps), fps);
    const output = join(root, 'cadence.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    const exported = await page.evaluate(async id => {
      const timer = setTimeout(() => { void window.easyshot.cancelExport(); }, 12000);
      try { return await window.easyshot.exportRecording(id, { format: 'mp4' }); }
      finally { clearTimeout(timer); }
    }, result.clip.id);
    expect(exported.ok, exported.ok ? '' : exported.error).toBe(true);
    const metadata = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate', '-of', 'json', output])).stdout);
    await writeFile(info.outputPath('cadence-metadata.json'), JSON.stringify(metadata, null, 2));
    const source = await promisify(execFile)(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json',
      join(root, 'data', 'recordings', 'projects', result.clip.id, 'master.webm')]);
    await writeFile(info.outputPath('cadence-source.json'), source.stdout);
    const packets = await promisify(execFile)(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_packets',
      '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', output]);
    await writeFile(info.outputPath('cadence-packets.json'), packets.stdout);
    const [numerator, denominator] = metadata.streams[0].avg_frame_rate.split('/').map(Number);
    expect(metadata.streams[0].r_frame_rate).toBe(`${fps}/1`);
    // MF's final packet duration can make the whole short-file average differ
    // slightly from its nominal constant frame cadence.
    expect(Math.abs(numerator / denominator - fps) / fps).toBeLessThan(.02);
  } finally {
    await page.evaluate(() => window.easyshot.cancelExport()).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows writer failure settles once and retains prior chunks even when interrupt cleanup throws', async () => {
  test.skip(process.platform !== 'win32', 'Windows recording write failure');
  const { root, app, page } = await setup();
  try {
    for (const closeFailure of [false, true]) {
      const result = await page.evaluate(value => (window as any).WindowsRecording.runWriteFailure(value), closeFailure);
      expect(result.failures).toBe(1);
      const bytes = await readFile(join(root, 'data', 'recordings', `${result.id}.part`));
      expect(bytes.length).toBeGreaterThan(4);
      expect(bytes.length).toBe(result.persistedBytes);
      expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      expect(result.error).toContain('Synthetic disk write failure');
      if (closeFailure) expect(result.error).toContain('Synthetic close failure');
    }
    expect(await page.evaluate(() => window.easyshot.recordings())).toMatchObject({ ok: true, value: [] });
    expect(await page.evaluate(() => window.easyshot.interruptedRecordings())).toMatchObject({ ok: true, value: 2 });
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('Windows mixed audio input loss automatically finalizes the recorded content once', async () => {
  test.skip(process.platform !== 'win32', 'Windows mixed audio lifecycle');
  const { root, app, page } = await setup();
  try {
    const result = await page.evaluate(() => (window as any).WindowsRecording.recordAudioDisconnect());
    expect(result.notices).toBe(1);
    expect((await stat(join(root, 'data', 'recordings', `${result.clip.id}.webm`))).size).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.easyshot.interruptedRecordings())).toMatchObject({ ok: true, value: 0 });
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('Windows unchanged video content retains the active recording duration', async () => {
  test.skip(process.platform !== 'win32', 'Windows static frame recording');
  const { root, app, page } = await setup();
  try {
    const clip = await page.evaluate(() => (window as any).WindowsRecording.recordStaticContent());
    const output = join(root, 'static-content.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    const exported = await page.evaluate(id => window.easyshot.exportRecording(id, { format: 'mp4' }), clip.id);
    expect(exported.ok, exported.ok ? '' : exported.error).toBe(true);
    const metadata = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', output])).stdout);
    expect(Number(metadata.format.duration)).toBeGreaterThan(1.2);
    expect(Math.abs(Number(metadata.format.duration) - clip.durationMs / 1000)).toBeLessThan(.4);
  } finally {
    await page.evaluate(() => window.easyshot.cancelExport()).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows hidden main window encodes multiple frames from a full-size recording canvas', async () => {
  test.skip(process.platform !== 'win32', 'Windows hidden canvas capture');
  const { root, app, page } = await setup();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    const clip = await page.evaluate(() => (window as any).WindowsRecording.recordHiddenLargeContent());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    const source = join(root, 'data', 'recordings', `${clip.id}.webm`);
    const metadata = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_frames',
      '-show_entries', 'stream=nb_read_frames,width,height:frame=best_effort_timestamp_time', '-of', 'json', source])).stdout);
    expect(metadata.streams[0]).toMatchObject({ width: 1920, height: 1200 });
    expect(Number(metadata.streams[0].nb_read_frames)).toBeGreaterThan(25);
    const times = metadata.frames.map((frame: any) => Number(frame.best_effort_timestamp_time)).filter(Number.isFinite);
    expect(times.at(-1) - times[0], 'Fresh frames must continue through the recording, not only at startup').toBeGreaterThan(clip.durationMs / 1000 - .5);
  } finally {
    await app.evaluate(({ BrowserWindow, dialog }) => { BrowserWindow.getAllWindows()[0]?.show(); dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('Windows recording preparation surfaces disabled-device privacy errors before acquisition', async () => {
  test.skip(process.platform !== 'win32', 'Windows device privacy preparation');
  const { root, app, page } = await setup();
  try {
    await app.evaluate(({ systemPreferences, desktopCapturer, nativeImage, shell }) => {
      const read = systemPreferences.getMediaAccessStatus, sources = desktopCapturer.getSources, open = shell.openExternal;
      Object.assign(globalThis, { windowsPrivacyURLs: [], windowsMediaRestore: () => { systemPreferences.getMediaAccessStatus = read; desktopCapturer.getSources = sources; shell.openExternal = open; } });
      shell.openExternal = async url => { (globalThis as any).windowsPrivacyURLs.push(url); };
      systemPreferences.getMediaAccessStatus = media => media === 'screen' ? 'granted' : 'denied';
      desktopCapturer.getSources = async () => [{ id: 'screen:31337:0', name: 'Generated source', display_id: '31337', thumbnail: nativeImage.createEmpty(), appIcon: null }];
    });
    for (const media of ['microphone', 'camera']) {
      const result = await page.evaluate(media => window.easyshot.prepareRecording({ sourceId: 'screen:31337:0', microphone: media === 'microphone', camera: media === 'camera', systemAudio: false, video: { fps: 30 } }), media);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain(media === 'microphone' ? 'Windows 麦克风' : 'Windows 摄像头');
        await page.evaluate(error => (window as any).WindowsRecording.showPermissionHelp(error), result.error);
        const help = page.locator('#windows-permission-fixture');
        await help.getByRole('button', { name: '打开系统设置', exact: true }).click();
        await expect(help.getByRole('status')).toContainText('已打开 Windows 隐私设置');
      }
    }
    expect(await app.evaluate(() => (globalThis as any).windowsPrivacyURLs)).toEqual(['ms-settings:privacy-microphone', 'ms-settings:privacy-webcam']);
    await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'granted'; });
    expect(await page.evaluate(() => window.easyshot.prepareRecording({ sourceId: 'screen:31337:0', microphone: true, camera: true, systemAudio: false, video: { fps: 30 } }))).toMatchObject({ ok: true });
    expect(await page.evaluate(() => window.easyshot.endRecordingCapture())).toMatchObject({ ok: true });
  } finally {
    await app.evaluate(() => (globalThis as any).windowsMediaRestore?.());
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
