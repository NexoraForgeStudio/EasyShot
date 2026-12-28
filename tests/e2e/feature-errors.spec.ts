import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCapture, stubDirectScroll } from './annotation-fixture';
import { allowSystemAudio, noCountdown, openRecordBar, pickSource, recordButton, returnedBar, setDevice, startRecording } from './recorder-fixture';

test('web capture rejects file URLs and cancels a stalled page', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-web-cancel-'));
  const server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.write('<p>Loading'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Fixture unavailable');
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const invalid = await page.evaluate(() => window.easyshot.captureWeb('file:///etc/hosts'));
    expect(invalid.ok).toBe(false);
    await stubDirectScroll(app);
    await startCapture(page, '滚动截图');
    await page.getByRole('button', { name: '更多来源', exact: true }).click();
    await page.getByRole('tab', { name: '网页地址', exact: true }).click();
    await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(`http://127.0.0.1:${address.port}`);
    await page.getByRole('button', { name: '捕获整页', exact: true }).click();
    await page.getByRole('button', { name: '取消网页截图', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('取消');
    await expect(page.getByRole('button', { name: '捕获整页', exact: true })).toBeEnabled();
  } finally {
    await app.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true });
  }
});

test('requested system audio cannot silently become a silent recording', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-audio-error-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen, ipcMain }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      // The bar resolves its Entire screen target through the real source picker, which rejects an empty thumbnail, so
      // the fixture offers a bitmap of its own instead of nativeImage.createEmpty().
      const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 0), { width: 64, height: 64 });
      desktopCapturer.getSources = async () => [{ id: 'screen:audio:0', name: 'Audio fixture', display_id: String(screen.getAllDisplays()[0].id), appIcon: null, thumbnail }];
      ipcMain.removeHandler('easyshot:record-prepare');
      ipcMain.handle('easyshot:record-prepare', () => ({ ok: true, value: undefined }));
      ipcMain.removeHandler('easyshot:record-desktop-start');
      ipcMain.handle('easyshot:record-desktop-start', () => ({ ok: true, value: true }));
      ipcMain.removeHandler('easyshot:record-desktop-progress');
      ipcMain.handle('easyshot:record-desktop-progress', () => ({ ok: true }));
    });
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100;
        canvas.getContext('2d')!.fillRect(0, 0, 160, 100);
        return canvas.captureStream();
      };
    });
    // The bar only offers System audio when the capability channel allows it, and it reads that channel as it mounts.
    await allowSystemAudio(app);
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await pickSource(bar, 'Audio fixture');
    await setDevice(bar, '系统音频', true);
    // The desktop stub lets the take launch, so the refusal comes from the real boundary: the acquired stream has
    // no audio track. The app window's recorder owns that error surface, not the bar that collected the choice.
    await recordButton(bar).click();
    // The redesign routes the launch through the bar, which reports a start the recorder refused — here a stream with no
    // system audio track — so the reason lands on the bar's own alert, not on a preflight page.
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('未能取得系统音频轨道');
    await expect(refused.getByRole('button', { name: /^打开(屏幕录制|麦克风|摄像头)设置$/ })).toHaveCount(0);
    expect(await page.evaluate(async () => { const r = await window.easyshot.recordings(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('OCR cancellation settles and a subsequent recognition can run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ocr-cancel-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const result = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 700; canvas.height = 180;
      const c = canvas.getContext('2d')!; c.fillStyle = 'white'; c.fillRect(0, 0, 700, 180);
      c.fillStyle = 'black'; c.font = '48px Arial'; c.fillText('Recovery 2026', 40, 100);
      const png = canvas.toDataURL();
      const pending = window.easyshot.recognizeText(png);
      const cancel = await window.easyshot.cancelOcr();
      if (!cancel.ok) throw new Error(cancel.error);
      const cancelled = await pending;
      const next = await window.easyshot.recognizeText(png);
      return { cancelled, next };
    });
    expect(result.cancelled.ok).toBe(false);
    if (!result.cancelled.ok) expect(result.cancelled.error).toContain('取消');
    expect(result.next.ok).toBe(true);
    if (result.next.ok) expect(result.next.value.text).toContain('Recovery 2026');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('a prepared native display request reaches the display-media handler', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-native-route-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, systemPreferences, desktopCapturer, nativeImage }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'window:fixture:0', name: 'Native route fixture', display_id: '', appIcon: null, thumbnail: nativeImage.createEmpty() }];
      BrowserWindow.getAllWindows()[0].webContents.session.setDisplayMediaRequestHandler((_request, callback) => {
        process.env.EASYSHOT_TEST_DISPLAY_REACHED = 'true';
        callback(null);
      });
    });
    await page.evaluate(async () => {
      try { await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
      catch (error) { if (!(error instanceof DOMException) || error.name !== 'NotAllowedError') throw error; }
    });
    expect(await app.evaluate(() => process.env.EASYSHOT_TEST_DISPLAY_REACHED)).toBeUndefined();
    const cameraError = await page.evaluate(async () => {
      const grant = await window.easyshot.prepareRecording({ sourceId: 'window:fixture:0', microphone: false, systemAudio: false });
      if (!grant.ok) throw new Error(grant.error);
      try { const stream = await navigator.mediaDevices.getUserMedia({ video: true }); stream.getTracks().forEach(track => track.stop()); return 'unexpected camera access'; }
      catch (error) { return String(error); }
    });
    expect(cameraError).toContain('NotAllowedError');
    await page.evaluate(async () => {
      try { await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
      catch (error) { return String(error); }
    });
    expect(await app.evaluate(() => process.env.EASYSHOT_TEST_DISPLAY_REACHED)).toBe('true');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('the duration limit stops automatically and preserves the final encoded chunk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-duration-limit-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, screen }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'screen:limit:0', name: 'Limit fixture', display_id: String(screen.getAllDisplays()[0].id), appIcon: null, thumbnail: nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 0), { width: 64, height: 64 }) }];
    });
    await page.evaluate(() => {
      const Original = MediaRecorder;
      window.MediaRecorder = class extends Original {
        constructor(stream: MediaStream, options?: MediaRecorderOptions) {
          super(stream, options);
          // The app also fills a MediaRecorder at boot to warm the Windows encoder (src/recorder.ts
          // warmRecordingEncoder), and its chunks never reach the library, so the counter only accepts the recorders
          // this take creates — the flag goes up right before the bar is pressed.
          if (document.documentElement.dataset.countTakeChunks !== '1') return;
          this.addEventListener('dataavailable', event => {
            document.documentElement.dataset.encodedBytes = String(Number(document.documentElement.dataset.encodedBytes ?? 0) + event.data.size);
          });
        }
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100;
        canvas.getContext('2d')!.fillRect(0, 0, 160, 100);
        return canvas.captureStream(15);
      };
    });
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await pickSource(bar, 'Limit fixture');
    await page.evaluate(() => { document.documentElement.dataset.countTakeChunks = '1'; });
    await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await page.evaluate(() => {
      const deadline = performance.now() + 30 * 60 * 1000;
      Object.defineProperty(performance, 'now', { value: () => deadline });
    });
    await expect(page.getByRole('status').filter({ hasText: '上限' })).toContainText('上限');
    const result = await page.evaluate(async () => {
      const list = await window.easyshot.recordings(); if (!list.ok) throw new Error(list.error);
      return { clip: list.value[0], encodedBytes: Number(document.documentElement.dataset.encodedBytes) };
    });
    expect(result.clip.durationMs).toBeGreaterThanOrEqual(30 * 60 * 1000);
    expect(result.clip.bytes).toBe(result.encodedBytes);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
