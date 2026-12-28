import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeRecordingOptions, noCountdown, openRecordBar, openRecordingControls, openRecordingSettings, pauseRecording, pickSource,
  recordButton, returnedBar, resumeRecording, selectRecordingWindow, setDevice, settledClip, startRecording,
} from './recorder-fixture';

// The redesign deleted the in-app preflight page, and with it three surfaces this spec used to drive:
// the Preview and prepare pane, its Pre-recording preview video and the recording-state chip. Every property below is re-anchored
// on a surface that still exists — the desktop record bar, its Recording options popover preview (DesktopWindow.tsx:454-462),
// the countdown window, the transport bar and the app-window recorder — and none of the assertions got softer:
// a refusal now names the bar that reported it, and a release now counts the tracks the owning window opened.
const screenName = 'Preview fixture';
const windowName = 'Preview window';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-record-preview-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  // The names travel as arguments: an app.evaluate body is serialized into the main process, where a module-scope
  // const does not exist and every stub that mentioned one would fail only when Electron later called it back.
  await app.evaluate(({ app, desktopCapturer, nativeImage, systemPreferences, screen }, names) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    systemPreferences.askForMediaAccess = async () => true;
    const real = screen.getAllDisplays()[0];
    // Only the id is synthetic. Windows resolves the native monitor by physical bounds (main.ts:61), so a fixture
    // display with invented geometry could never be captured, and this spec drives the native capture on purpose.
    screen.getAllDisplays = () => [{ ...real, id: 123 }];
    // Blue pixels prove the preview came from this source; the window entry is the one the Window tile may offer.
    // 0,0,255 in CSS terms is BGRA index 2,3,0,1 here, so the red channel carries the blue.
    const blue = Buffer.alloc(640 * 360 * 4);
    for (let i = 0; i < blue.length; i += 4) { blue[i] = 255; blue[i + 3] = 255; }
    const thumbnail = nativeImage.createFromBitmap(blue, { width: 640, height: 360 });
    desktopCapturer.getSources = async () => [
      { id: 'screen:123:0', display_id: '123', name: names.screenName, appIcon: null, thumbnail },
      { id: 'window:456:0', display_id: '', name: names.windowName, appIcon: null, thumbnail },
    ];
    const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
    const { RecordingScreen } = load(`${app.getAppPath()}/dist-electron/electron/recording-screen.js`);
    const bitmap = Buffer.alloc(640 * 360 * 4);
    for (let i = 0; i < bitmap.length; i += 4) { bitmap[i + 2] = 255; bitmap[i + 3] = 255; }
    const jpeg = nativeImage.createFromBitmap(bitmap, { width: 640, height: 360 }).toJPEG(95);
    RecordingScreen.prototype.start = async function (_display: string, _fps: number, frame: (bytes: Uint8Array) => void) {
      process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '1';
      frame(jpeg); this.fixtureTimer = setInterval(() => frame(jpeg), 33);
    };
    RecordingScreen.prototype.next = () => {};
    RecordingScreen.prototype.stop = async function () { clearInterval(this.fixtureTimer); process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '0'; };
    // Started is a flag the specs read as 1 or 0, so it has to begin at 0: an unset env var would let a surface that
    // never opened the native capture (the bar preview, a refused start) pass the very check that proves it did not.
    process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '0';
    const { ScrollInput } = load(`${app.getAppPath()}/dist-electron/electron/scroll-input.js`);
    ScrollInput.prototype.windows = async () => [{ id: '456', name: names.windowName, bounds: { x: 100, y: 100, width: 640, height: 360 } }];
    ScrollInput.prototype.bounds = async () => ({ x: 100, y: 100, width: 640, height: 360 });
    ScrollInput.prototype.focus = async (id: string) => { process.env.EASYSHOT_FOCUSED_RECORDING_WINDOW = id; };
  }, { screenName, windowName });
  // Each renderer stubs its own media: the app window feeds the recorder, and the bar window feeds its preview.
  // The tracks a window opened are what its own page must report as ended, so the counters cannot be shared.
  const stubMedia = async (target: Page) => {
    await target.evaluate(() => {
      const stream = (camera: boolean) => {
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
        const context = canvas.getContext('2d')!;
        let n = 0;
        const draw = () => { context.fillStyle = camera ? '#00ff00' : '#0000ff'; context.fillRect(0, 0, 640, 360); context.fillStyle = `rgb(0,0,${100 + n++ % 150})`; context.fillRect(10, 10, 20, 20); };
        draw(); const timer = setInterval(draw, 33);
        const result = canvas.captureStream(30);
        result.getTracks()[0].addEventListener('ended', () => clearInterval(timer));
        const tracks = (window as Window & { previewTracks?: MediaStreamTrack[] });
        (tracks.previewTracks ??= []).push(...result.getTracks());
        return result;
      };
      navigator.mediaDevices.getDisplayMedia = async () => stream(false);
      navigator.mediaDevices.getUserMedia = async () => {
        document.body.dataset.cameraReads = String(Number(document.body.dataset.cameraReads ?? 0) + 1);
        return stream(true);
      };
    });
  };
  await stubMedia(page);
  await noCountdown(page);
  const bar = await openRecordBar(app, page);
  await stubMedia(bar);
  await pickSource(bar, screenName);
  await setDevice(bar, '摄像头', true);
  return { app, page, bar, root, stubMedia };
}

