import { test, expect, _electron as electron } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RecordingRenderer } from '../../electron/recording-render';
import type { RecordingTimeline, RecordingClickAppearance, RecordingProjectEvent } from '../../src/shared/model';
import { setup, finish, openRecorder } from './annotation-fixture';
import { openRecordingSettings, pickSource } from './recorder-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { ffmpeg, h264Encoder } from '../fixtures/media-engine';

test.skip(true, '工作室点击外观面板已移除（2026-11-01 决策：整 spec 先跳过）');

const exec = promisify(execFile), binary = ffmpeg;
const appearance: RecordingClickAppearance = { color: '#40c080', diameter: 32, shape: 'filled', animation: 'static' };

test('live compositor shares filled/outline and static/animated click rasters, latest-click timing and reset', async () => {
  const bundle = await build({ entryPoints: ['tests/recording-click.browser.ts'], bundle: true, format: 'iife', globalName: 'RecordingClickFixture', footer: { js: 'globalThis.RecordingClickFixture = RecordingClickFixture;' }, write: false });
  const { app, page, root } = await setup();
  try {
    await page.addInitScript({ content: bundle.outputFiles[0].text });
    await page.reload();
    expect(await page.evaluate(() => Reflect.get(window, 'RecordingClickFixture').run())).toEqual(['outline/static', 'outline/expand-fade', 'filled/static', 'filled/expand-fade']);
  } finally { await finish(app, root); }
});

