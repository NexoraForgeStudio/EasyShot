import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { closeSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setup as editorSetup, finish, backToLibrary, openRecorder } from './annotation-fixture';
import {
  allowSystemAudio, closeRecordingOptions, finishRecording, noCountdown, openRecordBar, openRecordingSettings,
  pauseRecording, pickSource, recordButton, resumeRecording, returnedBar, selectRecordingRegion, setDevice,
  setRecordingOutput, startRecording, stopRecording,
} from './recorder-fixture';
import { ffprobe } from '../fixtures/media-engine';
import { allowProjectWrite, refuseProjectWrite, writeFault } from './project-write-fault';

// The fixture display is 1280 × 720 DIP and its synthetic capture stream 640 × 360, so this box is the same
// 640 × 360 region the old precision panel typed and crops to 320 × 180 device pixels.
const REGION = { x: 320, y: 180, width: 640, height: 360 };

async function setup() {
  const fixture = await editorSetup();
  const { app, page } = fixture;
  const png = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen }, png) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    systemPreferences.askForMediaAccess = async () => true;
    const display = screen.getAllDisplays()[0];
    screen.getAllDisplays = () => [{ ...display, id: 123, bounds: { x: 0, y: 0, width: 1280, height: 720 }, size: { width: 1280, height: 720 }, scaleFactor: 1 }];
    desktopCapturer.getSources = async () => [{ id: 'screen:123:0', name: 'Studio fixture', display_id: '123', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
  }, png);
  await page.evaluate(() => {
    const stream = (color: string) => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const ctx = c.getContext('2d')!; let frame = 0;
      const draw = () => {
        ctx.fillStyle = color === '#0000ff' ? '#ff0000' : color; ctx.fillRect(0, 0, 640, 360);
        if (color === '#0000ff') { ctx.fillStyle = color;ctx.fillRect(160, 90, 320, 180); }
        ctx.fillStyle = `rgb(0,0,${150 + frame++ % 80})`; ctx.fillRect(180, 100, 10, 10);
      };
      draw(); setInterval(draw, 1000 / 30); return c.captureStream(30);
    };
    navigator.mediaDevices.getDisplayMedia = async () => stream('#0000ff');
    navigator.mediaDevices.getUserMedia = async () => stream('#00ff00');
  });
  await noCountdown(page);
  // The redesign moved the preflight to the floating desktop bar, so a project spec prepares there and the app window
  // only becomes the studio when the take lands.
  const bar = await openRecordBar(app, page);
  await pickSource(bar, 'Studio fixture');
  return { ...fixture, bar };
}
/** A take the bar started ends on the transport bar, whose stop hands the clip to the app window's studio. */
const exec = promisify(execFile);
async function probe(path: string) {
  return JSON.parse((await exec(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_frames', '-of', 'json', path], { maxBuffer: 8 * 1024 * 1024 })).stdout) as {
    streams: { width: number; height: number; duration?: string }[]; frames: { best_effort_timestamp_time: string }[];
  };
}
async function pixels(page: Page, path: string) {
  return page.evaluate(async bytes => {
    const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/webm' }));
    try {
      video.src = url;video.muted = true;await video.play();
      await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
      video.pause();
      const seek = new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }));
      video.currentTime = 0.4;await seek;
      const canvas = document.createElement('canvas');canvas.width = video.videoWidth;canvas.height = video.videoHeight;
      const context = canvas.getContext('2d')!;context.drawImage(video, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 60 && data[i + 2] < 60) red++;
      return { red, size: [canvas.width, canvas.height], center: [...context.getImageData(canvas.width - 45, canvas.height - 30, 1, 1).data] };
    } finally { video.pause();URL.revokeObjectURL(url); }
  }, [...await readFile(path)]);
}

