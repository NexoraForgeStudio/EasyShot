import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEditorAfterCapture, openOcrViewer, closeOcrViewer, stubDirectScroll, startCapture, openMoreMenu } from './annotation-fixture';
import { closeRecordingOptions, noCountdown, openRecordBar, openRecordingSettings, pauseRecording, pickSource, resumeRecording, startRecording, stopRecording } from './recorder-fixture';

test('offline OCR recognizes actual rendered image and copies text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ocr-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1100; canvas.height = 300;
      const c = canvas.getContext('2d')!; c.fillStyle = 'white'; c.fillRect(0, 0, 1100, 300);
      c.fillStyle = 'black'; c.font = '52px Arial'; c.fillText('EasyShot OCR 2026', 60, 90);
      c.font = '48px "PingFang SC", sans-serif'; c.fillText('你好世界', 60, 180);
      return canvas.toDataURL();
    });
    const input = join(root, 'ocr.png');
    await writeFile(input, Buffer.from(png.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    // Recognizing the open document is a header action, and the menu that carries it starts closed.
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '识别文字', exact: true }).click();
    const viewer = await openOcrViewer(app);
    // Windows.Media.Ocr reads the O in this 52px Arial fixture as a zero ("EasySh0t"); the line still has to
    // come back whole, and the clipboard check below compares the copied text to what the engine returned.
    await expect(viewer.locator('.ocr-viewer-text')).toContainText(/EasySh[o0]t OCR 2026/, { timeout: 60000 });
    await expect(viewer.locator('.ocr-viewer-text')).toContainText(/你\s*好\s*世\s*界/);
    const recognized = await viewer.locator('.ocr-viewer-text').innerText();
    await viewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(recognized);
    await closeOcrViewer(app);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('full webpage capture includes below-fold pixels and enters editor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-web-'));
  const server = createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><style>html,body{margin:0}section{height:1200px;background:#ff0000}footer{height:1200px;background:#0000ff}</style><section>TOP</section><footer>BOTTOM</footer>'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Fixture server unavailable');
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await stubDirectScroll(app);
    await openEditorAfterCapture(page);
    await startCapture(page, '滚动截图');
    await page.getByRole('button', { name: '更多来源', exact: true }).click();
    await page.getByRole('tab', { name: '网页地址', exact: true }).click();
    await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(`http://127.0.0.1:${address.port}/`);
    await page.getByRole('button', { name: '捕获整页', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('1280 × 2400 px', { timeout: 30000 });
    const color = await page.getByLabel('截图编辑画布').evaluate(canvas => [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(50, 2000, 1, 1).data]);
    expect(color).toEqual([0, 0, 255, 255]);
  } finally {
    await app.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true });
  }
});

test('real MediaRecorder encodes, pauses and streams a fixture to disk-backed WebM', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-record-'));
  const exports = await mkdtemp(join(tmpdir(), 'easyshot-exports-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const output = join(exports, 'recording.webm');
    await app.evaluate(({ dialog, desktopCapturer, nativeImage, systemPreferences, screen }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'screen:fixture:0', name: 'Fixture stream', thumbnail: nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 0), { width: 64, height: 64 }), display_id: String(screen.getAllDisplays()[0].id), appIcon: null }];
    }, output);
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
        const c = canvas.getContext('2d')!; let frame = 0;
        const timer = setInterval(() => { c.fillStyle = frame++ % 2 ? 'red' : 'blue'; c.fillRect(0, 0, 320, 200); }, 40);
        const stream = canvas.captureStream(15);
        stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
        return stream;
      };
    });
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await pickSource(bar, 'Fixture stream');
    await openRecordingSettings(bar);
    await bar.getByLabel('保留可编辑素材', { exact: true }).check();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    const startedAt = Date.now();
    await page.waitForTimeout(600);
    await pauseRecording(controls);
    await page.waitForTimeout(500);
    await resumeRecording(controls);
    await page.waitForTimeout(600);
    await stopRecording(app, page, controls);
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(320);
    await page.locator('.studio-header-actions').getByRole('button', { name: '导出', exact: true }).click();
    await page.getByText('原片直接导出（不套用时间线）', { exact: true }).click();
    await page.getByRole('button', { name: '保存 WebM', exact: true }).click();
    await expect(page.locator('.studio-message')).toContainText('已保存');
    const clip = await page.evaluate(async () => { const r = await window.easyshot.recordings(); if (!r.ok) throw new Error(r.error); return r.value[0]; });
    expect(clip.durationMs).toBeGreaterThan(700);
    expect(clip.durationMs).toBeLessThan(Date.now() - startedAt - 300);
    const bytes = await readFile(output);
    expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(bytes.length).toBeGreaterThan(100);
    await page.getByLabel('GIF 时长（秒）', { exact: true }).fill('61');
    await page.getByRole('button', { name: '导出 GIF', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('最长 60 秒');
    await page.getByLabel('GIF 时长（秒）', { exact: true }).fill('0.6');
    await page.getByLabel('剪辑 MP4', { exact: true }).check();
    await page.getByLabel('剪辑起点（秒）', { exact: true }).fill('0.2');
    await page.getByLabel('剪辑终点（秒）', { exact: true }).fill('0.8');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
    await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
    await expect(page.getByRole('button', { name: '导出 MP4', exact: true })).toBeEnabled();
    for (const format of ['MP4', 'GIF']) {
      const exported = join(exports, `export.${format.toLowerCase()}`);
      await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, exported);
      if (format === 'GIF') {
        await page.getByLabel('GIF 起点（秒）', { exact: true }).fill('0.2');
        await page.getByLabel('GIF 时长（秒）', { exact: true }).fill('0.6');
      }
      await page.getByRole('button', { name: `导出 ${format}`, exact: true }).click();
      await expect(page.locator('.studio-message')).toContainText(`已导出 ${format}`, { timeout: 30000 });
      const data = await readFile(exported);
      if (format === 'GIF') expect(data.subarray(0, 6).toString()).toBe('GIF89a');
      else expect(data.subarray(4, 8).toString()).toBe('ftyp');
    }
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true }); await rm(exports, { recursive: true, force: true });
  }
});

