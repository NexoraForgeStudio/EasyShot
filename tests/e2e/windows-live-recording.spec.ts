import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffprobe } from '../fixtures/media-engine';
import { decodedRecordingPixels } from './recording-timeline-fixture';

test('opt-in live OS window capture records only the owned test window and exports silent H.264', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_CAPTURE !== 'own-window-only',
    'Explicit live-window consent required; ordinary regression never captures real windows');
  test.setTimeout(90000);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-live-window-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const bundle = await build({
      entryPoints: ['tests/windows-live-recording.browser.ts'], bundle: true, write: false, format: 'iife', globalName: 'LiveWindowsRecording',
      footer: { js: 'globalThis.LiveWindowsRecording = LiveWindowsRecording;' },
    });
    await page.addInitScript({ content: bundle.outputFiles[0].text }); await page.reload();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    await page.evaluate(() => window.easyshot.setRecordingQuickAccessEnabled(false));

    const target = await app.evaluate(async ({ BrowserWindow, desktopCapturer, screen }) => {
      const work = screen.getPrimaryDisplay().workArea;
      const window = new BrowserWindow({
        show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, width: 480, height: 300,
        backgroundColor: '#1266cc', title: 'EasyShot owned live capture test',
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
      });
      Object.assign(globalThis, { liveOwnedWindow: window });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.setContentProtection(false);
      window.setBounds({ x: work.x + 60, y: work.y + 60, width: 480, height: 300 });
      const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#1266cc}canvas{display:block;width:100%;height:100%}</style>
<canvas></canvas><script>
const canvas=document.querySelector('canvas'), context=canvas.getContext('2d');
function draw(){
const w=Math.round(innerWidth*devicePixelRatio),h=Math.round(innerHeight*devicePixelRatio);
if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
context.fillStyle='#1266cc';context.fillRect(0,0,w/2,h);
context.fillStyle='#22aa55';context.fillRect(w/2,0,w/2,h);
context.fillStyle='white';context.font=Math.round(h*.07)+'px sans-serif';context.fillText('OWNED TEST WINDOW — NO AUDIO / CAMERA',w*.04,h*.15);
const x=w*.06+(performance.now()/1000*83)%(w*.7);
context.fillRect(x,h*.73,w*.12,h*.13);requestAnimationFrame(draw)
}draw();
</script>`;
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      window.show(); window.focus();
      await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const handle = window.getNativeWindowHandle();
      const id = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
      // Metadata only. No thumbnail pixels from any other window are read.
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(source => source.id.split(':')[1] === id);
      if (!source || !source.id.startsWith('window:')) throw new Error('Owned test window was not available; live capture aborted');
      const bounds = screen.dipToScreenRect(window, window.getBounds());
      return { sourceId: source.id, width: bounds.width, height: bounds.height };
    });

    const result = await page.evaluate(target => (window as any).LiveWindowsRecording.recordOwnWindow(target.sourceId, target), target);
    expect(result.states).toEqual(['recording', 'paused', 'recording', 'finishing', 'finished']);
    expect(result.completed).toBe(1); expect(result.failures).toEqual([]);
    expect(result.tracksStopped).toBe(true);
    expect(result.clip.durationMs).toBeGreaterThan(9000);
    expect(result.clip.durationMs).toBeLessThan(13000);
    const source = join(root, 'data', 'recordings', `${result.clip.id}.webm`);
    const original = await readFile(source);
    const output = info.outputPath('live-owned-window.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    const exported = await page.evaluate(async id => {
      const timer = setTimeout(() => { void window.easyshot.cancelExport(); }, 20000);
      try { return await window.easyshot.exportRecording(id, { format: 'mp4' }); }
      finally { clearTimeout(timer); }
    }, result.clip.id);
    expect(exported.ok, exported.ok ? '' : exported.error).toBe(true);
    expect(await readFile(source)).toEqual(original);
    expect((await stat(output)).size).toBeGreaterThan(0);
    const metadata = JSON.parse((await promisify(execFile)(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
    const video = metadata.streams.find((stream: any) => stream.codec_type === 'video');
    expect(video.codec_name).toBe('h264');
    expect(metadata.streams.some((stream: any) => stream.codec_type === 'audio')).toBe(false);
    expect(video.avg_frame_rate).toBe('30/1');
    expect(Math.abs(Number(metadata.format.duration) - result.clip.durationMs / 1000)).toBeLessThan(.5);
    expect(Number(video.nb_read_frames)).toBeGreaterThan(250);
    const points = [[Math.round(video.width * .25), Math.round(video.height * .4)], [Math.round(video.width * .75), Math.round(video.height * .4)]];
    const colors = await decodedRecordingPixels(page, output, 1, points);
    expect(colors[0][2]).toBeGreaterThan(140); expect(colors[0][0]).toBeLessThan(70);
    expect(colors[1][1]).toBeGreaterThan(120); expect(colors[1][2]).toBeLessThan(120);
    const motion = await page.evaluate(async bytes => {
      const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' }));
      try {
        await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Cannot decode live recording')); video.src = url; });
        const positions: number[] = [];
        for (const at of [1, 4, 8]) {
          await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
          const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
          const row = context.getImageData(0, Math.round(canvas.height * .8), canvas.width, 1).data;
          const white: number[] = [];
          for (let x = 0; x < canvas.width; x++) if (row[x * 4] > 220 && row[x * 4 + 1] > 220 && row[x * 4 + 2] > 220) white.push(x);
          positions.push(white.length ? white.reduce((a, b) => a + b) / white.length : -1);
        }
        return positions;
      } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    }, [...await readFile(output)]);
    expect(motion.every((x: number) => x >= 0)).toBe(true);
    expect(Math.max(...motion) - Math.min(...motion)).toBeGreaterThan(video.width * .05);
    const report = JSON.stringify({
      scope: 'owned-window-only', microphone: false, camera: false, systemAudio: false,
      capture: result.capture, initialDecoded: result.initialDecoded, durationMs: result.clip.durationMs, states: result.states, tracksStopped: result.tracksStopped,
      output: { codec: video.codec_name, width: video.width, height: video.height, bytes: (await stat(output)).size,
        durationSeconds: Number(metadata.format.duration), fps: video.avg_frame_rate, frames: Number(video.nb_read_frames) },
      colors, motion,
    }, null, 2);
    await writeFile(info.outputPath('live-acceptance.json'), report);
    // Keep the verified owned-window recording separate from Playwright's
    // transient test-results, which another regression run can clear.
    const artifacts = resolve('artifacts/windows-live-recording');
    await mkdir(artifacts, { recursive: true });
    await copyFile(output, join(artifacts, 'live-owned-window.mp4'));
    await writeFile(join(artifacts, 'live-acceptance.json'), report);
  } finally {
    const page = await app.firstWindow().catch(() => undefined);
    await page?.evaluate(() => window.easyshot.cancelExport()).catch(() => {});
    await page?.evaluate(() => window.easyshot.endRecordingCapture()).catch(() => {});
    await app.evaluate(({ dialog }) => {
      (globalThis as any).liveOwnedWindow?.destroy();
      dialog.showMessageBoxSync = () => 1;
    }).catch(() => {});
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
