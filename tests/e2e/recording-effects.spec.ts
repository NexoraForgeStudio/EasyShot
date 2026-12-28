import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeRecordingOptions, finishRecording, noCountdown, openRecordBar, openRecordingSettings, pickSource, recordButton,
  returnedBar, setDevice, startRecording,
} from './recorder-fixture';

// The redesign deleted the in-app preflight page, and all three cases here ran through it: the Choose from the list
// disclosure named the source, its Start recording button started the take, and Live recording preview plus the recording-state chip
// reported it while it ran. The bar and its Recording options popover now choose the source and the effects, the transport bar
// reports and stops the take, and the encoded file does the job the live preview used to — it is the only frame a
// pixel assertion can trust. Where a surface no longer renders a string at all, the case says so instead of pretending
// a different widget still shows it.
const sourceName = 'Effects fixture';

async function boot() {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-effects-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  // The name travels as an argument: an app.evaluate body is serialized into the main process, where a module-scope
  // const does not exist and a stub that mentioned one would fail only when Electron later called it back.
  await app.evaluate(({ desktopCapturer, nativeImage, screen, systemPreferences }, name) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    systemPreferences.askForMediaAccess = async () => true;
    const real = screen.getAllDisplays()[0];
    // Only the id is synthetic. Windows resolves the native monitor by physical bounds (main.ts:61) and every case
    // here runs the real desktop handshake, which can never match a display the fixture invented.
    screen.getAllDisplays = () => [{ ...real, id: 123 }];
    // An empty thumbnail is refused for screen sources, so the source carries real pixels.
    const bitmap = Buffer.alloc(640 * 360 * 4);
    for (let i = 0; i < bitmap.length; i += 4) { bitmap[i] = 255; bitmap[i + 3] = 255; }
    desktopCapturer.getSources = async () => [
      { id: 'screen:123:0', display_id: '123', name, appIcon: null, thumbnail: nativeImage.createFromBitmap(bitmap, { width: 640, height: 360 }) },
    ];
  }, sourceName);
  // Each renderer stubs its own media, because the tracks a window opened are the ones that window must report as
  // ended: the app window feeds the recorder, the bar window feeds its own popover preview.
  const stubMedia = (target: Page, denyCamera = false) => target.evaluate(({ denyCamera }) => {
    const fixture = (color: string) => {
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
      const context = canvas.getContext('2d')!;
      let n = 0;
      const draw = () => {
        context.fillStyle = color; context.fillRect(0, 0, 640, 360);
        // The desktop keeps a red block because Zoom emphasis needs something to magnify; it sits outside every pixel
        // window the case measures, and the moving mark only gives the encoder a changing frame to spend bytes on.
        if (color === '#0000ff') { context.fillStyle = '#ff0000'; context.fillRect(200, 100, 40, 40); }
        context.fillStyle = `rgb(0,0,${100 + n++ % 150})`; context.fillRect(10, 10, 20, 20);
      };
      draw(); const timer = setInterval(draw, 33);
      const stream = canvas.captureStream(30);
      stream.getTracks()[0].addEventListener('ended', () => clearInterval(timer));
      const tracks = (window as Window & { previewTracks?: MediaStreamTrack[] });
      (tracks.previewTracks ??= []).push(...stream.getTracks());
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = async () => fixture('#0000ff');
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset.cameraReads = String(Number(document.body.dataset.cameraReads ?? 0) + 1);
      if (denyCamera) throw new Error('Camera permission denied fixture');
      return fixture('#00ff00');
    };
  }, { denyCamera });
  await stubMedia(page);
  await noCountdown(page);
  const bar = await openRecordBar(app, page);
  await stubMedia(bar);
  await pickSource(bar, sourceName);
  return { app, page, bar, root, stubMedia };
}

async function teardown(app: ElectronApplication, root: string) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  });
  await app.close();
  // Windows can still hold Chromium's journal file a beat after the last renderer dies, and an EBUSY unlink here
  // would hide the real result of the test above.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const tracksEnded = (target: Page) => target.evaluate(() => (window as Window & { previewTracks?: MediaStreamTrack[] }).previewTracks?.every(track => track.readyState === 'ended'));
const cameraReads = (target: Page) => target.evaluate(() => document.body.dataset.cameraReads);
const cleanScreen = (app: ElectronApplication) => app.evaluate(() => process.env.EASYSHOT_CLEAN_SCREEN_STARTED);
// Windows lists a destroyed tool window, so a spec that counts desktop surfaces asks the main process that owns them.
const liveWindows = (app: ElectronApplication, kind = '') => app.evaluate(({ BrowserWindow }, needle) =>
  BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && window.webContents && window.webContents.getURL().includes(needle)).length, `tool=${kind}`);
