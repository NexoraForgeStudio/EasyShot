import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowSystemAudio, cancelRegionSelection, closeRecordingOptions, finishRecording,
  openRecordBar, openRecordingSettings, pickSource, previewClipId, recordButton, returnedBar,
  selectRecordingRegion, selectRecordingWindow, setDevice, setRecordingOutput, settledClip,
  startRecording, stopRecording,
} from './recorder-fixture';
import { ffprobe } from '../fixtures/media-engine';

const exec = promisify(execFile);
type FixtureWindow = Window & { r1: { stream: MediaStream; canvas: HTMLCanvasElement; timer: number; frames: number }; r1Audio: AudioContext[] };
// The fixture display is 1280 × 720 DIP and its thumbnail 640 × 360, so this drag asks for half the screen in
// display coordinates and the recorder crops 320 × 180 device pixels out of the 640 × 360 capture stream.
const REGION = { x: 320, y: 180, width: 640, height: 360 };

async function setup(options: { systemAudio?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recording-video-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: '录屏', exact: true })).toBeVisible();
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360; return c.toDataURL();
  });
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen }, png) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    const real = screen.getAllDisplays()[0];
    screen.getAllDisplays = () => [{ ...real, id: 123, bounds: { x: 0, y: 0, width: 1280, height: 720 }, scaleFactor: 1, size: { width: 1280, height: 720 } }];
    desktopCapturer.getSources = async () => [
      { id: 'screen:123:0', display_id: '123', name: 'R1 screen', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) },
      { id: 'window:456:0', display_id: '', name: 'R1 window', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) },
    ];
  }, png);
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
    const { ScrollInput } = load(`${app.getAppPath()}/dist-electron/electron/scroll-input.js`);
    ScrollInput.prototype.bounds = async () => ({ x: 100, y: 100, width: 640, height: 360 });
    ScrollInput.prototype.focus = async () => {};
    // The Window tile offers only windows the platform can locate, so the fixture window needs a native rectangle.
    ScrollInput.prototype.windows = async () => [{ id: '456', name: 'R1 window', bounds: { x: 100, y: 100, width: 640, height: 360 } }];
  });
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const ctx = c.getContext('2d')!;
      const draw = () => {
        ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#0000ff'; ctx.fillRect(160, 90, 320, 180);
        ctx.fillStyle = '#00ff00'; ctx.fillRect(380, 190, 50, 40);
        ctx.fillStyle = `rgb(0,0,${160 + (fixture.frames++ % 80)})`; ctx.fillRect(180, 100, 20, 20);
      };
      const stream = c.captureStream(60);
      const fixture = { stream, canvas: c, timer: 0, frames: 0 };
      (window as FixtureWindow).r1 = fixture;
      draw(); fixture.timer = window.setInterval(draw, 1000 / 60);
      return stream;
    };
    // The countdown window is a separate desktop surface; a spec that measures the capture wants no wait in it.
    void (async () => {
      const current = await window.easyshot.recordingPreferences();
      if (!current.ok) throw new Error(current.error);
      await window.easyshot.setRecordingPreferences({ ...current.value, countdownSeconds: 0 });
    })();
  });
  await expect.poll(() => page.evaluate(async () => { const result = await window.easyshot.recordingPreferences(); return result.ok && result.value.countdownSeconds; })).toBe(0);
  if (options.systemAudio) await allowSystemAudio(app);
  const bar = await openRecordBar(app, page);
  await pickSource(bar, 'R1 screen');
  return { root, app, page, bar };
}
async function finish(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await app.close(); await rm(root, { recursive: true, force: true });
}
async function probe(path: string) {
  return JSON.parse((await exec(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_frames', '-of', 'json', path], { maxBuffer: 8 * 1024 * 1024 })).stdout) as {
    streams: { width: number; height: number }[];
    frames: { best_effort_timestamp_time: string }[];
  };
}
async function raster(page: Page, bytes: Buffer, mime = 'video/webm') {
  return page.evaluate(async ({ bytes, mime }) => {
    const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mime }));
    try {
      video.src = url; video.muted = true; await video.play();
      await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
      video.pause(); video.currentTime = 0.4;
      await new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }));
      const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
      const ctx = c.getContext('2d')!; ctx.drawImage(video, 0, 0);
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
      let outsideRed = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 180 && pixels[i + 1] < 60 && pixels[i + 2] < 60) outsideRed++;
      return { outsideRed, blue: [...ctx.getImageData(50, 40, 1, 1).data], green: [...ctx.getImageData(120, 55, 1, 1).data] };
    } finally { video.pause(); URL.revokeObjectURL(url); }
  }, { bytes: [...bytes], mime });
}