async function teardown(app: ElectronApplication, root: string) {
  await app.evaluate(({ BrowserWindow }) => {
    process.env.EASYSHOT_RECORD_FILE_RELEASE = '1';
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  });
  await app.close();
  // Windows can still hold Chromium's journal file a beat after the last renderer dies, and an EBUSY unlink here
  // would hide the real result of the test above.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Windows lists a destroyed tool window, so a spec that counts desktop surfaces asks the main process. */
const liveWindows = (app: ElectronApplication, kind = '') => app.evaluate(({ BrowserWindow }, needle) =>
  BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && window.webContents && window.webContents.getURL().includes(needle)).length, `tool=${kind}`);
const toolWindow = (app: ElectronApplication, kind: string) => app.windows().find(candidate => !candidate.isClosed() && candidate.url().includes(`tool=${kind}`))!;
/** The countdown is its own desktop window, and a page only reaches app.windows() once Electron has created it. */
async function openedToolWindow(app: ElectronApplication, kind: string) {
  await expect.poll(() => Boolean(toolWindow(app, kind))).toBe(true);
  return toolWindow(app, kind);
}
const tracksEnded = (target: Page) => target.evaluate(() => (window as Window & { previewTracks?: MediaStreamTrack[] }).previewTracks?.every(track => track.readyState === 'ended'));
const cleanScreen = (app: ElectronApplication) => app.evaluate(() => process.env.EASYSHOT_CLEAN_SCREEN_STARTED);
const clipList = (page: Page) => page.evaluate(() => window.easyshot.recordings());

/** The bar reads its own Start delay segment from the same preferences the countdown window consumes, so a spec
 * that wants the wait — or wants none — states it at the source of truth instead of clicking a segment. */
async function withCountdown(page: Page, seconds: number) {
  await expect.poll(() => page.evaluate(async seconds => {
    const current = await window.easyshot.recordingPreferences();
    if (!current.ok) throw new Error(current.error);
    if (current.value.countdownSeconds !== seconds) await window.easyshot.setRecordingPreferences({ ...current.value, countdownSeconds: seconds });
    return true;
  }, seconds)).toBe(true);
}

/** The recorded take is the screen fixture's red frames with a green person disc composited into the corner, so
 * the disc is the only green in the file; counting it proves the live camera reached the encoder. */
const greenPixelsOf = (page: Page, bytes: Uint8Array) => page.evaluate(async bytes => {
  const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/webm' }));
  try {
    video.src = url; video.muted = true;
    await video.play(); await new Promise(resolve => video.requestVideoFrameCallback(resolve)); video.pause();
    const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let green = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 60 && pixels[i + 1] > 200 && pixels[i + 2] < 60) green++;
    return green;
  } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}, [...bytes]);