test('editable recording retains independent raw screen/camera tracks and editable trim after reopening the panel', async () => {
  const { app, page, root, bar } = await setup();
  const output = await mkdtemp(join(tmpdir(), 'easyshot-studio-export-'));
  try {
    await setDevice(bar, '摄像头', true);
    await openRecordingSettings(bar);
    await expect(bar.getByLabel('保留可编辑素材', { exact: true })).not.toBeChecked();
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await bar.getByLabel('录制中显示人像悬浮窗', { exact: true }).uncheck();
    await closeRecordingOptions(bar);
    await selectRecordingRegion(app, bar, REGION);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await pauseRecording(controls);
    await page.waitForTimeout(700);
    await resumeRecording(controls);
    await page.waitForTimeout(1100);
    const { clip } = await finishRecording(app, page, controls, root);
    expect(clip.editable).toBe(true);
    expect(clip.durationMs).toBeGreaterThan(2100);expect(clip.durationMs).toBeLessThan(3000);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByLabel('当前录制素材', { exact: true })).toContainText('独立摄像头');
    const folder = join(root, 'recordings/projects', clip.id);
    const endpoints = [];
    for (const role of ['master', 'screen', 'camera']) {
      const info = await probe(join(folder, `${role}.webm`)), times = info.frames.map(frame => Number(frame.best_effort_timestamp_time));
      expect([info.streams[0].width, info.streams[0].height]).toEqual(role === 'camera' ? [640, 360] : [320, 180]);
      endpoints.push(times.at(-1)!);
      expect(times.at(-1)!).toBeGreaterThan(clip.durationMs / 1000 - 0.3);
      expect(times.at(-1)!).toBeLessThan(clip.durationMs / 1000 + 0.15);
    }
    expect(Math.max(...endpoints) - Math.min(...endpoints)).toBeLessThan(0.15);
    const raw = await pixels(page, join(folder, 'screen.webm')), camera = await pixels(page, join(folder, 'camera.webm')), master = await pixels(page, join(folder, 'master.webm'));
    expect(raw.red).toBe(0);expect(master.red).toBe(0);
    expect(raw.center[2]).toBeGreaterThan(200);expect(raw.center[1]).toBeLessThan(30);
    expect(camera.center[1]).toBeGreaterThan(200);expect(master.center[1]).toBeGreaterThan(200);
    const before = await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, `${role}.webm`))));
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(project.ok && project.value?.assets.camera).toBeTruthy();
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.locator('details.export-original summary').click();
    await page.getByLabel('剪辑 MP4', { exact: true }).check();
    await page.getByLabel('剪辑起点（秒）', { exact: true }).fill('0.2');
    await page.getByLabel('剪辑终点（秒）', { exact: true }).fill('1.1');
    await page.getByRole('button', { name: '保存录屏编辑信息', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '录屏编辑信息已保存' })).toBeVisible();
    const mp4 = join(output, 'edited.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已导出 MP4' })).toBeVisible();
    const converted = await probe(mp4);
    expect([converted.streams[0].width, converted.streams[0].height]).toEqual([320, 180]);
    expect(Number(converted.streams[0].duration)).toBeGreaterThan(0.8);expect(Number(converted.streams[0].duration)).toBeLessThan(1.1);
    expect(await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, `${role}.webm`))))).toEqual(before);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, join(folder, 'screen.webm'));
    await page.getByRole('button', { name: '保存 WebM', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('避免覆盖原始素材');
    expect(await readFile(join(folder, 'screen.webm'))).toEqual(before[1]);
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.locator('details.export-original summary').click();
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0.2');
    await expect(page.getByLabel('剪辑终点（秒）', { exact: true })).toHaveValue('1.1');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('查看录屏素材', { exact: true }).selectOption('camera');
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(640);
    await page.getByLabel('查看录屏素材', { exact: true }).selectOption('screen');
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(320);
    expect((await readFile(join(root, 'recordings/projects', clip.id, 'project.json'), 'utf8'))).not.toMatch(/sourceId|window:|bounds/);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('project edit drafts survive save errors, reject stale revisions, protect dirty navigation and reopen after an application restart', async () => {
  const fixture = await setup();let app = fixture.app, page = fixture.page;const { root, bar } = fixture;
  try {
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1400);
    const { clip } = await finishRecording(app, page, controls, root);
    const path = join(root, 'recordings/projects', clip.id), before = await readFile(join(path, 'project.json'));
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.locator('details.export-original summary').click();
    await page.getByLabel('剪辑 MP4', { exact: true }).check();
    await page.getByLabel('剪辑起点（秒）', { exact: true }).fill('0.2');
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0.2');
    await refuseProjectWrite(path);
    await page.getByRole('button', { name: '保存录屏编辑信息', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(writeFault);await expect(page.getByRole('alert')).toBeFocused();
    expect(await readFile(join(path, 'project.json'))).toEqual(before);
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0.2');
    await allowProjectWrite(path);
    await page.getByRole('button', { name: '保存录屏编辑信息', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '录屏编辑信息已保存' })).toBeVisible();
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.locator('details.export-original summary').click();
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0.2');
    const reopened = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!reopened.ok || !reopened.value) throw new Error('Project did not reopen');
    expect(reopened.value.revision).toBe(1);
    const stale = await page.evaluate(({ id, edit }) => window.easyshot.saveRecordingEdit(id, edit, 0), { id: clip.id, edit: reopened.value.edit });
    expect(stale.ok).toBe(false);
  } finally { await finish(app, root); }
});

test('failed publication remains an interrupted project and a new recording can start without losing partial assets', async () => {
  const { app, page, root, bar } = await setup();
  let refused: Page;
  try {
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1200);
    const folder = join(root, 'recordings/projects'), names = await readdir(folder), staged = join(folder, names.find(name => name.endsWith('.part'))!);
    // Removing write access from the staging directory is how POSIX refuses the publication's rename. A read-only
    // directory changes nothing on Windows, so the same refusal comes from a handle held on a staged asset:
    // rename(staged, published) cannot move a directory whose file another process still has open.
    const held = openSync(join(staged, 'screen.webm'), 'r');
    try {
      await controls.getByRole('button', { name: '停止并预览', exact: true }).click();
      // A take the desktop refuses hands the bar back holding the reason; the app window never leaves the editor.
      refused = await returnedBar(app);
      await expect(refused.getByRole('alert')).toContainText(writeFault);
    } finally { closeSync(held); }
    await expect(recordButton(refused)).toBeEnabled();
    const list = await page.evaluate(() => window.easyshot.recordings());expect(list.ok && list.value).toEqual([]);
    expect(await page.evaluate(() => window.easyshot.interruptedRecordings())).toEqual({ ok: true, value: 1 });
    expect((await readFile(join(staged, 'screen.webm'))).length).toBeGreaterThan(100);
    // The refused take never opened the studio, so the app window still shows the editor and the library carries the
    // interrupted-chunk notice.
    await backToLibrary(page);
    await expect(page.getByRole('status').filter({ hasText: '检测到 1 个中断录制分块' })).toBeVisible();
    const second = await startRecording(app, refused);
    await page.waitForTimeout(1100);
    await stopRecording(app, page, second);
    // The second take opens the studio, which carries its own copy of the notice alongside the library's.
    await expect(page.getByRole('dialog', { name: '录屏' }).getByRole('status').filter({ hasText: '检测到 1 个中断录制分块' })).toBeVisible();
  } finally { await finish(app, root); }
});

