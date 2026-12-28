import { test, expect } from '@playwright/test';
import { basename, join, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setup, finish, backToLibrary } from './annotation-fixture';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';

test.skip(true, '工作室音频与轨道控制面板已移除（2026-11-01 决策：整 spec 先跳过）');

const exec = promisify(execFile);

async function importExternalVideo(app: Awaited<ReturnType<typeof setup>>['app'], page: Awaited<ReturnType<typeof setup>>['page'], source = resolve('tests/fixtures/conversion.webm')) {
  await app.evaluate(({ dialog }, source) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
  }, source);
  // The redesign retired the preflight's More settings disclosure: importing a local video is now the Edit video…
  // desktop menu action, whose handler is exactly this preload call, so the fixture drives the same IPC.
  await backToLibrary(page);
  await page.evaluate(() => window.easyshot.importRecordingProject());
  await expect(page.getByLabel('时间线', { exact: true })).toBeVisible();
  await expect(page.getByText(basename(source), { exact: false }).first()).toBeVisible();
}

test('imports a local external video into a self-contained editable main-track project', async () => {
  const media = await mkdtemp(join(tmpdir(), 'easyshot-import-mp4-')), source = join(media, 'example.mp4');
  await exec(ffmpeg, ['-v', 'error', '-y', '-i', resolve('tests/fixtures/conversion.webm'), '-c:v', h264Encoder, '-c:a', 'aac', source]);
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page, source);
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('img')).toHaveCount(3);
    const result = await page.evaluate(() => window.easyshot.recordings());
    if (!result.ok) throw new Error(result.error);
    expect(result.value).toHaveLength(1);
    expect(result.value[0].imported).toBe(true);
    expect(result.value[0].name).toBe('example.mp4');
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), result.value[0].id);
    expect(project.ok && project.value?.media?.hasAudio).toBe(true);
    expect(project.ok && project.value?.assets).toBeUndefined();
  } finally {
    await finish(app, root);
    await rm(media, { recursive: true, force: true });
  }
});

test('the main-track toolbar applies reverse, mirror and rotation to the current draft', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const reverse = page.getByRole('button', { name: '倒放主轨', exact: true });
    const mirror = page.getByRole('button', { name: '镜像主轨', exact: true });
    const rotate = page.getByRole('button', { name: '旋转主轨 90°', exact: true });
    await reverse.click();
    await mirror.click();
    await rotate.click();
    await expect(reverse).toHaveAttribute('aria-pressed', 'true');
    await expect(mirror).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '旋转主轨 180°', exact: true })).toContainText('90°');
  } finally { await finish(app, root); }
});

test('the main video preview advances and paints decoded frames instead of leaving a black canvas', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const video = page.getByLabel('录制预览', { exact: true });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime), { timeout: 10000 }).toBeGreaterThan(0.3);
    const brighter = await page.getByLabel('实时合成预览', { exact: true }).evaluate(canvas => {
      const context = (canvas as HTMLCanvasElement).getContext('2d')!, data = context.getImageData(0, 0, (canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height).data;
      let maximum = 0;
      for (let index = 0; index < data.length; index += 4 * 97) maximum = Math.max(maximum, data[index], data[index + 1], data[index + 2]);
      return maximum;
    });
    expect(brighter).toBeGreaterThan(20);
  } finally { await finish(app, root); }
});

test('mirror and rotation change the live composited canvas, not only the draft settings', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const video = page.getByLabel('录制预览', { exact: true }), canvas = page.getByLabel('实时合成预览', { exact: true });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
    await video.evaluate(async element => {
      const media = element as HTMLVideoElement;
      await new Promise<void>(resolve => { media.onseeked = () => resolve();media.currentTime = .5; });
    });
    const sample = () => canvas.evaluate(element => {
      const context = (element as HTMLCanvasElement).getContext('2d')!;
      return [[0.15, .5], [.85, .5], [.5, .15], [.5, .85]].map(([x, y]) => [...context.getImageData(
        Math.floor((element as HTMLCanvasElement).width * x), Math.floor((element as HTMLCanvasElement).height * y), 1, 1).data]);
    });
    const before = await sample();
    await page.getByRole('button', { name: '镜像主轨', exact: true }).click();
    await expect.poll(async () => JSON.stringify(await sample())).not.toBe(JSON.stringify(before));
    await page.getByRole('button', { name: '旋转主轨 90°', exact: true }).click();
    await expect.poll(async () => JSON.stringify(await sample())).not.toBe(JSON.stringify(before));
  } finally { await finish(app, root); }
});