test('a display configuration change during a native recording stops it, keeps the footage and releases the camera', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await startRecording(app, bar);
    await expect.poll(() => cleanScreen(app)).toBe('1');
    await page.waitForTimeout(1100);
    await app.evaluate(({ screen }) => {
      const [display] = screen.getAllDisplays();
      screen.getAllDisplays = () => [{ ...display, scaleFactor: 2 }];
      screen.emit('display-metrics-changed', {}, screen.getAllDisplays()[0], ['scaleFactor']);
    });
    // The deleted preflight page used to own this notice; the recorder does now, and main.ts:2244 pushes the fault
    // to it over easyshot:record-input. The old loop also ran a preview-only phase, which no longer has a subject:
    // the bar preview is a still thumbnail and never opens the native capture, so only a take can be interrupted.
    await expect(page.getByRole('alert')).toContainText('显示器配置已变化');
    await expect.poll(() => cleanScreen(app)).toBe('0');
    await expect.poll(() => tracksEnded(page)).toBe(true);
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
    await expect.poll(() => liveWindows(app, 'record-camera')).toBe(0);
    const clips = await clipList(page);
    // Recorded footage will be kept is the promise the fault text itself makes.
    expect(clips.ok && clips.value.length).toBe(1);
  } finally { await teardown(app, root); }
});

test('canceling the recording countdown releases its already-open screen and camera', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await openRecordingSettings(bar);
    // Show camera overlay while recording is on by default, and it is what makes the recorder open the native capture before the
    // countdown rather than after it; the cancel below therefore still has something to release.
    await expect(bar.getByRole('checkbox', { name: '录制中显示人像悬浮窗', exact: true })).toBeChecked();
    await closeRecordingOptions(bar);
    await withCountdown(page, 3);
    await recordButton(bar).click();
    const countdown = await openedToolWindow(app, 'countdown');
    await expect(countdown.getByRole('heading', { name: '即将开始录制', exact: true }).first()).toBeVisible();
    expect(await cleanScreen(app)).toBe('1');
    await countdown.getByRole('button', { name: '取消录制（Esc）', exact: true }).click();
    // The bar owns the retry now: the recorder hands the idle panel straight back to it (RecorderPanel.tsx:95).
    const returned = await returnedBar(app);
    await expect(recordButton(returned)).toBeVisible();
    expect(await cleanScreen(app)).toBe('0');
    expect(await tracksEnded(page)).toBe(true);
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    await expect.poll(() => liveWindows(app, 'countdown')).toBe(0);
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});

test('canceling while the recording file is being prepared never starts or publishes a recorder', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
      const { RecordingStore } = load(`${app.getAppPath()}/dist-electron/electron/recordings.js`);
      const begin = RecordingStore.prototype.begin;
      RecordingStore.prototype.begin = async function () {
        process.env.EASYSHOT_RECORD_FILE_PENDING = '1';
        while (!process.env.EASYSHOT_RECORD_FILE_RELEASE) await new Promise(resolve => setTimeout(resolve, 20));
        return begin.call(this);
      };
    });
    const controls = await openRecordingControls(app, bar);
    await expect.poll(() => app.evaluate(() => process.env.EASYSHOT_RECORD_FILE_PENDING), { timeout: 20000 }).toBe('1');
    // A begin the spec is holding open is the state Preparing names, so the chip itself is the proof of the gate.
    await expect(controls.getByRole('status')).toContainText('准备中');
    await controls.getByRole('button', { name: '取消启动', exact: true }).click();
    await app.evaluate(() => { process.env.EASYSHOT_RECORD_FILE_RELEASE = '1'; });
    await returnedBar(app);
    expect(await cleanScreen(app)).toBe('0');
    expect(await tracksEnded(page)).toBe(true);
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});

test('canceling a prepared recording whose input cleanup reports an error still stops the native capture', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
      const { RecordingStore } = load(`${app.getAppPath()}/dist-electron/electron/recordings.js`);
      const begin = RecordingStore.prototype.begin;
      RecordingStore.prototype.begin = async function () {
        process.env.EASYSHOT_RECORD_FILE_PENDING = '1';
        while (!process.env.EASYSHOT_RECORD_FILE_RELEASE) await new Promise(resolve => setTimeout(resolve, 20));
        return begin.call(this);
      };
    });
    const controls = await openRecordingControls(app, bar);
    await expect.poll(() => app.evaluate(() => process.env.EASYSHOT_RECORD_FILE_PENDING), { timeout: 20000 }).toBe('1');
    await expect(controls.getByRole('status')).toContainText('准备中');
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('easyshot:input-stop');
      ipcMain.handle('easyshot:input-stop', () => ({ ok: false, error: 'Synthetic input cleanup failure' }));
    });
    await controls.getByRole('button', { name: '取消启动', exact: true }).click();
    await app.evaluate(() => { process.env.EASYSHOT_RECORD_FILE_RELEASE = '1'; });
    // The old spec reached this through the preflight's Close preview button. That button is gone, but the code path it
    // guarded is not: RecorderPanel.tsx:332-343 still closes the prepared preview, and the native capture must stop
    // even though releasing the input reported a failure first. The cancel-start lands in that same function.
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('Synthetic input cleanup failure');
    expect(await cleanScreen(app)).toBe('0');
    expect(await tracksEnded(page)).toBe(true);
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
  } finally { await teardown(app, root); }
});