test('independent screen and master retain the real two-input audio mix at the selected output dimensions', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await allowSystemAudio(app);
    // The bar reads its audio capabilities when it mounts, so the synthetic grant needs a fresh one.
    await bar.getByRole('button', { name: '关闭录制工具栏', exact: true }).click();
    const fresh = await openRecordBar(app, page);
    await pickSource(fresh, 'Studio fixture');
    await selectRecordingRegion(app, fresh, REGION);
    await page.evaluate(() => {
      const context = new AudioContext();
      const tone = async (frequency: number) => {
        const oscillator = context.createOscillator(), gain = context.createGain(), output = context.createMediaStreamDestination();
        oscillator.frequency.value = frequency;gain.gain.value = 0.2;oscillator.connect(gain).connect(output);oscillator.start();await context.resume();return output.stream;
      };
      const video = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async () => new MediaStream([...(await video()).getVideoTracks(), ...(await tone(440)).getAudioTracks()]);
      navigator.mediaDevices.getUserMedia = async () => tone(880);
    });
    await setDevice(fresh, '系统音频', true);await setDevice(fresh, '麦克风', true);
    await openRecordingSettings(fresh);
    await fresh.getByLabel('保留可编辑素材', { exact: true }).check();
    await setRecordingOutput(fresh, { width: 160, fps: 15 });
    await closeRecordingOptions(fresh);
    const controls = await startRecording(app, fresh);
    await page.waitForTimeout(2400);
    const { clip } = await finishRecording(app, page, controls, root);
    const folder = join(root, 'recordings/projects', clip.id);
    for (const role of ['master', 'screen']) {
      const path = join(folder, `${role}.webm`), bytes = await readFile(path), info = await probe(path), times = info.frames.map(frame => Number(frame.best_effort_timestamp_time));
      expect([info.streams[0].width, info.streams[0].height]).toEqual([160, 90]);
      const cadence = (times.length - 1) / (times.at(-1)! - times[0]);expect(cadence).toBeGreaterThan(13);expect(cadence).toBeLessThan(16);
      const levels = await page.evaluate(async bytes => {
        const context = new OfflineAudioContext(1, 48000, 48000), audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer);
        const samples = audio.getChannelData(0).subarray(Math.round(audio.sampleRate * 0.8), Math.round(audio.sampleRate * 1.8));
        return [440, 880].map(frequency => {
          let real = 0, imaginary = 0;
          for (let i = 0; i < samples.length; i++) { const phase = 2 * Math.PI * frequency * i / audio.sampleRate;real += samples[i] * Math.cos(phase);imaginary += samples[i] * Math.sin(phase); }
          return 2 * Math.hypot(real, imaginary) / samples.length;
        });
      }, [...bytes]);
      for (const level of levels) { expect(level).toBeGreaterThan(0.07);expect(level).toBeLessThan(0.13); }
      expect((await pixels(page, path)).red).toBe(0);
    }
    expect(await readdir(folder)).toEqual(['master.webm', 'project.json', 'screen.webm']);
  } finally { await finish(app, root); }
});

