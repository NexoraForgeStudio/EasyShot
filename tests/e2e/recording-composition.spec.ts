import { test, expect, _electron as electron } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { setup, finish, openRecorder, backToLibrary } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels, recordingToneAmplitudes } from './recording-timeline-fixture';
import { allowProjectWrite, refuseProjectWrite, writeFault } from './project-write-fault';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';
const exec = promisify(execFile);
async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
// The studio keeps one settings panel at a time and the same rail entry closes it, so tests that hop
// between framing, speed and export must only click when the wanted panel is not already open.
async function openPanel(page: import('@playwright/test').Page, name: '背景' | '缩放' | '速度' | '导出设置') {
  const button = (name === '导出设置' ? page : page.getByRole('navigation', { name: '编辑工具' })).getByRole('button', { name, exact: true });
  if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
}

test('editable recordings expose background/aspect and manual source-clock zoom controls without modifying existing timelines on open', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page);
    await backToLibrary(page);
    await page.locator(`[data-recording-id="${clip.id}"] .library-open`).click();
    await openPanel(page, '背景');
    await expect(page.getByLabel('启用视频背景与构图', { exact: true })).not.toBeChecked();
    await openPanel(page, '缩放');
    await expect(page.getByRole('button', { name: '添加缩放区间', exact: true })).toBeDisabled();
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(project.ok && project.value?.version).toBe(1);
  } finally { await finish(app, root); }
});

test('background choices enable framing directly and none restores the original appearance', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { camera: false, events: false });
    await backToLibrary(page);
    await page.locator(`[data-recording-id="${clip.id}"] .library-open`).click();
    await openPanel(page, '背景');
    const enabled = page.getByLabel('启用视频背景与构图', { exact: true });
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await expect(enabled).not.toBeChecked();
    await expect(background.getByRole('button', { name: '#f2f3f5', exact: true })).toBeEnabled();
    await background.getByRole('button', { name: '#f2f3f5', exact: true }).click();
    await setInput(background.getByLabel('背景颜色', { exact: true }), '#00ff00');
    await expect(enabled).toBeChecked();
    await background.getByRole('button', { name: '无背景效果', exact: true }).click();
    await expect(enabled).not.toBeChecked();
    await setInput(background.getByLabel('画面留白', { exact: true }), '0');
    await background.getByRole('button', { name: '#ffffff', exact: true }).click();
    await setInput(background.getByLabel('背景颜色', { exact: true }), '#00ff00');
    await expect(enabled).toBeChecked();
    await expect(background.getByLabel('画面留白', { exact: true })).not.toHaveValue('0');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit.timeline?.composition).toMatchObject({ enabled: true, frame: { background: 'solid', color: '#00ff00' } });
    await page.screenshot({ path: 'test-results/recording-direct-background.png' });
  } finally { await finish(app, root); }
});