test('the bar previews screen and camera only while its options are open, writes no clip and releases the camera on close', async ({}, info) => {
  const { app, page, bar, root } = await setup();
  try {
    expect(await bar.evaluate(() => document.body.dataset.cameraReads)).toBeUndefined();
    expect(await bar.getByRole('button', { name: '录制整个屏幕', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await openRecordingSettings(bar);
    const screen = bar.locator('img.record-bar-screen-preview');
    await expect.poll(() => screen.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(640);
    const camera = bar.getByLabel('摄像头预览', { exact: true });
    await expect.poll(() => camera.evaluate(element => (element as HTMLVideoElement).videoWidth)).toBe(640);
    const pixels = await screen.evaluate(element => {
      const image = element as HTMLImageElement, canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return [...context.getImageData(32, 32, 1, 1).data];
    });
    expect(pixels[2]).toBeGreaterThan(200);
    expect(pixels[0]).toBeLessThan(60);
    const cameraPixels = await camera.evaluate(element => {
      const video = element as HTMLVideoElement, canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
      return [...context.getImageData(320, 180, 1, 1).data];
    });
    expect(cameraPixels[1]).toBeGreaterThan(200);
    await bar.screenshot({ path: info.outputPath('recording-bar-preview.png') });
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    expect(await cleanScreen(app)).toBe('0');
    expect(await bar.evaluate(() => document.body.dataset.cameraReads)).toBe('1');
    await closeRecordingOptions(bar);
    await expect(bar.getByLabel('摄像头预览', { exact: true })).toHaveCount(0);
    expect(await bar.evaluate(() => document.body.dataset.cameraReads)).toBe('1');
    await expect.poll(() => tracksEnded(bar)).toBe(true);
  } finally { await teardown(app, root); }
});

test('full-screen camera recording shows the live human monitor and independent pause and stop, then saves one clip', async ({}, info) => {
  const { app, page, bar, root } = await setup();
  try {
    await openRecordingSettings(bar);
    await bar.getByRole('group', { name: '摄像头位置', exact: true }).getByRole('button', { name: '左下角', exact: true }).click();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await expect.poll(() => liveWindows(app, 'record-camera')).toBe(1);
    const monitor = toolWindow(app, 'record-camera');
    await expect(monitor.getByAltText('实时人像监看')).toHaveAttribute('src', /^data:image\/jpeg/);
    await expect(monitor.getByAltText('实时人像监看')).toHaveCSS('border-radius', '50%');
    await expect(controls.getByRole('button', { name: '停止并预览', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.body.dataset.cameraReads)).toBe('1');
    expect(await app.evaluate(({ BrowserWindow }) => {
      const camera = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=record-camera'))!.getBounds();
      const controls = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=record-controls'))!.getBounds();
      return { square: camera.width === camera.height, separate: controls.x + controls.width <= camera.x || controls.y + controls.height <= camera.y
        || controls.x >= camera.x + camera.width || controls.y >= camera.y + camera.height };
    })).toEqual({ square: true, separate: true });
    await monitor.screenshot({ path: info.outputPath('recording-camera-monitor.png') });
    await pauseRecording(controls);
    await resumeRecording(controls);
    await page.waitForTimeout(1100);
    await controls.getByRole('button', { name: '停止并预览', exact: true }).click();
    const encoded = page.getByLabel('录制预览', { exact: true });
    await expect(encoded).toBeVisible();
    await expect.poll(() => encoded.evaluate(element => (element as HTMLVideoElement).videoWidth)).toBe(640);
    const clips = await clipList(page);
    if (!clips.ok) throw new Error(clips.error);
    expect(clips.value.length).toBe(1);
    // The studio adopts the finished take into an editable project as it opens, which moves the bytes to
    // projects/<id>/master.webm; settledClip waits for that handover instead of racing it.
    const { path } = await settledClip(page, root, clips.value[0].id);
    const greenPixels = await greenPixelsOf(page, await readFile(path));
    expect(greenPixels).toBeGreaterThan(10000);
    expect(greenPixels).toBeLessThan(13000);
    await expect.poll(() => liveWindows(app)).toBe(0);
    expect(await cleanScreen(app)).toBe('0');
  } finally { await teardown(app, root); }
});

test('the selected native window is brought forward before the recording countdown', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await setDevice(bar, '摄像头', false);
    await selectRecordingWindow(app, bar, '456');
    await withCountdown(page, 3);
    await recordButton(bar).click();
    await expect.poll(() => liveWindows(app, 'countdown')).toBe(1);
    const countdown = toolWindow(app, 'countdown');
    await expect(countdown.getByRole('heading', { name: '即将开始录制', exact: true })).toBeVisible();
    // main.ts raises the target window one step ahead of the countdown, so the number visible here is the one the
    // take will capture — a race the old page hid behind its own Refresh sources list.
    expect(await app.evaluate(() => process.env.EASYSHOT_FOCUSED_RECORDING_WINDOW)).toBe('456');
    await countdown.getByRole('button', { name: '取消录制（Esc）', exact: true }).click();
    await returnedBar(app);
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    await expect.poll(() => liveWindows(app, 'countdown')).toBe(0);
  } finally { await teardown(app, root); }
});

test('a refused native screen capture releases the camera, records nothing and reports the reason on the bar', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
      const { RecordingScreen } = load(`${app.getAppPath()}/dist-electron/electron/recording-screen.js`);
      RecordingScreen.prototype.start = async () => { throw new Error('需要屏幕录制权限，请在系统设置中授权 EasyShot 后重启应用'); };
    });
    await recordButton(bar).click();
    // A start the recorder refused never reaches the transport bar, so the reason comes back on the bar that
    // reopened itself with it (RecorderPanel.tsx:95 → main.ts:916).
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('需要屏幕录制权限');
    // PermissionHelp only offers the screen-recording pane on macOS (PermissionHelp.tsx:28); on Windows the same
    // refusal is still reported in full, and recovery goes through the system privacy settings.
    if (process.platform === 'darwin') await expect(refused.getByRole('button', { name: '打开系统设置', exact: true })).toBeVisible();
    expect(await tracksEnded(page)).toBe(true);
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    expect(await cleanScreen(app)).toBe('0');
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});