test('click controls preserve legacy until explicit editing, persist v8 across restart and share preview/MP4/GIF pixels', async () => {
  const fixture = await setup(); let { app, page } = fixture; const { root } = fixture;
  const output = await mkdtemp(join(tmpdir(), 'easyshot-click-ui-'));
  try {
    const clip = await seedTimelineRecording(page, { events: true, camera: true, audio: true });
    const path = join(root, 'recordings/projects', clip.id, 'project.json'), before = await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('点击形状', { exact: true })).toBeDisabled();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await expect(page.getByLabel('点击形状', { exact: true })).toBeEnabled();
    await page.getByLabel('点击形状', { exact: true }).selectOption('filled');
    await page.getByLabel('点击动画', { exact: true }).selectOption('static');
    await page.getByLabel('点击直径（像素）', { exact: true }).fill('7');
    await expect(page.getByLabel('点击直径（像素）', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').filter({ hasText: '点击直径须为 8–128' })).toBeVisible();
    await page.getByLabel('点击直径（像素）', { exact: true }).fill('32');
    await page.getByLabel('点击颜色', { exact: true }).evaluate(element => {
      const input = element as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#40c080');
      input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.getByRole('group', { name: '点击外观', exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }));
    await page.getByLabel('片段 1 起点（秒）', { exact: true }).fill('0.3');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(path, 'utf8')).version).toBe(8);
    expect(JSON.parse(await readFile(path, 'utf8')).edit.timeline.clickAppearance).toEqual(appearance);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    const preview = page.getByLabel('时间线渲染预览', { exact: true }); await expect(preview).toBeVisible();
    const points = [[80, 90], [95, 90], [98, 90]];
    const pixels = await preview.evaluate(async (element, points) => {
      const video = element as HTMLVideoElement;
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .1; });
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const c = canvas.getContext('2d')!; c.drawImage(video, 0, 0);
      return points.map(([x, y]) => [...c.getImageData(x, y, 1, 1).data]);
    }, points);
    expect(pixels[0][1]).toBeGreaterThan(175); expect(pixels[0][0]).toBeLessThan(90);
    expect(pixels[2][0]).toBeGreaterThan(180);
    for (const format of ['mp4', 'gif'] as const) {
      const path = join(output, `click.${format}`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
      await page.getByRole('button', { name: `导出时间线 ${format.toUpperCase()}`, exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: `时间线 ${format.toUpperCase()} 已导出` })).toBeVisible();
      const decoded = format === 'mp4' ? await decodedRecordingPixels(page, path, .1, points) : await page.evaluate(async ({ bytes, points }) => {
        const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/gif' })), image = new Image();
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
          const c = canvas.getContext('2d')!; c.drawImage(image, 0, 0);
          return points.map(([x, y]) => [...c.getImageData(x, y, 1, 1).data]);
        } finally { image.src = ''; URL.revokeObjectURL(url); }
      }, { bytes: [...await readFile(path)], points });
      if (format === 'mp4') expect(decoded).toEqual(pixels);
      else { expect(decoded[0][1]).toBeGreaterThan(170); expect(decoded[0][0]).toBeLessThan(95); }
    }
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'screen.webm'))).toEqual(before);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } }); page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('点击形状', { exact: true })).toHaveValue('filled');
    await expect(page.getByLabel('点击动画', { exact: true })).toHaveValue('static');
    await expect(page.getByLabel('点击颜色', { exact: true })).toHaveValue('#40c080');
    await page.getByLabel('显示独立点击提示', { exact: true }).uncheck();
    await expect(page.getByLabel('点击形状', { exact: true })).toBeDisabled();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('master');
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await page.getByLabel('显示独立点击提示', { exact: true }).check();
    await expect(page.getByLabel('点击形状', { exact: true })).toHaveValue('filled');
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('15/60 FPS click overlays coexist with independent cursors, zoom and crop without sharing color or hotspot', async () => {
  const { app, page, root: profile } = await setup(), root = await mkdtemp(join(tmpdir(), 'easyshot-click-projection-'));
  try {
    const source = join(root, 'source.mp4'), image = join(root, 'source.png');
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const c = canvas.getContext('2d')!; c.fillStyle = '#182028'; c.fillRect(0, 0, 320, 180); return canvas.toDataURL().split(',')[1];
    });
    await writeFile(image, Buffer.from(png, 'base64'));
    await exec(binary, ['-v', 'error', '-loop', '1', '-i', image, '-t', '1', '-r', '60', '-c:v', h264Encoder, '-pix_fmt', 'yuv420p', source]);
    for (const fps of [15, 60]) {
      const timeline: RecordingTimeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
        cursor: { visible: true, clicks: true, size: 24, color: '#ffffff', smoothing: 0, shape: 'crosshair' }, clickAppearance: appearance,
        crop: { x: 16, y: 10, width: 288, height: 160 }, composition: { enabled: false, aspect: 'native', width: 320,
          frame: { background: 'transparent', color: '#ffffff', colorEnd: '#ffffff', padding: 0, radius: 0, shadow: 'none' },
          zooms: [{ start: 0, end: 1000, scale: 2, transition: 0, x: .5, y: .5, follow: false }] } };
      const file = join(root, `${fps}.mp4`), events: RecordingProjectEvent[] = [{ at: 0, type: 'pointer', x: .25, y: .5 },
        { at: 100, type: 'click', x: .4, y: .5 }, { at: 200, type: 'pointer', x: .7, y: .5 }];
      await new RecordingRenderer(binary).render({ source, video: { width: 320, height: 180, fps }, events, timeline, cursorCapture: 'independent' }, file, 'mp4', () => {});
      const points = [[80, 80], [272, 80], [112, 80], [99, 80]];
      const pixels = await decodedRecordingPixels(page, file, .201, points);
      expect(pixels[0][1], `${fps} FPS click uses zoom/crop transformed source coordinates`).toBeGreaterThan(175);
      expect(pixels[0][0]).toBeLessThan(90);
      expect(pixels[1][0], `${fps} FPS separate cursor keeps its own white fill`).toBeGreaterThan(210);
      expect(pixels[2][1], 'No duplicate click remains at the unzoomed coordinate').toBeLessThan(45);
      expect(pixels[3][1], 'Zoom does not double the click diameter').toBeLessThan(60);
      expect((await decodedRecordingPixels(page, file, .801, [[80, 80]]))[0][1], 'Click expires on both output frame rates').toBeLessThan(45);
    }
  } finally { await finish(app, profile); await rm(root, { recursive: true, force: true }); }
});