test('square background, rounded content and fixed camera render to real pixels in preview and MP4 without changing sources', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-framing-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: true, events: true, spatial: true }), file = join(output, 'square.mp4');
    const originals = await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(root, 'recordings/projects', clip.id, `${role}.webm`))));
    await backToLibrary(page);await page.locator(`[data-recording-id="${clip.id}"] .library-open`).click();
    await openPanel(page, '背景');await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('320');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await background.getByRole('button', { name: '#f2f3f5', exact: true }).click();
    await setInput(background.getByLabel('背景颜色', { exact: true }), '#00ff00');
    await setInput(background.getByLabel('画面留白', { exact: true }), '20');
    await setInput(background.getByLabel('画面圆角', { exact: true }), '12');
    await page.waitForTimeout(100);
    await openPanel(page, '速度');
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('1.2');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await openPanel(page, '导出设置');
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();const preview = page.getByLabel('时间线渲染预览', { exact: true });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(v => [(v as HTMLVideoElement).videoWidth, (v as HTMLVideoElement).videoHeight])).toEqual([320, 320]);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByLabel('编辑设置').getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const pixels = await decodedRecordingPixels(page, file, 0.4, [[5, 5], [20, 81], [160, 100], [275, 213]]);
    for (const p of pixels.slice(0, 2)) { expect(p[1]).toBeGreaterThan(200);expect(p[0]).toBeLessThan(70); }
    expect(pixels[2][0]).toBeLessThan(70);expect(pixels[2][1]).toBeLessThan(70);expect(pixels[3][1]).toBeGreaterThan(200);expect(pixels[3][2]).toBeGreaterThan(200);
    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])).stdout);
    expect(info.streams.map((s: { codec_type: string }) => s.codec_type).sort()).toEqual(['audio', 'video']);expect(Math.abs(Number(info.format.duration) - 1.2)).toBeLessThan(0.08);
    expect(await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(root, 'recordings/projects', clip.id, `${role}.webm`))))).toEqual(originals);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('manual source-clock zoom eases in/out while independent camera size and audio timing remain unchanged', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-zoom-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: true, events: true, spatial: true }), file = join(output, 'zoom.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await page.evaluate(id => window.easyshot.exportRecordingTimeline(id, {
      source: 'screen', segments: [{ start: 0, end: 2200 }], camera: { visible: true, x: 0.75, y: 0.65, width: 0.23, height: 0.32 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      composition: { enabled: false, aspect: 'native', width: 320, frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 0, radius: 0, shadow: 'none' },
        zooms: [{ start: 200, end: 1800, scale: 2, transition: 400, x: 0.25, y: 1 / 3, follow: false }] },
    }, 0, 'mp4'), clip.id);
    expect(result.ok).toBe(true);
    const widths = [];
    for (const at of [0.1, 0.4, 1, 1.6, 2]) {
      const line = await decodedRecordingPixels(page, file, at, Array.from({ length: 320 }, (_, x) => [x, 60]));
      widths.push(line.filter(pixel => Math.min(...pixel.slice(0, 3)) > 220).length);
      const camera = (await decodedRecordingPixels(page, file, at, [[290, 150]]))[0];expect(camera[1]).toBeGreaterThan(200);expect(camera[2]).toBeGreaterThan(200);
    }
    for (const [index, expected] of [40, 60, 80, 60, 40].entries()) expect(Math.abs(widths[index] - expected)).toBeLessThanOrEqual(4);
    for (const amplitude of await recordingToneAmplitudes(page, file, [{ at: 0.15, frequency: 440 }, { at: 1.1, frequency: 880 }, { at: 1.85, frequency: 1320 }])) {
      expect(amplitude).toBeGreaterThan(0.15);expect(amplitude).toBeLessThan(0.25);
    }
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('cursor-follow zoom retains source state across reversed cuts and master mode never zooms baked camera or text', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-follow-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true, spatial: true });
    for (const source of ['screen', 'master'] as const) {
      const file = join(output, `${source}.mp4`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
      const result = await page.evaluate(({ id, source }) => window.easyshot.exportRecordingTimeline(id, {
        source, segments: [{ start: 1200, end: 1700 }, { start: 200, end: 700 }, { start: 2300, end: 2500 }],
        camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
        composition: { enabled: false, aspect: 'native', width: 320, frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 0, radius: 0, shadow: 'none' },
          zooms: [{ start: 100, end: 2500, scale: 2, transition: 0, x: 0.25, y: 0.5, follow: true }] },
      }, 0, 'mp4'), { id: clip.id, source });expect(result.ok).toBe(true);
      const counts = [];
      for (const at of [0.2, 0.7, 1.1]) {
        const line = await decodedRecordingPixels(page, file, at, Array.from({ length: 320 }, (_, x) => [x, 60]));
        counts.push(line.filter(p => Math.min(...p.slice(0, 3)) > 220).length);
      }
      if (source === 'screen') { expect(counts[0]).toBe(0);expect(Math.abs(counts[1] - 80)).toBeLessThanOrEqual(4);expect(counts[2]).toBe(0); }
      else for (const count of counts) expect(Math.abs(count - 40)).toBeLessThanOrEqual(4);
    }
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('portrait GIF preserves gradient corners, animated zoom pixels, exact dimensions, duration and actual decoded frames without audio', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-gif-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true }), file = join(output, 'portrait.gif');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await page.evaluate(id => window.easyshot.exportRecordingTimeline(id, {
      source: 'screen', segments: [{ start: 0, end: 1200 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
      composition: { enabled: true, aspect: '9:16', width: 180, frame: { background: 'gradient', color: '#ff0000', colorEnd: '#0000ff', padding: 10, radius: 0, shadow: 'none' },
        zooms: [{ start: 200, end: 1800, scale: 2, transition: 400, x: 0.25, y: 1 / 3, follow: false }] },
    }, 0, 'gif'), clip.id);expect(result.ok).toBe(true);
    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', file])).stdout);
    expect(info.streams).toHaveLength(1);expect([info.streams[0].width, info.streams[0].height, info.streams[0].nb_read_frames]).toEqual([180, 320, '14']);
    expect(Math.abs(Number(info.format.duration) - 1.2)).toBeLessThan(0.12);
    const bytes = await readFile(file), loop = bytes.indexOf(Buffer.from('NETSCAPE2.0'));expect(loop).toBeGreaterThan(0);expect(bytes.readUInt16LE(loop + 13)).toBe(0);
    const decoded = join(output, 'decoded.mp4');await exec(ffmpeg, ['-v', 'error', '-i', file, '-c:v', h264Encoder, decoded]);
    const corners = await decodedRecordingPixels(page, decoded, 0.5, [[5, 5], [175, 315]]);
    expect(corners[0][0]).toBeGreaterThan(210);expect(corners[0][2]).toBeLessThan(50);expect(corners[1][2]).toBeGreaterThan(210);expect(corners[1][0]).toBeLessThan(50);
    const widths = [];
    for (const at of [0.08, 0.8]) widths.push((await decodedRecordingPixels(page, decoded, at, Array.from({ length: 180 }, (_, x) => [x, 145]))).filter(p => Math.min(...p.slice(0, 3)) > 220).length);
    expect(Math.abs(widths[0] - 20)).toBeLessThanOrEqual(4);expect(Math.abs(widths[1] - 40)).toBeLessThanOrEqual(4);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('embedded image backgrounds larger than legacy metadata reopen offline as v3 after the original file is removed', async () => {
  const fixture = await setup();let { app, page } = fixture;const { root } = fixture;
  const output = await mkdtemp(join(tmpdir(), 'easyshot-s3-image-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false }), image = join(output, 'original.png'), file = join(output, 'image.mp4');
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');canvas.width = canvas.height = 1024;const c = canvas.getContext('2d')!, pixels = c.createImageData(1024, 1024);let seed = 7341;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;pixels.data[i] = seed >>> 24;pixels.data[i + 1] = (seed >>> 16) & 255;pixels.data[i + 2] = (seed >>> 8) & 255;pixels.data[i + 3] = 255;
      }
      c.putImageData(pixels, 0, 0);c.fillStyle = '#ff00ff';c.fillRect(0, 0, 1024, 128);c.clearRect(0, 0, 64, 64);return canvas.toDataURL('image/png');
    });
    await writeFile(image, Buffer.from(png.slice(22), 'base64'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();await page.getByLabel('启用视频背景与构图', { exact: true }).check();await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');
    await openPanel(page, '速度');
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('0.6');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, image);
    await openPanel(page, '背景');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await background.getByRole('button', { name: '导入背景图片', exact: true }).click();await expect(background.getByRole('button', { name: '当前背景图片', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    expect((await stat(join(root, 'recordings/projects', clip.id, 'project.json'))).size).toBeGreaterThan(2 * 1024 * 1024);
    await unlink(image);await app.close();app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await openPanel(page, '导出设置');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByLabel('编辑设置').getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const corners = await decodedRecordingPixels(page, file, 0.2, [[5, 5], [100, 5]]);
    expect(Math.max(...corners[0].slice(0, 3))).toBeLessThan(30);expect(corners[1][0]).toBeGreaterThan(200);expect(corners[1][1]).toBeLessThan(70);expect(corners[1][2]).toBeGreaterThan(200);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);expect(project.ok && project.value?.version).toBe(3);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('invalid geometry and failed studio saves preserve drafts, focus errors and never downgrade v3 on disabling framing', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false }), folder = join(root, 'recordings/projects', clip.id), manifest = join(folder, 'project.json'), before = await readFile(manifest);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('4002');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('alert')).toContainText('1600');await expect(page.getByRole('alert')).toBeFocused();expect(await readFile(manifest)).toEqual(before);
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('320');await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await openPanel(page, '缩放');
    const refuseRaw = page.getByRole('button', { name: '改用可编辑屏幕', exact: true });
    if (await refuseRaw.count()) await refuseRaw.click();
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).focus();await page.keyboard.press('Enter');await expect(page.getByLabel('缩放 1 跟随光标', { exact: true })).toBeDisabled();
    page.once('dialog', dialog => dialog.dismiss());await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('2');
    await refuseProjectWrite(folder);await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('alert')).toContainText(writeFault);expect(await readFile(manifest)).toEqual(before);await allowProjectWrite(folder);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page, clip.id);
    await openPanel(page, '缩放');
    // The panel edits only the selected range, and a reopened project starts with none selected.
    const zoomClip = page.getByRole('button', { name: '缩放区间 1', exact: true });
    await zoomClip.focus();await zoomClip.press('Enter');
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('2');
    await openPanel(page, '背景');
    await page.getByLabel('启用视频背景与构图', { exact: true }).uncheck();
    await openPanel(page, '缩放');
    await page.getByRole('button', { name: '删除缩放区间 1', exact: true }).click();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(3);expect(saved.ok && saved.value?.edit.timeline?.composition?.zooms).toEqual([]);
    const browserWindow = await app.browserWindow(page);await browserWindow.evaluate(window => window.setContentSize(1000, 700));
    await openPanel(page, '背景');
    await page.getByLabel('视频输出画幅', { exact: true }).scrollIntoViewIfNeeded();expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  } finally { await finish(app, root); }
});