test('desktop scrolling stitches real pixel fixtures and refuses duplicate or unrelated frames', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-stitch-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const frames = await page.evaluate(() => [0, 43, 43, 240].map(start => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 120;
      const c = canvas.getContext('2d')!; const image = c.createImageData(64, 120);
      for (let y = 0; y < 120; y++) for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        const seed = Math.imul(y + start + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
        image.data[i] = (seed >>> 8) % 240; image.data[i + 1] = (seed >>> 16) % 240;
        image.data[i + 2] = (seed >>> 24) % 240; image.data[i + 3] = 255;
      }
      c.putImageData(image, 0, 0); return canvas.toDataURL().split(',')[1];
    }));
    await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage }, images) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      let index = 0;
      desktopCapturer.getSources = async options => [{
        id: 'window:fixture:0', name: 'Scrollable fixture', display_id: '1', appIcon: null,
        thumbnail: nativeImage.createFromBuffer(Buffer.from(images[options.thumbnailSize?.width === 320 ? 0 : Math.min(index++, images.length - 1)], 'base64')),
      }];
    }, frames);
    await stubDirectScroll(app);
    await openEditorAfterCapture(page);
    await startCapture(page, '滚动截图');
    await page.getByRole('button', { name: '更多来源', exact: true }).click();
    await page.getByRole('tab', { name: '窗口', exact: true }).click();
    await page.getByRole('button', { name: '选择 Scrollable fixture' }).click();
    await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
    await page.getByText('高级选项', { exact: true }).click();
    await page.getByLabel('采集方式', { exact: true }).selectOption('frames');
    await page.getByRole('button', { name: '开始拼接', exact: true }).click();
    expect(await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })).toBe(true);
    await page.getByLabel('捕获倒计时').selectOption('0');
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
    await expect(page.getByText('64 × 163 px', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('画面未变化');
    await page.getByRole('button', { name: '捕获下一帧', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('重叠');
    await page.getByRole('button', { name: '完成并编辑', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('64 × 163 px');
    await expect(page.getByRole('dialog', { name: '滚动截图' })).not.toBeVisible();
    expect(await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })).toBe(false);
    const seed = Math.imul(150 + 13, 2654435761) ^ Math.imul(5 + 11, 1597334677);
    const expected = [(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255];
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(5, 150, 1, 1).data])).toEqual(expected);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('capture keeps source name and OCR never sees pixels hidden by redaction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-private-ocr-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 300;
      const c = canvas.getContext('2d')!; c.fillStyle = 'white'; c.fillRect(0, 0, 800, 300);
      c.fillStyle = 'black'; c.font = '60px Arial'; c.fillText('SECRET 7842', 60, 180);
      return canvas.toDataURL().split(',')[1];
    });

    await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage }, data) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'window:private:0', name: 'Private fixture', display_id: '1', appIcon: null, thumbnail: nativeImage.createFromBuffer(Buffer.from(data, 'base64')) }];
    }, png);
    await openEditorAfterCapture(page);
    await startCapture(page, '新建截图');
    await page.getByTestId('capture-source').click();
    // Source cards name the window on the button itself; the group heading above them is just Window.
    await expect(page.getByRole('button', { name: '截取窗口：Private fixture', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打码', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布');
    await expect(canvas).toHaveJSProperty('width', 800);
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Canvas missing bounds');
    await page.mouse.move(bounds.x + bounds.width * 0.02, bounds.y + bounds.height * 0.02); await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.98, bounds.y + bounds.height * 0.98, { steps: 8 }); await page.mouse.up();
    await expect.poll(() => canvas.evaluate(canvas => [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(100, 150, 1, 1).data])).toEqual([23, 23, 23, 255]);
    // Recognizing the open document is a header action, and the menu that carries it starts closed.
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '识别文字', exact: true }).click();
    const viewer = await openOcrViewer(app);
    await expect(viewer.locator('.ocr-viewer-text')).toHaveCount(0);
    await expect(viewer.getByText('未识别到文字。请检查图片清晰度，或裁剪到需要识别的区域。', { exact: true })).toBeVisible();
    await closeOcrViewer(app);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