test('project deletion keeps failed cleanup visible and retry removes all assets without deleting adjacent legacy recordings', async () => {
  // The refused cleanup comes from a 0o500 project directory. Measured here, Windows answers a recursive delete to
  // every equivalent lever: a read-only directory, a directory whose file another process holds open, and a directory
  // whose own handle is open — node unlinks the held file as delete-pending and the tree goes away. There is no way
  // to make deleteAssets fail, so the pending-cleanup retry has no surface to show on this platform.
  test.skip(process.platform === 'win32', 'Windows 无法拒绝递归删除，清理失败分支不可达');
  const { app, page, root, bar } = await setup();
  try {
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1100);
    const { clip } = await finishRecording(app, page, controls, root);
    const id = clip.id, folder = join(root, 'recordings/projects', id), master = await readFile(join(folder, 'master.webm'));
    const legacy = await page.evaluate(async ({ bytes, duration }) => {
      const begin = await window.easyshot.beginRecording();if (!begin.ok) throw new Error(begin.error);
      const append = await window.easyshot.appendRecording(begin.value, Uint8Array.from(bytes));if (!append.ok) throw new Error(append.error);
      return window.easyshot.finishRecording(begin.value, duration);
    }, { bytes: [...master], duration: clip.durationMs });
    if (!legacy.ok) throw new Error(legacy.error);
    await chmod(folder, 0o500);
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page);
    const row = page.locator('.recording-history > div').filter({ has: page.getByRole('button', { name: `预览录制 ${id}`, exact: true }) });
    page.once('dialog', dialog => dialog.accept());
    await row.getByRole('button', { name: '删除录制', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('EACCES');
    await expect(page.getByLabel('待清理录屏项目', { exact: true })).toContainText('1 个已确认删除');
    await chmod(join(root, 'recordings/projects', `${id}.deleting`), 0o700);
    await page.getByRole('button', { name: '重试录屏项目清理', exact: true }).click();
    await expect(page.getByLabel('待清理录屏项目', { exact: true })).toHaveCount(0);
    expect(await readdir(join(root, 'recordings/projects'))).toEqual([]);
    expect(await readFile(join(root, 'recordings', `${legacy.value.id}.webm`))).toEqual(master);
    await page.getByRole('button', { name: `预览录制 ${legacy.value.id}`, exact: true }).click();
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('event capacity stops recording explicitly and preserves bounded complete metadata rather than silently truncating it', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await app.evaluate(({ ipcMain }) => {
      for (const route of ['easyshot:input-start', 'easyshot:input-stop']) { ipcMain.removeHandler(route);ipcMain.handle(route, () => ({ ok: true })); }
    });
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();await bar.getByLabel('缩放强调', { exact: true }).check();
    await closeRecordingOptions(bar);
    await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tool='))!.webContents;
      for (let i = 0; i < 30001; i++) contents.send('easyshot:record-input', { type: 'zoom' });
    });
    await expect(page.getByRole('alert')).toContainText('元数据达到上限');
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    const list = await page.evaluate(() => window.easyshot.recordings());if (!list.ok) throw new Error(list.error);
    const result = await page.evaluate(id => window.easyshot.recordingProject(id), list.value[0].id);
    if (!result.ok || !result.value) throw new Error('Missing bounded project');
    expect(result.value.events).toHaveLength(30000);
    expect((await readFile(join(root, 'recordings/projects', result.value.id, 'project.json'))).length).toBeLessThanOrEqual(2 * 1024 * 1024);
  } finally { await finish(app, root); }
});