test('a structurally valid but truncated embedded PNG is rejected before saving or replacing an export', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false }), manifest = join(root, 'recordings/projects', clip.id, 'project.json'), before = await readFile(manifest);
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('Unexpected save dialog'); }; });
    const result = await page.evaluate(async id => {
      const canvas = document.createElement('canvas');canvas.width = canvas.height = 32;canvas.getContext('2d')!.fillRect(0, 0, 32, 32);
      const bytes = atob(canvas.toDataURL('image/png').slice(22)).slice(0, 40), image = { source: `data:image/png;base64,${btoa(bytes)}`, width: 32, height: 32 };
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error('Missing recording');
      const timeline = { source: 'master' as const, segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
        composition: { enabled: true, aspect: '1:1' as const, width: 320, frame: { background: 'image' as const, color: '#ffffff', colorEnd: '#087f72', padding: 20, radius: 0, shadow: 'none' as const, image }, zooms: [] } };
      return {
        save: await window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, 0),
        preview: await window.easyshot.previewRecordingTimeline(id, timeline, 0),
        export: await window.easyshot.exportRecordingTimeline(id, timeline, 0, 'mp4'),
      };
    }, clip.id);
    for (const outcome of Object.values(result)) { expect(outcome.ok).toBe(false);expect(!outcome.ok && outcome.error).toContain('PNG'); }
    expect(await readFile(manifest)).toEqual(before);
  } finally { await finish(app, root); }
});