for (const shape of ['filled', 'outline'] as const) for (const animation of ['static', 'expand-fade'] as const) {
  test(`encoded ${shape}/${animation} clicks keep exact hotspots, expiry, latest event, pause/cut boundaries and all off pixels`, async () => {
    const { app, page, root: profile } = await setup(), root = await mkdtemp(join(tmpdir(), 'easyshot-click-render-'));
    try {
      const source = join(root, 'source.mp4'), image = join(root, 'source.png');
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
        const c = canvas.getContext('2d')!; c.fillStyle = '#182028'; c.fillRect(0, 0, 320, 180); return canvas.toDataURL().split(',')[1];
      });
      await writeFile(image, Buffer.from(png, 'base64'));
      await exec(binary, ['-v', 'error', '-loop', '1', '-i', image, '-t', '2', '-r', '30', '-c:v', h264Encoder, '-pix_fmt', 'yuv420p', source]);
      const video = { width: 320, height: 180, fps: 30 }, renderer = new RecordingRenderer(binary);
      const events: RecordingProjectEvent[] = [{ at: 100, type: 'click', x: .25, y: .5 }, { at: 200, type: 'click', x: .75, y: .5 },
        { at: 500, type: 'pointer-leave' }, { at: 800, type: 'click', x: 1, y: 0 }, { at: 1300, type: 'click', x: .5, y: .5 }];
      const timeline: RecordingTimeline = { source: 'screen', segments: [{ start: 0, end: 2000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
        cursor: { visible: false, clicks: true, size: 96, color: '#ff00ff' }, clickAppearance: { ...appearance, animation, shape } };
      const file = join(root, 'click.mp4');
      await renderer.render({ source, video, events, timeline }, file, 'mp4', () => {});
      const offset = shape === 'outline' ? 14 : 0;
      const sample = (at: number, points = [[80 + offset, 90], [240 + offset, 90]]) => decodedRecordingPixels(page, file, at, points);
      expect((await sample(.1))[0][1], 'Click appears on its source frame, not a frame later').toBeGreaterThan(170);
      const latest = await sample(.2); expect(latest[0][1]).toBeLessThan(45); expect(latest[1][1]).toBeGreaterThan(170);
      expect((await sample(.5))[1][1], 'Pause clears the last click on its boundary frame').toBeLessThan(45);
      const edge = await sample(.8, [[319, offset], [300, 0]]);
      expect(edge[0][1], 'Edge click clips at its original hotspot rather than moving inward').toBeGreaterThan(170);
      expect(edge[1][1]).toBeLessThan(60);
      const anim = await sample(.4, [[259, 90]]);
      expect(anim[0][1], 'Animated radius actually differs from static encoded pixels')[animation === 'static' ? 'toBeLessThan' : 'toBeGreaterThan'](animation === 'static' ? 45 : 65);
      const expiryX = 160 + (shape === 'outline' ? (animation === 'static' ? 14 : 28) : 0);
      expect((await sample(1.867, [[expiryX, 90]]))[0][1], 'Click still exists before its lifetime expires').toBeGreaterThan(animation === 'static' ? 170 : 45);
      expect((await sample(1.967, [[expiryX, 90]]))[0][1], 'The first frame after 650 ms has no click pixels').toBeLessThan(45);
      const off = { ...timeline, cursor: { ...timeline.cursor, clicks: false } }, legacy = { ...off, clickAppearance: undefined };
      const a = join(root, 'off.mp4'), b = join(root, 'legacy-off.mp4');
      await renderer.render({ source, video, events, timeline: off }, a, 'mp4', () => {});
      await renderer.render({ source, video, events, timeline: legacy }, b, 'mp4', () => {});
      const all = Array.from({ length: 320 * 180 }, (_, i) => [i % 320, Math.floor(i / 320)]);
      expect(await decodedRecordingPixels(page, a, .4, all)).toEqual(await decodedRecordingPixels(page, b, .4, all));
      const cuts = join(root, 'cuts.mp4');
      await renderer.render({ source, video, events, timeline: { ...timeline, segments: [{ start: 1500, end: 1800 }, { start: 200, end: 400 }, { start: 900, end: 1100 }] } }, cuts, 'mp4', () => {});
      expect((await decodedRecordingPixels(page, cuts, .05, [[160, 90]]))[0][1], 'No earlier click bleeds into the first reordered segment').toBeLessThan(45);
      expect((await decodedRecordingPixels(page, cuts, .35, [[240 + offset, 90]]))[0][1]).toBeGreaterThan(animation === 'static' ? 170 : 150);
      expect((await decodedRecordingPixels(page, cuts, .55, [[319, 0]]))[0][1], 'No pre-cut edge click leaks into a later segment').toBeLessThan(45);
    } finally { await finish(app, profile); await rm(root, { recursive: true, force: true }); }
  });
}