test('track controls lock editing, hide the picture, mute audio and mark the current frame as cover', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await page.getByRole('button', { name: '静音主轨', exact: true }).click();
    await page.getByRole('button', { name: '隐藏主轨', exact: true }).click();
    await expect(page.getByLabel('实时合成预览', { exact: true })).toBeHidden();
    await page.getByRole('button', { name: '设置当前帧为封面', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '封面已设置为' })).toBeVisible();
    await expect(page.getByLabel('主轨封面预览', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const list = await page.evaluate(() => window.easyshot.recordings());
    if (!list.ok) throw new Error(list.error);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), list.value[0].id);
    expect(project.ok && project.value?.edit.timeline?.track).toMatchObject({ hidden: true, muted: true, coverAt: 0 });
    await page.getByRole('button', { name: '锁定主轨', exact: true }).click();
    await expect(page.getByRole('button', { name: '拆分', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('imported music renders a cached waveform and advances in the live preview together with video', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await app.evaluate(({ dialog }, music) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [music] });
    }, resolve('tests/fixtures/music-tone.mp3'));
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '音频', exact: true }).click();
    await page.getByRole('button', { name: '导入本地配乐', exact: true }).click();
    await expect(page.getByLabel('配乐轨道', { exact: true })).toBeVisible();
    await expect(page.getByLabel('配乐波形', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '配乐片段属性', exact: true })).toBeVisible();
    await expect(page.getByLabel('配乐片段音量（dB）', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    const quiet = page.getByLabel('配乐实时试听', { exact: true });
    await expect.poll(() => quiet.evaluate(element => (element as HTMLAudioElement).currentTime), { timeout: 10000 }).toBeGreaterThan(0.2);
  } finally { await finish(app, root); }
});

test('the music clip can be dragged along the timeline with magnetic alignment', async () => {
  const media = await mkdtemp(join(tmpdir(), 'easyshot-drag-music-')), music = join(media, 'short.mp3');
  await exec(ffmpeg, ['-v', 'error', '-y', '-i', resolve('tests/fixtures/music-tone.mp3'), '-t', '0.5', music]);
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await app.evaluate(({ dialog }, music) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [music] });
    }, music);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '音频', exact: true }).click();
    await page.getByRole('button', { name: '导入本地配乐', exact: true }).click();
    const clip = page.getByLabel('配乐轨道', { exact: true }).locator('.studio-audio-clip');
    await expect(clip).toBeVisible();
    const before = await clip.evaluate(element => Number.parseFloat(element.style.left));
    const box = await clip.boundingBox();
    if (!box) throw new Error('Missing music clip');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 260, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const after = await clip.evaluate(element => Number.parseFloat(element.style.left));
    expect(after).toBeGreaterThan(before);
    await page.getByRole('button', { name: '锁定配乐轨', exact: true }).click();
    const lockedBox = await clip.boundingBox();
    if (!lockedBox) throw new Error('Missing locked music clip');
    await page.mouse.move(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lockedBox.x + lockedBox.width / 2 - 180, lockedBox.y + lockedBox.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await clip.evaluate(element => Number.parseFloat(element.style.left))).toBe(after);
    await page.getByRole('button', { name: '解锁配乐轨', exact: true }).click();
    await page.getByRole('button', { name: '静音配乐轨', exact: true }).click();
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('配乐实时试听', { exact: true }).evaluate(element => (element as HTMLAudioElement).volume)).toBe(0);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const list = await page.evaluate(() => window.easyshot.recordings());
    if (!list.ok) throw new Error(list.error);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), list.value[0].id);
    expect(project.ok && project.value?.version).toBe(33);
    expect(project.ok && project.value?.edit.timeline?.audioTrack).toEqual({ locked: false, muted: true });
    expect(project.ok && project.value?.edit.timeline?.audio?.musicParts).toHaveLength(1);
  } finally { await finish(app, root); await rm(media, { recursive: true, force: true }); }
});