test('an automatic window activation error records nothing instead of the wrong page', async () => {
  const { app, page, bar, root } = await setup();
  try {
    await setDevice(bar, '摄像头', false);
    await app.evaluate(({ shell }) => {
      shell.openExternal = async url => { process.env.EASYSHOT_ACCESSIBILITY_SETTINGS = url; return true; };
    });
    await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
      const { ScrollInput } = load(`${app.getAppPath()}/dist-electron/electron/scroll-input.js`);
      ScrollInput.prototype.focus = async () => { throw new Error('自动显示所选窗口需要辅助功能授权。请到系统设置 → 隐私与安全性 → 辅助功能允许 EasyShot/输入辅助程序'); };
    });
    await selectRecordingWindow(app, bar, '456');
    await recordButton(bar).click();
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('辅助功能');
    if (process.platform === 'darwin') {
      await refused.getByRole('button', { name: '打开系统设置', exact: true }).click();
      await expect.poll(() => app.evaluate(() => process.env.EASYSHOT_ACCESSIBILITY_SETTINGS)).toContain('Privacy_Accessibility');
    }
    expect(await clipList(page)).toEqual({ ok: true, value: [] });
    // The camera is off in this take, so there are no renderer tracks to release; what the refusal has to guarantee
    // is that main.ts:1544 threw before the native capture opened, which is exactly what 0 here means.
    expect(await cleanScreen(app)).toBe('0');
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});
