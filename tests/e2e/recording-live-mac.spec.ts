import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  finishRecording, noCountdown, openRecordBar, pauseRecording, recordButton, resumeRecording,
  selectRecordingWindow, setDevice, setRecordingOutput, closeRecordingOptions, startRecording,
} from './recorder-fixture';
import { ffprobe } from '../fixtures/media-engine';

const exec = promisify(execFile);
const WINDOW_TITLE = `EasyShot live recording ${Date.now()}`;

test.describe('macOS live recording', () => {
  test.skip(process.platform !== 'darwin', 'Real TCC and desktop recording verification is macOS-only');
  test.skip(process.env.EASYSHOT_LIVE_MAC_RECORDING !== '1', 'Set EASYSHOT_LIVE_MAC_RECORDING=1 to record only this test application window');
  test.setTimeout(120000);

  test('VS Code terminal records its own native window, pauses, resumes, and exports real video', async ({}, info) => {
    const root = await mkdtemp(join(tmpdir(), 'easyshot-live-recording-'));
    const output = await mkdtemp(join(tmpdir(), 'easyshot-live-recording-export-'));
    const env = { ...process.env, EASYSHOT_DATA_DIR: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const fixtureEnv = { ...process.env };
    delete fixtureEnv.ELECTRON_RUN_AS_NODE;
    delete fixtureEnv.EASYSHOT_DATA_DIR;
    const fixturePath = fileURLToPath(new URL('./fixtures/live-window.cjs', import.meta.url));
    const fixture = await electron.launch({ args: [fixturePath, WINDOW_TITLE], env: fixtureEnv });
    try {
      const fixturePage = await fixture.firstWindow();
      await expect(fixturePage.locator('#surface')).toBeVisible();
      const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env });
    try {
      const permission = await app.evaluate(({ systemPreferences }) => systemPreferences.getMediaAccessStatus('screen'));
      expect(permission, 'Launch from a terminal whose process chain has Screen Recording permission').toBe('granted');
      const ancestry = await app.evaluate(() => {
        const { execFileSync } = process.getBuiltinModule('child_process');
        const chain: string[] = [];
        let pid = process.ppid;
        for (let depth = 0; pid > 1 && depth < 10; depth += 1) {
          const line = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'ppid=,comm='], { encoding: 'utf8' }).trim();
          const match = /^(\d+)\s+(.*)$/.exec(line);
          if (!match) break;
          chain.push(match[2]);
          pid = Number(match[1]);
        }
        return chain;
      });
      expect(ancestry.some(command => command.endsWith('/Code Helper')), 'The test must descend from a VS Code terminal helper').toBe(true);
      expect(ancestry).toContain('/Applications/Visual Studio Code.app/Contents/MacOS/Code');
      info.attach('live-recording-ancestry.json', { body: JSON.stringify(ancestry, null, 2), contentType: 'application/json' });
      const page = await app.firstWindow();
      await expect(page.locator('.home-more')).toBeVisible();
      const source = await app.evaluate(({ desktopCapturer }, title) => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
        .then(sources => {
          const candidate = sources.find(source => source.name === title);
          return candidate ? { id: candidate.id, name: candidate.name } : undefined;
        }), WINDOW_TITLE);
      expect(source, 'The real capturer must expose the test application window').toBeTruthy();
      expect(source!.id).toMatch(/^window:\d+(?::\d+)?$/);

      await noCountdown(page);
      const bar = await openRecordBar(app, page);
      for (const device of ['摄像头', '麦克风', '系统音频'] as const) await setDevice(bar, device, false);
      await setRecordingOutput(bar, { width: 640, fps: 15 });
      await closeRecordingOptions(bar);
      await selectRecordingWindow(app, bar, source!.id.split(':')[1]);
      await expect(recordButton(bar)).toHaveAttribute('title', new RegExp(`^${WINDOW_TITLE} · 开始录制`));

      const controls = await startRecording(app, bar);
      await expect(controls.getByRole('status')).toContainText('正在录制');
      await page.waitForTimeout(900);
      await pauseRecording(controls);
      await fixturePage.evaluate(() => { document.querySelector<HTMLElement>('#surface')!.style.background = '#22c55e'; });
      await page.waitForTimeout(500);
      await resumeRecording(controls);
      await page.waitForTimeout(1200);
      const { clip, path } = await finishRecording(app, page, controls, root);
      const master = await readFile(path);
      expect(master.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      expect(master.byteLength).toBeGreaterThan(4096);
      expect(clip.durationMs).toBeGreaterThan(1800);
      const encoded = await probe(path);
      expect([encoded.streams[0].width, encoded.streams[0].height]).toEqual([640, 480]);
      const pixels = await sampleSurface(page, master, 'video/webm', 0.2);
      expect(pixels.red).toBeGreaterThan(1000);
      const later = await sampleSurface(page, master, 'video/webm', 1.5);
      expect(later.green).toBeGreaterThan(1000);
      info.attach('live-master.webm', { body: master, contentType: 'video/webm' });

      const mp4 = join(output, 'live-recording.mp4');
      await app.evaluate(({ dialog }, destination) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
      }, mp4);
      await page.getByRole('button', { name: '导出设置', exact: true }).click();
      await expect(page.getByLabel('时间线导出', { exact: true })).toBeVisible();
      await page.getByText('原片直接导出（不套用时间线）', { exact: true }).click();
      await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: '已导出 MP4' })).toBeVisible();
      const exported = await readFile(mp4);
      const exportedMetadata = await probe(mp4);
      expect([exportedMetadata.streams[0].width, exportedMetadata.streams[0].height, exportedMetadata.streams[0].codec_name]).toEqual([640, 480, 'h264']);
      expect(exportedMetadata.frames.length).toBeGreaterThan(10);
      expect(await readFile(path)).toEqual(master);
      info.attach('live-export.mp4', { body: exported, contentType: 'video/mp4' });
      } finally {
        await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
        await app.close();
      }
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      await rm(output, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});

async function probe(path: string) {
  const result = await exec(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_frames', '-of', 'json', path], { maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(result.stdout) as { streams: { width: number; height: number; codec_name: string }[]; frames: unknown[] };
}

async function sampleSurface(page: Page, bytes: Buffer, mime: string, seconds: number) {
  return page.evaluate(async ({ bytes, mime, seconds }) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mime }));
    try {
      video.src = url;
      video.muted = true;
      await video.play();
      await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
      video.pause();
      video.currentTime = seconds;
      await new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }));
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(video, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0, green = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] > 180 && pixels[index + 1] < 90 && pixels[index + 2] < 90) red += 1;
        if (pixels[index + 1] > 150 && pixels[index] < 100 && pixels[index + 2] < 100) green += 1;
      }
      return { red, green };
    } finally {
      video.pause();
      URL.revokeObjectURL(url);
    }
  }, { bytes: [...bytes], mime, seconds });
}