/** The base row is the surface a refused start writes to, and the permission offer nests its own role=alert inside
 * it, so a spec scopes to the row rather than asking the role for one node out of two. */
const startError = (bar: Page) => bar.locator('.record-bar-start-error');

test('input-monitor permission failure offers settings navigation and retry without silently recording', async () => {
  test.skip(process.platform !== 'darwin', 'macOS privacy settings only');
  const { app, page, bar, root } = await boot();
  try {
    const before = await page.evaluate(async () => ({ history: await window.easyshot.history(), recordings: await window.easyshot.recordings() }));
    expect(before.history.ok && before.recordings.ok).toBe(true);
    await app.evaluate(({ app, ipcMain, nativeImage, shell }) => {
      const load = process.getBuiltinModule('module').createRequire(`${app.getAppPath()}/package.json`);
      const { RecordingScreen } = load(`${app.getAppPath()}/dist-electron/electron/recording-screen.js`);
      // Independent cursor makes the recorder open the native screen capture before it asks for input monitoring, so the
      // release this case proves belongs to the capture itself, not to a preview element the preflight used to show.
      process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '0';
      const bitmap = Buffer.alloc(640 * 360 * 4);
      for (let i = 0; i < bitmap.length; i += 4) { bitmap[i + 2] = 255; bitmap[i + 3] = 255; }
      const jpeg = nativeImage.createFromBitmap(bitmap, { width: 640, height: 360 }).toJPEG(95);
      RecordingScreen.prototype.start = async (_display: string, _fps: number, frame: (bytes: Uint8Array) => void) => {
        process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '1'; frame(jpeg);
      };
      RecordingScreen.prototype.stop = async () => { process.env.EASYSHOT_CLEAN_SCREEN_STARTED = '0'; };
      ipcMain.removeHandler('easyshot:input-start');
      ipcMain.handle('easyshot:input-start', () => ({ ok: false, error: '需要在系统设置 → 隐私与安全性 → 输入监控中授权 EasyShot/输入辅助程序，然后重启应用；不采集普通输入文字。' }));
      process.env.EASYSHOT_INPUT_SETTINGS_FAIL = '1';
      shell.openExternal = async url => {
        if (url !== 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent') throw new Error(`unexpected settings URL: ${url}`);
        if (process.env.EASYSHOT_INPUT_SETTINGS_FAIL) throw new Error('settings launch failed');
        process.env.EASYSHOT_INPUT_SETTINGS_OPENED = url;
      };
    });
    await openRecordingSettings(bar);
    await bar.getByLabel('显示鼠标点击', { exact: true }).check();
    const independentCursor = bar.getByLabel('独立光标采集（支持后期平滑）', { exact: true });
    // A refused input only stops the take when the input is required rather than optional, and Independent cursor is what
    // requires it (RecorderPanel.tsx:363). The row is offered only when the capability channel says the platform has it.
    await expect(independentCursor).toBeEnabled();
    await independentCursor.check();
    await closeRecordingOptions(bar);
    await recordButton(bar).click();
    const refused = await returnedBar(app);
    const alert = startError(refused);
    // PermissionSummary replaces the raw message with the permission it recognised (PermissionHelp.tsx:20), so the
    // helper name and the no-keystrokes promise in the IPC text are on no recorder surface any more. The offer this
    // case is about survives, in its compact form: the bar never renders a per-permission Open…Settings label.
    await expect(alert).toContainText('需要输入监控权限');
    const settings = alert.getByRole('button', { name: '打开系统设置', exact: true });
    await expect(settings).toBeVisible();
    await expect(alert.getByRole('button', { name: /设置$/ })).toHaveCount(1);
    await settings.click();
    await expect(alert).toContainText('settings launch failed');
    await expect(alert).toContainText('隐私与安全性 → 输入监控');
    await expect(settings).toBeEnabled();
    await app.evaluate(() => { delete process.env.EASYSHOT_INPUT_SETTINGS_FAIL; });
    await settings.click();
    await expect(alert).toContainText('请手动允许');
    await expect(alert).toContainText('重启应用');
    await expect(alert).not.toContainText('settings launch failed');
    expect(await app.evaluate(() => process.env.EASYSHOT_INPUT_SETTINGS_OPENED)).toContain('Privacy_ListenEvent');
    // Nothing was recorded, and everything the start had already opened is back in the system's hands.
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
    expect(await page.evaluate(async () => ({ history: await window.easyshot.history(), recordings: await window.easyshot.recordings() }))).toEqual(before);
    await expect.poll(() => cleanScreen(app)).toBe('0');
    expect(await tracksEnded(page)).toBe(true);
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});

test('camera and scoped input effects are encoded in actual WebM pixels and release camera on stop', async () => {
  const { app, page, bar, root } = await boot();
  try {
    await setDevice(bar, '摄像头', true);
    await app.evaluate(({ ipcMain }) => {
      // The events would come from the native input helper in a real session; the case owns them instead, so the
      // effect pipeline is measured with the same pointer, click, shortcut and zoom messages.
      for (const channel of ['easyshot:input-start', 'easyshot:input-stop']) {
        ipcMain.removeHandler(channel); ipcMain.handle(channel, () => ({ ok: true }));
      }
    });
    await openRecordingSettings(bar);
    // Show camera overlay while recording off is what keeps the take on the fixture's getDisplayMedia stream instead of the native
    // capture (RecorderPanel.tsx:281), and it is also the switch the deleted preflight hid inside its own pane.
    await bar.getByLabel('录制中显示人像悬浮窗', { exact: true }).uncheck();
    await bar.getByLabel('显示鼠标点击', { exact: true }).check();
    await bar.getByLabel('显示快捷键', { exact: true }).check();
    await bar.getByLabel('缩放强调', { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await app.evaluate(({ BrowserWindow }) => {
      const studio = BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed() && !candidate.webContents.getURL().includes('tool='));
      if (!studio) throw new Error('找不到工作室窗口，无法注入输入事件');
      const contents = studio.webContents;
      contents.send('easyshot:record-input', { type: 'pointer', x: 160, y: 90, bounds: { x: 0, y: 0, width: 640, height: 360 } });
      contents.send('easyshot:record-input', { type: 'click', x: 160, y: 90, bounds: { x: 0, y: 0, width: 640, height: 360 } });
      contents.send('easyshot:record-input', { type: 'shortcut', label: 'Cmd+S' });
      contents.send('easyshot:record-input', { type: 'zoom' });
    });
    await page.waitForTimeout(1100);
    const clip = await finishRecording(app, page, controls, root);
    const bytes = await readFile(clip.path);
    expect(bytes.length).toBeGreaterThan(1000);
    const decoded = await page.evaluate(async bytes => {
      const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/webm' }));
      video.src = url; video.muted = true; await video.play();
      await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve())); video.pause();
      video.currentTime = 0.35;
      await new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }));
      const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
      const ctx = c.getContext('2d')!; ctx.drawImage(video, 0, 0);
      const pixels = ctx.getImageData(0, 0, 640, 360).data;
      let yellow = 0, whiteLabel = 0;
      for (let y = 100; y < 250; y++) for (let x = 250; x < 400; x++) { const i = (y * 640 + x) * 4; if (pixels[i] > 90 && pixels[i + 1] > 70 && pixels[i + 2] < 210 && pixels[i] - pixels[i + 1] < 90) yellow++; }
      for (let y = 310; y < 350; y++) for (let x = 250; x < 390; x++) { const i = (y * 640 + x) * 4; if (pixels[i] > 180 && pixels[i + 1] > 180 && pixels[i + 2] > 180) whiteLabel++; }
      const result = { width: c.width, height: c.height, camera: [...ctx.getImageData(550, 280, 1, 1).data], desktop: [...ctx.getImageData(300, 100, 1, 1).data], zoom: [...ctx.getImageData(420, 220, 1, 1).data], yellow, whiteLabel };
      URL.revokeObjectURL(url); return result;
    }, [...bytes]);
    expect(decoded.width).toBe(640); expect(decoded.height).toBe(360);
    expect(decoded.camera[1]).toBeGreaterThan(180); expect(decoded.camera[0]).toBeLessThan(50);
    expect(decoded.desktop[2]).toBeGreaterThan(180);
    expect(decoded.zoom[0]).toBeGreaterThan(180);
    expect(decoded.yellow).toBeGreaterThan(10);
    expect(decoded.whiteLabel).toBeGreaterThan(10);
    // One acquisition fed the compositor, and the stop closed it.
    expect(await cameraReads(page)).toBe('1');
    expect(await tracksEnded(page)).toBe(true);
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});

test('requested camera failure is explicit and releases already acquired desktop stream', async () => {
  const { app, page, bar, root, stubMedia } = await boot();
  try {
    await stubMedia(page, true);
    await setDevice(bar, '摄像头', true);
    await recordButton(bar).click();
    const refused = await returnedBar(app);
    const alert = startError(refused);
    // The synthetic message matches the camera pattern, so the bar shows the permission it recognised instead of the
    // fixture's text (PermissionHelp.tsx:20) — and on this kind the compact offer exists on both platforms.
    await expect(alert).toContainText('需要摄像头权限');
    await expect(alert.getByRole('button', { name: '打开系统设置', exact: true })).toBeVisible();
    expect(await cameraReads(page)).toBe('1');
    expect(await tracksEnded(page)).toBe(true);
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
    await expect.poll(() => liveWindows(app, 'record-controls')).toBe(0);
  } finally { await teardown(app, root); }
});