test('region recording encodes only selected pixels at exact proportional size and requested frame cadence, with pause/resume', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingRegion(app, bar, REGION);
    await setRecordingOutput(bar, { width: 160, fps: 15 });
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1000);
    await controls.getByRole('button', { name: '暂停录制', exact: true }).click();
    await expect(controls.getByRole('status')).toContainText('已暂停');
    await page.waitForTimeout(400);
    await controls.getByRole('button', { name: '继续录制', exact: true }).click();
    await page.waitForTimeout(1400);
    const { clip, path } = await finishRecording(app, page, controls, root);
    const info = await probe(path);
    expect([info.streams[0].width, info.streams[0].height]).toEqual([160, 90]);
    const times = info.frames.map(f => Number(f.best_effort_timestamp_time));
    const cadence = (times.length - 1) / (times.at(-1)! - times[0]);
    expect(cadence).toBeGreaterThan(13); expect(cadence).toBeLessThanOrEqual(16);
    expect(clip.durationMs).toBeGreaterThan(2300); expect(clip.durationMs).toBeLessThan(3300);
    const pixels = await raster(page, await readFile(path));
    expect(pixels.outsideRed).toBe(0); expect(pixels.blue[2]).toBeGreaterThan(200); expect(pixels.green[1]).toBeGreaterThan(200);
    expect(await page.evaluate(() => (window as FixtureWindow).r1.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
    expect((await page.evaluate(() => window.easyshot.history())).value).toHaveLength(0);
  } finally { await finish(app, root); }
});