test('timeline zoom, magnetic snapping and both one-sided cuts are available without changing the source file', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const toolbarOverflow = await page.getByLabel('时间线', { exact: true }).locator('.studio-timeline-toolbar')
      .evaluate(element => element.scrollWidth - element.clientWidth);
    expect(toolbarOverflow).toBeLessThanOrEqual(1);
    const content = page.getByTestId('timeline-content');
    const before = await content.evaluate(element => element.getBoundingClientRect().width);
    await page.getByRole('button', { name: '放大时间线', exact: true }).click();
    expect(await content.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(before);
    await expect(page.getByLabel('主轨磁吸', { exact: true })).toBeChecked();
    const timeline = page.getByLabel('时间线', { exact: true });
    await timeline.getByLabel('时间线快速定位（秒）', { exact: true }).fill('1');
    await page.getByRole('button', { name: '裁掉播放头左侧', exact: true }).click();
    await expect(page.getByText('0.000–2.008', { exact: false })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('clicking the ruler or clip places the shared playhead and selects the segment for cutting', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const ruler = page.locator('.studio-ruler'), rulerBox = await ruler.boundingBox();
    if (!rulerBox) throw new Error('Missing timeline ruler');
    await page.mouse.click(rulerBox.x + rulerBox.width * .6, rulerBox.y + rulerBox.height / 2);
    const position = page.getByRole('contentinfo', { name: '时间线' }).getByLabel('时间线快速定位（秒）', { exact: true });
    await expect.poll(() => position.inputValue().then(Number)).toBeGreaterThan(1);
    await expect(page.getByRole('button', { name: '拆分', exact: true })).toBeEnabled();
    const clip = page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip'), box = await clip.boundingBox();
    if (!box) throw new Error('Missing main clip');
    await page.mouse.click(box.x + box.width * .25, box.y + box.height / 2);
    await expect.poll(() => position.inputValue().then(Number)).toBeLessThan(.8);
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip')).toHaveCount(2);
  } finally { await finish(app, root); }
});

test('the playhead is one continuous line from the time ruler through every timeline lane', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const line = page.locator('.studio-global-playhead'), ruler = page.locator('.studio-ruler'), tracks = page.locator('.studio-track-stack');
    await expect(line).toBeVisible();
    const lineBox = await line.boundingBox(), rulerBox = await ruler.boundingBox(), trackBox = await tracks.boundingBox();
    if (!lineBox || !rulerBox || !trackBox) throw new Error('Missing timeline playhead geometry');
    expect(lineBox.y).toBeLessThanOrEqual(rulerBox.y + 1);
    expect(lineBox.y + lineBox.height).toBeGreaterThanOrEqual(trackBox.y + trackBox.height - 1);
  } finally { await finish(app, root); }
});