test('recording setup uses independent defaults and real pause controls retain a boundary without independent cursor capture', async () => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, ipcMain }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async () => [{ id: 'screen:click:0', name: 'Click fixture', display_id: '1', appIcon: null, thumbnail: nativeImage.createEmpty() }];
      for (const channel of ['easyshot:record-prepare', 'easyshot:input-start', 'easyshot:input-stop', 'easyshot:record-desktop-progress']) {
        ipcMain.removeHandler(channel); ipcMain.handle(channel, () => ({ ok: true }));
      }
      ipcMain.removeHandler('easyshot:record-desktop-start'); ipcMain.handle('easyshot:record-desktop-start', () => ({ ok: true, value: true }));
    });
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
        const c = canvas.getContext('2d')!; c.fillStyle = '#182028'; c.fillRect(0, 0, 320, 180); return canvas.captureStream(30);
      };
    });
    await openRecorder(page);
    await pickSource(page, 'Click fixture');
    await openRecordingSettings(page);
    await expect(page.getByLabel('点击形状', { exact: true })).toHaveCount(0);
    await page.getByLabel('显示鼠标点击', { exact: true }).check();
    await expect(page.getByLabel('点击形状', { exact: true })).toHaveValue('outline');
    await expect(page.getByLabel('点击动画', { exact: true })).toHaveValue('expand-fade');
    await expect(page.getByLabel('点击直径（像素）', { exact: true })).toHaveValue('32');
    await expect(page.getByLabel('点击颜色', { exact: true })).toHaveValue('#ffd54a');
    await page.getByLabel('点击形状', { exact: true }).selectOption('filled');
    await page.getByLabel('点击动画', { exact: true }).selectOption('static');
    await page.getByLabel('保留可编辑素材', { exact: true }).check();
    await page.getByRole('button', { name: '开始录制', exact: true }).click();
    await expect(page.getByTestId('recording-state')).toHaveText('录制中');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot')!.webContents.send('easyshot:record-input', { type: 'click', x: 80, y: 90, bounds: { x: 0, y: 0, width: 320, height: 180 } });
    });
    const sample = () => page.getByLabel('实时录制预览', { exact: true }).evaluate(element => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const c = canvas.getContext('2d')!; c.drawImage(element as HTMLVideoElement, 0, 0); return [...c.getImageData(80, 90, 1, 1).data];
    });
    await expect.poll(async () => (await sample())[1]).toBeGreaterThan(170);
    await page.getByRole('button', { name: '暂停录制', exact: true }).click();
    await expect(page.getByTestId('recording-state')).toHaveText('已暂停');
    await page.getByRole('button', { name: '继续录制', exact: true }).click();
    await expect.poll(async () => (await sample())[1]).toBeLessThan(45);
    await page.getByRole('button', { name: '停止录制', exact: true }).click();
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
    const project = await page.evaluate(async () => {
      const clips = await window.easyshot.recordings(); if (!clips.ok) throw new Error(clips.error);
      const project = await window.easyshot.recordingProject(clips.value[0].id); if (!project.ok) throw new Error(project.error);
      return project.value;
    });
    expect(project.version).toBe(8); expect(project.cursorCapture).toBeUndefined();
    expect(project.edit.effects.clickAppearance).toEqual({ ...appearance, color: '#ffd54a' });
    expect(project.events.map(event => event.type)).toEqual(['click', 'pointer-leave']);
  } finally { await finish(app, root); }
});