test('region cancellation never starts capture, changing source invalidates selection and invalid output is refused', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await cancelRegionSelection(app, bar);
    expect(await page.evaluate(() => 'r1' in window)).toBe(false);
    await selectRecordingRegion(app, bar, REGION);
    await expect(recordButton(bar)).toHaveAttribute('title', /^R1 screen · 640 × 360 · 开始录制$/);
    await bar.getByRole('button', { name: '录制整个屏幕', exact: true }).click();
    await expect(bar.getByRole('button', { name: '录制整个屏幕', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // Re-picking the source resolves a fresh target, and a full-screen target carries no crop size in its hint.
    await expect(recordButton(bar)).toHaveAttribute('title', /^R1 screen · 开始录制$/);
    await selectRecordingWindow(app, bar, '456');
    await expect(bar.getByRole('button', { name: '录制窗口', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(recordButton(bar)).toHaveAttribute('title', /^R1 window · 开始录制$/);
    // The redesign gave the bar a width row that clamps on blur, so an out-of-range number never leaves it. The refusals
    // this test used to read from the preflight's focusable alert now come from the two walls behind the row — the
    // preference store and the recorder's own option parser — and both still name the width and still record nothing.
    await setRecordingOutput(bar, { width: 0 });
    await expect(bar.getByLabel('录屏输出宽度', { exact: true })).toHaveValue('1920');
    const refused = await page.evaluate(async () => {
      const current = await window.easyshot.recordingPreferences();
      if (!current.ok) throw new Error(current.error);
      return [
        await window.easyshot.setRecordingPreferences({ ...current.value, sizeMode: 'width', outputWidth: 0 }),
        await window.easyshot.prepareRecording({ sourceId: 'screen:123:0', microphone: false, systemAudio: false, video: { fps: 30, width: 0 } }),
      ];
    });
    expect(refused.every(result => !result.ok)).toBe(true);
    expect(refused.map(result => result.error).join('\n')).toContain('宽度');
    // The redesign's Auto tile chooses sizeMode 'width' at 1920 as its own action, so the mode is not what a refused width
    // can disturb here. The value is: the row's blur handler and both IPC paths above reject 0, and the store keeps
    // the 1920 the row shows.
    expect(await page.evaluate(async () => { const result = await window.easyshot.recordingPreferences(); return result.ok && result.value.outputWidth; })).toBe(1920);
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
    expect(await page.evaluate(() => 'r1' in window)).toBe(false);
  } finally { await finish(app, root); }
});

test('whole-window recording honors 60 fps and native dimensions while controls stay visible in the minimum window', async ({}, info) => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingWindow(app, bar, '456');
    await openRecordingSettings(bar);
    await expect(bar.getByRole('group', { name: '最大分辨率', exact: true }).getByRole('button', { name: '原始', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.getByRole('group', { name: '帧率', exact: true }).getByRole('button', { name: '30 FPS', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await bar.getByRole('group', { name: '帧率', exact: true }).getByRole('button', { name: '60 FPS', exact: true }).click();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await expect(controls.getByRole('button', { name: '停止并预览', exact: true })).toBeInViewport();
    await controls.screenshot({ path: info.outputPath('recording-video.png') });
    await page.waitForTimeout(2200);
    const { path } = await finishRecording(app, page, controls, root), metadata = await probe(path);
    expect([metadata.streams[0].width, metadata.streams[0].height]).toEqual([640, 360]);
    // Whole milliseconds: WebM stamps a 16 ms grid exactly and seconds carry the binary error past it. Measured over
    // 4 s, a warm take paces one frame per floored setInterval tick — mean step 16.03 ms — so a 2.2 s sample
    // estimates anywhere from 62.4 to 62.6 frames per second. The ceiling is therefore the frame count the 16 ms grid
    // allows across the sample, with one frame for the partial tick at its end; the floor still catches a starved take.
    const stamps = metadata.frames.map(f => Math.round(Number(f.best_effort_timestamp_time) * 1000));
    const span = stamps.at(-1)! - stamps[0];
    const delivered = stamps.length - 1;
    expect(delivered * 1000 / span).toBeGreaterThan(50);
    expect(delivered, `${stamps.length} frames across ${span} ms`).toBeLessThanOrEqual(Math.floor(span / Math.floor(1000 / 60)) + 1);
    expect(await page.evaluate(() => (window as FixtureWindow).r1.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
  } finally { await finish(app, root); }
});

test('region resize retains both real audio tones and exact WebM/MP4 dimensions without modifying the master', async ({}, info) => {
  const { app, page, root, bar } = await setup({ systemAudio: true });
  const output = await mkdtemp(join(tmpdir(), 'easyshot-recording-video-export-'));
  try {
    await selectRecordingRegion(app, bar, REGION);
    await page.evaluate(() => {
      const context = new AudioContext(); (window as FixtureWindow).r1Audio = [context];
      const tone = async (frequency: number) => {
        const oscillator = context.createOscillator(), gain = context.createGain(), output = context.createMediaStreamDestination();
        oscillator.frequency.value = frequency; gain.gain.value = 0.2;
        oscillator.connect(gain).connect(output); oscillator.start(); await context.resume(); return output.stream;
      };
      const video = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async () => new MediaStream([...(await video()).getVideoTracks(), ...(await tone(440)).getAudioTracks()]);
      navigator.mediaDevices.getUserMedia = async () => tone(880);
    });
    await setDevice(bar, '系统音频', true);
    await setDevice(bar, '麦克风', true);
    await setRecordingOutput(bar, { width: 160 });
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    const start = await page.evaluate(() => (window as FixtureWindow).r1Audio.map(context => context.currentTime));
    await expect.poll(() => page.evaluate(start => Math.min(...(window as FixtureWindow).r1Audio.map((c, i) => c.currentTime - start[i])), start)).toBeGreaterThan(2.1);
    const { clip, path } = await finishRecording(app, page, controls, root), before = await readFile(path);
    await info.attach('region-master.webm', { body: before, contentType: 'video/webm' });
    const encoded = await probe(path), times = encoded.frames.map(f => Number(f.best_effort_timestamp_time));
    const cadence = (times.length - 1) / (times.at(-1)! - times[0]);
    expect(cadence).toBeGreaterThan(27); expect(cadence).toBeLessThanOrEqual(32);
    const levels = await page.evaluate(async bytes => {
      const context = new OfflineAudioContext(1, 48000, 48000), audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer);
      const samples = audio.getChannelData(0).subarray(Math.round(audio.sampleRate * 0.8), Math.round(audio.sampleRate * 1.8));
      return [440, 880].map(frequency => {
        let real = 0, imaginary = 0;
        for (let i = 0; i < samples.length; i++) { const phase = 2 * Math.PI * frequency * i / audio.sampleRate; real += samples[i] * Math.cos(phase); imaginary += samples[i] * Math.sin(phase); }
        return 2 * Math.hypot(real, imaginary) / samples.length;
      });
    }, [...before]);
    for (const level of levels) { expect(level).toBeGreaterThan(0.07); expect(level).toBeLessThan(0.13); }
    const mp4 = join(output, 'region.mp4');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await expect(page.getByLabel('时间线导出', { exact: true })).toBeVisible();
    await page.getByText('原片直接导出（不套用时间线）', { exact: true }).click();
    await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已导出 MP4' })).toBeVisible();
    const metadata = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', mp4])).stdout);
    const video = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    expect([video.width, video.height, video.codec_name]).toEqual([160, 90, 'h264']);
    expect(metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'audio').codec_name).toBe('aac');
    expect(await readFile(path)).toEqual(before);
    for (const pixels of [await raster(page, before), await raster(page, await readFile(mp4), 'video/mp4')]) {
      expect(pixels.outsideRed).toBe(0); expect(pixels.blue[2]).toBeGreaterThan(200); expect(pixels.green[1]).toBeGreaterThan(200);
    }
    // The take itself was a plain WebM — this test never asked for Keep editable media — and the only reason it is
    // reported as editable is that the studio adopted it when it opened (recorder-fixture.ts settledClip). The
    // export must not turn that one-time adoption into a re-encode, so the gate is the unchanged master bytes.
    expect(clip.editable).toBe(true);
    expect(clip.compound).toBeFalsy();
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('stale display selections reject before acquisition and live display changes stop safely with a retained clip', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingRegion(app, bar, REGION);
    await app.evaluate(({ screen }) => {
      const display = screen.getAllDisplays()[0]; screen.getAllDisplays = () => [{ ...display, scaleFactor: 2 }];
    });
    await recordButton(bar).click();
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('重新选择');
    expect(await page.evaluate(() => 'r1' in window)).toBe(false);
    await app.evaluate(({ screen }) => {
      const display = screen.getAllDisplays()[0]; screen.getAllDisplays = () => [{ ...display, scaleFactor: 1 }];
    });
    await selectRecordingRegion(app, refused, REGION);
    const controls = await startRecording(app, refused);
    await page.waitForTimeout(1100);
    await app.evaluate(({ screen }) => {
      const display = screen.getAllDisplays()[0]; screen.getAllDisplays = () => [];
      screen.emit('display-removed', {}, display);
    });
    await expect(page.getByRole('alert')).toContainText('断开');
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as FixtureWindow).r1.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
    const result = await page.evaluate(() => window.easyshot.recordings());
    expect(result.ok && result.value.length).toBe(1);
  } finally { await finish(app, root); }
});

test('a resizing media source never expands the recorded region and releases all tracks after auto-stop', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingRegion(app, bar, REGION);
    await startRecording(app, bar);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { const fixture = (window as FixtureWindow).r1; fixture.canvas.width = 800; fixture.canvas.height = 450; });
    await expect(page.getByRole('alert')).toContainText('来源尺寸已变化');
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as FixtureWindow).r1.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
    const result = await page.evaluate(() => window.easyshot.recordings());
    if (!result.ok) throw new Error(result.error);
    const { path } = await settledClip(page, root, result.value[0].id);
    const metadata = await probe(path);
    expect(metadata.streams.map(s => [s.width, s.height])).toEqual([[320, 180]]);
  } finally { await finish(app, root); }
});

test('invalid recording IPC and a disappeared source fail explicitly without granting capture or retaining images', async () => {
  const { app, page, root, bar } = await setup();
  try {
    const invalid = await page.evaluate(async () => {
      const options = { sourceId: 'screen:123:0', systemAudio: false, microphone: false };
      return [
        await window.easyshot.prepareRecording({ ...options, video: { fps: 30, width: 641 } }),
        await window.easyshot.selectRecordingRegion('window:456:0'),
        await window.easyshot.prepareRecording({ ...options, sourceId: 'screen:missing:0' }),
      ];
    });
    expect(invalid.every(r => !r.ok)).toBe(true);
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
    expect(await page.evaluate(() => window.easyshot.history())).toEqual({ ok: true, value: [] });
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1000); await stopRecording(app, page, controls);
  } finally { await finish(app, root); }
});

test('region composition preserves the final real encoded chunk when the duration policy clock reaches its limit', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingRegion(app, bar, REGION);
    await setRecordingOutput(bar, { fps: 15 });
    await closeRecordingOptions(bar);
    await page.evaluate(() => {
      const Original = MediaRecorder;
      window.MediaRecorder = class extends Original {
        constructor(stream: MediaStream, options?: MediaRecorderOptions) {
          super(stream, options);
          this.addEventListener('dataavailable', event => {
            document.documentElement.dataset.r1EncodedBytes = String(Number(document.documentElement.dataset.r1EncodedBytes ?? 0) + event.data.size);
          });
        }
      };
    });
    await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await page.evaluate(() => {
      const deadline = performance.now() + 30 * 60 * 1000;
      Object.defineProperty(performance, 'now', { value: () => deadline });
    });
    await expect.poll(async () => {
      const clips = await page.evaluate(() => window.easyshot.recordings());
      return clips.ok ? clips.value[0]?.durationMs ?? 0 : 0;
    }).toBeGreaterThanOrEqual(30 * 60 * 1000);
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    const encodedBytes = await page.evaluate(() => Number(document.documentElement.dataset.r1EncodedBytes));
    const { clip, path } = await settledClip(page, root, await previewClipId(page));
    expect(clip.bytes).toBe(encodedBytes);
    expect(clip.durationMs).toBeGreaterThanOrEqual(30 * 60 * 1000);
    const metadata = await probe(path);
    expect(metadata.streams.map(s => [s.width, s.height])).toEqual([[320, 180]]);
    expect(await page.evaluate(() => (window as FixtureWindow).r1.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
  } finally { await finish(app, root); }
});

test('camera and native input effects stay inside the crop and use cropped output coordinates', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await selectRecordingRegion(app, bar, REGION);
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('easyshot:input-start'); ipcMain.handle('easyshot:input-start', () => ({ ok: true }));
    });
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const ctx = c.getContext('2d')!; ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, 160, 90);
        return c.captureStream(30);
      };
    });
    await setDevice(bar, '摄像头', true);
    await openRecordingSettings(bar);
    await bar.getByLabel('录制中显示人像悬浮窗', { exact: true }).uncheck();
    await bar.getByLabel('显示鼠标点击', { exact: true }).check();
    await setRecordingOutput(bar, { width: 320 });
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.evaluate(() => {
      window.easyshot.onRecordingInput(() => { document.body.dataset.receivedInput = String(Number(document.body.dataset.receivedInput ?? 0) + 1); });
    });
    const click = async (x: number, y: number) => app.evaluate(({ BrowserWindow }, point) => {
      BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('tool='))!.webContents.send('easyshot:record-input', { type: 'click', ...point, bounds: { x: -1280, y: 100, width: 1280, height: 720 } });
    }, { x, y });
    await click(-1240, 140);
    await page.waitForTimeout(200);
    await click(-800, 340);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.body.dataset.receivedInput)).toBe('2');
    const { path, clip } = await finishRecording(app, page, controls, root);
    const pixels = await page.evaluate(async ({ bytes, duration }) => {
      const v = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/webm' }));
      try {
        v.src = url; v.muted = true; await v.play();
        await new Promise<void>(resolve => v.requestVideoFrameCallback(() => resolve()));
        v.pause();
        const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
        const ctx = c.getContext('2d')!;
        let yellow = 0, outsideRed = 0, wrongClick = 0;
        for (let time = 0.05; time < duration - 0.05; time += 0.05) {
          const seeked = new Promise<void>(resolve => v.addEventListener('seeked', () => resolve(), { once: true }));
          v.currentTime = time; await seeked;
          ctx.drawImage(v, 0, 0);
          const p = ctx.getImageData(0, 0, c.width, c.height).data;
          let frameYellow = 0;
          for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            if (p[i] > 180 && p[i + 1] < 60 && p[i + 2] < 60) outsideRed++;
            if (p[i] > 150 && p[i + 1] > 100 && p[i + 2] < 100) {
              if (Math.abs(x - 80) < 40 && Math.abs(y - 30) < 40) frameYellow++;
              else wrongClick++;
            }
          }
          yellow = Math.max(yellow, frameYellow);
        }
        return { yellow, outsideRed, wrongClick, camera: [...ctx.getImageData(270, 150, 1, 1).data] };
      } finally { v.pause(); URL.revokeObjectURL(url); }
    }, { bytes: [...await readFile(path)], duration: clip.durationMs / 1000 });
    expect(pixels.outsideRed).toBe(0); expect(pixels.yellow, JSON.stringify({ pixels, durationMs: clip.durationMs })).toBeGreaterThan(10);
    expect(pixels.wrongClick).toBe(0); expect(pixels.camera[1]).toBeGreaterThan(200);
  } finally { await finish(app, root); }
});