test('video and audio split together unless their track lock excludes that track', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await app.evaluate(({ dialog }, music) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [music] });
    }, resolve('tests/fixtures/music-tone.mp3'));
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '音频', exact: true }).click();
    await page.getByRole('button', { name: '导入本地配乐', exact: true }).click();
    const position = page.getByRole('contentinfo', { name: '时间线' }).getByLabel('时间线快速定位（秒）', { exact: true });
    await position.fill('1');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip')).toHaveCount(2);
    await expect(page.locator('.studio-audio-track.music .studio-audio-clip')).toHaveCount(2);

    await page.getByRole('button', { name: '锁定配乐轨', exact: true }).first().click();
    await position.fill('1.5');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip')).toHaveCount(3);
    await expect(page.locator('.studio-audio-track.music .studio-audio-clip')).toHaveCount(2);

    await page.getByRole('button', { name: '解锁配乐轨', exact: true }).first().click();
    await page.getByRole('button', { name: '锁定主轨', exact: true }).click();
    await position.fill('0.7');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip')).toHaveCount(3);
    await expect(page.locator('.studio-audio-track.music .studio-audio-clip')).toHaveCount(3);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const list = await page.evaluate(() => window.easyshot.recordings());
    if (!list.ok) throw new Error(list.error);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), list.value[0].id);
    expect(project.ok && project.value?.version).toBe(33);
    expect(project.ok && project.value?.edit.timeline?.audio?.musicParts).toHaveLength(3);
  } finally { await finish(app, root); }
});

test('a linked split is one visible undoable operation and can be redone', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await app.evaluate(({ dialog }, music) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [music] });
    }, resolve('tests/fixtures/music-tone.mp3'));
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '音频', exact: true }).click();
    await page.getByRole('button', { name: '导入本地配乐', exact: true }).click();
    await page.getByRole('contentinfo', { name: '时间线' }).getByLabel('时间线快速定位（秒）', { exact: true }).fill('1');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    const videoClips = page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip');
    const audioClips = page.locator('.studio-audio-track.music .studio-audio-clip');
    await expect(videoClips).toHaveCount(2);
    await expect(audioClips).toHaveCount(2);
    await page.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(videoClips).toHaveCount(1);
    await expect(audioClips).toHaveCount(1);
    await page.getByRole('button', { name: '重做编辑', exact: true }).click();
    await expect(videoClips).toHaveCount(2);
    await expect(audioClips).toHaveCount(2);
  } finally { await finish(app, root); }
});

test('live playback skips a removed middle range instead of playing the deleted source footage', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    const timeline = page.getByRole('contentinfo', { name: '时间线' });
    const position = timeline.getByLabel('时间线快速定位（秒）', { exact: true });
    await position.fill('0.6');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    const second = page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').nth(1);
    const box = await second.boundingBox();
    if (!box) throw new Error('Missing second clip');
    await page.mouse.click(box.x + box.width * .6, box.y + box.height / 2);
    await position.fill('1.4');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').nth(1).click();
    await page.getByRole('button', { name: '删除选中片段', exact: true }).click();
    await expect(page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip')).toHaveCount(2);
    await expect(page.getByLabel('片段 1 终点手柄', { exact: true })).toHaveAttribute('aria-valuenow', '600');
    await expect(page.getByLabel('片段 2 起点手柄', { exact: true })).toHaveAttribute('aria-valuenow', '1400');
    await position.fill('0');
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    const video = page.getByLabel('录制预览', { exact: true });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(false);
    await page.waitForTimeout(800);
    expect(await video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(1.25);
  } finally { await finish(app, root); }
});

test('reverse playback uses the cached exact timeline preview instead of playing the source forward', async () => {
  const { app, page, root } = await setup();
  try {
    await importExternalVideo(app, page);
    await page.getByRole('button', { name: '倒放主轨', exact: true }).click();
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect(page.getByLabel('时间线渲染预览', { exact: true })).toBeVisible({ timeout: 30000 });
  } finally { await finish(app, root); }
});

test('an imported external video renders through the shared timeline MP4 export', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-import-export-'));
  try {
    await importExternalVideo(app, page);
    const file = join(output, 'imported.mp4');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, file);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible({ timeout: 30000 });
    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])).stdout);
    expect(info.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video').codec_name).toBe('h264');
    expect(info.streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio').codec_name).toBe('aac');
    expect(Math.abs(Number(info.format.duration) - 2.008)).toBeLessThan(0.15);
  } finally {
    await finish(app, root);
    await rm(output, { recursive: true, force: true });
  }
});