test('landscape wallpaper and strong shadow survive actual MP4 encoding without stretching the source', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-wallpaper-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true }), file = join(output, 'landscape.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await page.evaluate(id => window.easyshot.exportRecordingTimeline(id, {
      source: 'screen', segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
      composition: { enabled: true, aspect: '16:9', width: 640, frame: { background: 'wallpaper', wallpaper: 'blueprint', color: '#808080', colorEnd: '#808080', padding: 40, radius: 16, shadow: 'strong' }, zooms: [] },
    }, 0, 'mp4'), clip.id);expect(result.ok).toBe(true);
    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', file])).stdout);
    expect([info.streams[0].width, info.streams[0].height]).toEqual([640, 360]);
    const pixels = await decodedRecordingPixels(page, file, 0.2, [[30, 5], [35, 5], [320, 325], [320, 350], [90, 60], [190, 140]]);
    expect(pixels[0][0] - pixels[1][0]).toBeGreaterThan(8);
    expect(pixels[3][0] - pixels[2][0]).toBeGreaterThan(10);
    expect(pixels[4][0]).toBeLessThan(60);expect(pixels[5][0]).toBeGreaterThan(220);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('cancelling or failing background generation closes its temporary window and preserves old outputs and scratch directories', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s3-cancel-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false }), file = join(output, 'existing.mp4');
    await writeFile(file, 'existing output');await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const before = (await readdir(tmpdir())).filter(name => /^easyshot-(render|timeline-preview)-/.test(name)).sort();
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    for (const failure of [false, true]) {
      await app.evaluate(({ BrowserWindow }, failure) => {
        const load = BrowserWindow.prototype.loadURL;
        BrowserWindow.prototype.loadURL = async function (...args) {
          BrowserWindow.prototype.loadURL = load;process.env.EASYSHOT_S3_DECORATION_STAGE = 'loading';
          if (failure) throw new Error('Controlled background generation failure');
          await new Promise(resolve => setTimeout(resolve, 300));
          if (this.isDestroyed()) throw new Error('Cancelled background window closed');
          return load.apply(this, args);
        };
        process.env.EASYSHOT_S3_DECORATION_STAGE = '';
      }, failure);
      const pending = page.evaluate(id => window.easyshot.exportRecordingTimeline(id, {
        source: 'master', segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
        composition: { enabled: true, aspect: '1:1', width: 320, frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 20, radius: 0, shadow: 'none' }, zooms: [] },
      }, 0, 'mp4'), clip.id);
      await expect.poll(() => app.evaluate(() => process.env.EASYSHOT_S3_DECORATION_STAGE)).toBe('loading');
      if (!failure) await page.evaluate(() => window.easyshot.cancelExport());
      const result = await pending;expect(result.ok).toBe(false);expect(!result.ok && result.error).toContain(failure ? 'Controlled background' : '取消');
      expect(await readFile(file, 'utf8')).toBe('existing output');expect(await readdir(output)).toEqual(['existing.mp4']);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows);
      expect((await readdir(tmpdir())).filter(name => /^easyshot-(render|timeline-preview)-/.test(name)).sort()).toEqual(before);
    }
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