test('application exit during recording preserves only interrupted assets and never publishes a false completed clip on restart', async () => {
  const fixture = await setup();let app = fixture.app, page = fixture.page;const { root, bar } = fixture;
  try {
    await setDevice(bar, '摄像头', true);
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await bar.getByLabel('录制中显示人像悬浮窗', { exact: true }).uncheck();
    await closeRecordingOptions(bar);
    await startRecording(app, bar);
    await page.waitForTimeout(1600);
    const folder = join(root, 'recordings/projects'), name = (await readdir(folder)).find(name => name.endsWith('.part'))!;
    const before = await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, name, `${role}.webm`))));
    for (const bytes of before) expect(bytes.length).toBeGreaterThan(100);
    const closed = app.waitForEvent('close');
    await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 100); });await closed;
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });page = await app.firstWindow();
    await backToLibrary(page);
    await expect(page.getByRole('status').filter({ hasText: '检测到 1 个中断录制分块' })).toBeVisible();
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
    expect(await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, name, `${role}.webm`))))).toEqual(before);
    expect((await readdir(join(folder, name))).sort()).toEqual(['camera.webm', 'master.webm', 'screen.webm']);
    const reopened = await openRecordBar(app, page);
    await openRecordingSettings(reopened);
    await expect(reopened.getByLabel('保留可编辑素材', { exact: true })).not.toBeChecked();
  } finally { await finish(app, root); }
});

test('default flattened recordings remain compatible and do not silently retain additional assets', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await openRecordingSettings(bar);
    await expect(bar.getByLabel('保留可编辑素材', { exact: true })).not.toBeChecked();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await stopRecording(app, page, controls);
    const result = await page.evaluate(() => window.easyshot.recordings()); if (!result.ok) throw new Error(result.error);
    expect(result.value[0].editable).not.toBe(true);
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    expect(await page.evaluate(id => window.easyshot.recordingProject(id), result.value[0].id)).toEqual({ ok: true, value: null });
  } finally { await finish(app, root); }
});

test('editable metadata records only normalized in-region input and active recording time, never ordinary text or paused shortcuts', async () => {
  const { app, page, root, bar } = await setup();
  try {
    await app.evaluate(({ ipcMain }) => {
      for (const route of ['easyshot:input-start', 'easyshot:input-stop']) { ipcMain.removeHandler(route);ipcMain.handle(route, () => ({ ok: true })); }
    });
    await selectRecordingRegion(app, bar, REGION);
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    for (const label of ['显示鼠标点击', '显示快捷键', '缩放强调']) await bar.getByLabel(label, { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(300);
    await app.evaluate(({ BrowserWindow }) => {
      const send = (event: object) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tool='))!.webContents.send('easyshot:record-input', event);
      const bounds = { x: 0, y: 0, width: 1280, height: 720 };
      send({ type: 'pointer', x: 640, y: 360, bounds });
      send({ type: 'pointer', x: 10, y: 10, bounds });
      send({ type: 'click', x: 10, y: 10, bounds });
      send({ type: 'click', x: 640, y: 360, bounds });
      send({ type: 'shortcut', label: 'Cmd+S' });send({ type: 'zoom' });
      send({ type: 'text', text: 'ordinary-private-input' });
    });
    await page.waitForTimeout(900);
    await pauseRecording(controls);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tool='))!.webContents.send('easyshot:record-input', { type: 'shortcut', label: 'Cmd+P' }));
    await page.waitForTimeout(700);
    await resumeRecording(controls);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tool='))!.webContents.send('easyshot:record-input', { type: 'pointer', x: 800, y: 450, bounds: { x: 0, y: 0, width: 1280, height: 720 } });
    });
    await page.waitForTimeout(1100);
    const { clip } = await finishRecording(app, page, controls, root);
    const result = await page.evaluate(() => window.easyshot.recordings());if (!result.ok) throw new Error(result.error);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!project.ok || !project.value) throw new Error('Missing metadata');
    const events = project.value.events, text = JSON.stringify(project.value);
    expect(events.filter(e => e.type === 'pointer').map(e => [e.x, e.y])).toEqual([[0.5, 0.5], [0.75, 0.75]]);
    expect(events.filter(e => e.type === 'click')).toHaveLength(1);
    const boundaries = events.filter(e => e.type === 'pointer-leave');
    expect(boundaries).toHaveLength(2);
    const clickIndex = events.findIndex(e => e.type === 'click');
    expect(events.indexOf(boundaries[0])).toBeLessThan(clickIndex);
    expect(events.indexOf(boundaries[1])).toBeGreaterThan(clickIndex);
    expect(boundaries[1].at).toBeGreaterThanOrEqual(events[clickIndex].at + 850);
    expect(boundaries[1].at).toBeLessThanOrEqual(events.at(-1)!.at);
    expect(text).not.toMatch(/ordinary-private-input|Cmd\+P|bounds|sourceId/);
    expect(events.find(e => e.type === 'shortcut')).toMatchObject({ label: 'Cmd+S' });
    const last = events.at(-1)!;expect(last.at).toBeGreaterThan(1000);expect(last.at).toBeLessThan(1500);
  } finally { await finish(app, root); }
});
