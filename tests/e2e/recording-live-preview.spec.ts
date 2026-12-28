import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室画布图层直操面板已移除（2026-11-01 决策：整 spec 先跳过）');

async function seek(page: import('@playwright/test').Page, seconds: string) {
  const input = page.getByLabel('时间线播放头（秒）', { exact: true });
  await input.fill(seconds);
}

async function canvasPixel(page: import('@playwright/test').Page, x: number, y: number) {
  return page.getByLabel('实时合成预览', { exact: true }).evaluate((canvas, point) => {
    const context = (canvas as HTMLCanvasElement).getContext('2d')!;
    return [...context.getImageData(point.x, point.y, 1, 1).data];
  }, { x, y });
}

/** Paints a solid yellow clip inside the page, imports it as an inserted video overlay, and leaves the Video tool open. */
async function importYellowOverlay(app: Awaited<ReturnType<typeof setup>>['app'], page: import('@playwright/test').Page, clipId: string, file: string) {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
    const context = canvas.getContext('2d')!, stream = canvas.captureStream(20), recorder = new MediaRecorder(stream), chunks: Blob[] = [];
    const timer = setInterval(() => { context.fillStyle = '#ffe000';context.fillRect(0, 0, 160, 90); }, 40);
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.start();await new Promise(resolve => setTimeout(resolve, 1500));recorder.stop();
    await new Promise<void>(resolve => { recorder.onstop = () => resolve(); });clearInterval(timer);stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())].map(value => String.fromCharCode(value)).join('');
  });
  await writeFile(file, Buffer.from(base64, 'binary'));
  await openRecorder(page, clipId);
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '视频', exact: true }).click();
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, file);
  await page.getByRole('button', { name: '导入视频元素', exact: true }).click();
  await expect(page.getByLabel('视频叠加图层', { exact: true })).toContainText('overlay.webm');
}

test('live canvas composes active layers and direct handles move, resize and rotate with cancel and undo', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-live-preview-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });

    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    // Adding a layer opens its inspector, where the same timing fields live.
    const inspector = page.getByLabel('属性面板', { exact: true });
    await inspector.getByRole('tablist', { name: '文字属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    await inspector.getByLabel('图层出现时间（秒）', { exact: true }).fill('1');
    await inspector.getByLabel('图层消失时间（秒）', { exact: true }).fill('2');

    await rail.getByRole('button', { name: '更多', exact: true }).click();
    await seek(page, '0.5');
    await expect.poll(async () => {
      const [red, green, blue] = await canvasPixel(page, 160, 153);
      return red > 250 && green < 5 && blue < 5;
    }).toBe(true);
    await seek(page, '1.5');
    await expect.poll(async () => {
      const [red, green, blue] = await canvasPixel(page, 160, 153);
      return Math.abs(red - 255) + green + blue > 30;
    }).toBe(true);

    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    const canvas = page.getByLabel('实时合成预览', { exact: true });
    const selection = page.getByLabel('元素画布选择框', { exact: true });
    await expect(canvas).toBeVisible();
    await expect(selection).toBeVisible();
    const canvasBox = await canvas.boundingBox(), selectionBox = await selection.boundingBox();
    if (!canvasBox || !selectionBox) throw new Error('Live canvas selection unavailable');
    const center = { x: canvasBox.x + canvasBox.width * 0.5, y: canvasBox.y + canvasBox.height * 0.5 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + canvasBox.width * 0.2, center.y + canvasBox.height * 0.1, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByLabel('图层中心 X（%）', { exact: true })).toHaveValue('70');
    await expect(page.getByLabel('图层中心 Y（%）', { exact: true })).toHaveValue('60');

    const resize = page.getByLabel('元素 1 右下角调整大小', { exact: true });
    const resizeBox = await resize.boundingBox();
    if (!resizeBox) throw new Error('Element resize handle unavailable');
    await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(resizeBox.x + canvasBox.width * 0.12, resizeBox.y + canvasBox.height * 0.1, { steps: 5 });
    await page.mouse.up();
    const width = Number(await page.getByLabel('图层宽度（%）', { exact: true }).inputValue());
    const height = Number(await page.getByLabel('图层高度（%）', { exact: true }).inputValue());
    expect(width).toBeGreaterThan(20);
    expect(height).toBeGreaterThan(20);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-live-canvas-v15.png` });

    const rotationBefore = await page.getByLabel('图层旋转角度', { exact: true }).inputValue();
    const rotate = page.getByLabel('旋转元素 1', { exact: true });
    const rotateBox = await rotate.boundingBox();
    if (!rotateBox) throw new Error('Element rotation handle unavailable');
    await page.mouse.move(rotateBox.x + rotateBox.width / 2, rotateBox.y + rotateBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rotateBox.x + 80, rotateBox.y + 60, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.getByLabel('图层旋转角度', { exact: true })).toHaveValue(rotationBefore);

    await page.locator('.studio-header-actions').getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(page.getByLabel('图层宽度（%）', { exact: true })).toHaveValue('20');
    await page.locator('.studio-header-actions').getByRole('button', { name: '重做编辑', exact: true }).click();
    await expect(page.getByLabel('图层宽度（%）', { exact: true })).not.toHaveValue('20');

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline?.elements?.[0]) throw new Error('Direct layer edit did not save');
    expect(saved.value.edit.timeline.elements[0].x).toBeGreaterThan(0.7);
    expect(saved.value.edit.timeline.elements[0].y).toBeGreaterThan(0.6);
    expect(saved.value.edit.timeline.elements[0].width).toBeGreaterThan(0.2);

    const mp4 = join(output, 'live-preview.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const pixel = (await decodedRecordingPixels(page, mp4, 0.5, [[224, 108]]))[0];
    expect(pixel[0]).toBeGreaterThan(150);
    expect(pixel[1]).toBeLessThan(160);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('an inserted video overlay is draggable and resizable on the live canvas', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-overlay-canvas-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await importYellowOverlay(app, page, clip.id, join(output, 'overlay.webm'));

    const frame = await page.getByLabel('实时合成预览', { exact: true }).boundingBox();
    if (!frame) throw new Error('Live canvas unavailable');
    const center = { x: frame.x + frame.width * 0.5, y: frame.y + frame.height * 0.5 };
    await page.mouse.click(center.x, center.y);
    await expect(page.getByLabel('视频画布选择框', { exact: true })).toBeVisible();
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + frame.width * 0.2, center.y + frame.height * 0.1, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByLabel('图层中心 X（%）', { exact: true })).toHaveValue('70');
    await expect(page.getByLabel('图层中心 Y（%）', { exact: true })).toHaveValue('60');

    const corner = await page.getByLabel('视频 1 右下角调整大小', { exact: true }).boundingBox();
    if (!corner) throw new Error('Video overlay resize handle unavailable');
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x + frame.width * 0.08, corner.y + frame.height * 0.08, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByLabel('图层中心 X（%）', { exact: true })).not.toHaveValue('70');

    const canvas = page.getByLabel('实时合成预览', { exact: true });
    // The source contains only red, green and blue. Yellow pixels uniquely identify the overlay.
    const yellowPixels = () => canvas.evaluate(target => {
      const element = target as HTMLCanvasElement, context = element.getContext('2d')!;
      const bytes = context.getImageData(0, 0, element.width, element.height).data;
      let count = 0;
      for (let offset = 0; offset < bytes.length; offset += 4) if (bytes[offset] > 200 && bytes[offset + 1] > 150 && bytes[offset + 2] < 90) count++;
      return count;
    });
    const selection = page.getByLabel('视频画布选择框', { exact: true });
    expect(await yellowPixels()).toBeGreaterThan(0);
    const overlayOnCanvas = await selection.boundingBox();
    if (!overlayOnCanvas) throw new Error('Video overlay selection box unavailable');

    await page.getByRole('button', { name: '隐藏视频轨', exact: true }).click();
    await expect.poll(yellowPixels).toBe(0);
    await expect(selection).toBeHidden();
    await page.getByRole('button', { name: '显示视频轨', exact: true }).click();
    await expect.poll(yellowPixels).toBeGreaterThan(0);

    await page.getByRole('button', { name: '锁定视频轨', exact: true }).click();
    await expect.poll(yellowPixels).toBeGreaterThan(0);
    await expect(selection).toBeHidden();
    await page.mouse.click(overlayOnCanvas.x + overlayOnCanvas.width / 2, overlayOnCanvas.y + overlayOnCanvas.height / 2);
    await expect(selection).toBeHidden();
    await expect(page.getByRole('button', { name: '静音视频轨', exact: true })).toBeDisabled();

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline?.videoOverlays?.[0]) throw new Error('Canvas overlay edit did not save');
    expect(saved.value.edit.timeline.videoOverlays[0].x).toBeGreaterThan(0.7);
    expect(saved.value.edit.timeline.videoOverlays[0].width).toBeGreaterThan(0.4);
    expect(saved.value.edit.timeline.videoTrack).toEqual({ locked: true, hidden: false });
    expect(saved.value.version).toBe(34);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-video-overlay-canvas.png` });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('an inserted video lane clip moves and trims on the timeline', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-overlay-lane-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await importYellowOverlay(app, page, clip.id, join(output, 'overlay.webm'));
    const lane = page.locator('.studio-video-overlay-track'), part = page.locator('.studio-video-overlay-clip');
    await expect(part).toHaveCount(1);
    const laneBox = await lane.boundingBox(), partBox = await part.boundingBox();
    if (!laneBox || !partBox) throw new Error('Inserted video lane unavailable');
    await page.getByLabel('视频叠加图层', { exact: true }).getByRole('button', { name: '1. overlay.webm', exact: true }).click();
    const properties = page.getByLabel('属性面板', { exact: true });
    await properties.getByRole('tablist', { name: '视频片段属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    const appear = properties.getByLabel('图层出现时间（秒）', { exact: true });
    const vanish = properties.getByLabel('图层消失时间（秒）', { exact: true });
    await expect(appear).toHaveValue('0.000');

    await page.mouse.move(partBox.x + partBox.width / 2, partBox.y + partBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(partBox.x + partBox.width / 2 + laneBox.width * 0.2, partBox.y + partBox.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Number(await appear.inputValue())).toBeGreaterThan(0);
    await expect(page.getByLabel('视频画布选择框', { exact: true })).toBeVisible();

    const beforeTrim = Number(await vanish.inputValue());
    const handle = await page.getByLabel('视频图层 1 终点手柄', { exact: true }).boundingBox();
    if (!handle) throw new Error('Inserted video trim handle unavailable');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - laneBox.width * 0.15, handle.y + handle.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Number(await vanish.inputValue())).toBeLessThan(beforeTrim);
    const appearText = await appear.inputValue(), vanishText = await vanish.inputValue();

    await page.getByRole('button', { name: '锁定视频轨', exact: true }).click();
    const locked = await part.boundingBox();
    if (!locked) throw new Error('Inserted video lane clip disappeared');
    await page.mouse.move(locked.x + locked.width / 2, locked.y + locked.height / 2);
    await page.mouse.down();
    await page.mouse.move(locked.x + locked.width / 2 + laneBox.width * 0.2, locked.y + locked.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(appear).toHaveValue(appearText);
    await expect(vanish).toHaveValue(vanishText);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline?.videoOverlays?.[0]) throw new Error('Lane edit did not save');
    expect(saved.value.edit.timeline.videoOverlays[0].start).toBe(Math.round(Number(appearText) * 1000));
    expect(saved.value.edit.timeline.videoOverlays[0].end).toBe(Math.round(Number(vanishText) * 1000));
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-video-overlay-lane.png` });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('overlapping inserted videos occupy separate lanes and re-pack once they clear', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-overlay-lanes-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await importYellowOverlay(app, page, clip.id, join(output, 'overlay.webm'));
    await page.getByRole('button', { name: '导入视频元素', exact: true }).click();
    const lanes = page.locator('.studio-video-overlay-track');
    await expect(lanes).toHaveCount(2);
    await expect(lanes.nth(0).locator('.studio-video-overlay-clip')).toHaveCount(1);
    await expect(lanes.nth(1).locator('.studio-video-overlay-clip')).toHaveCount(1);
    await expect(page.getByLabel('视频剪辑栏', { exact: true })).toHaveCount(1);
    await expect(page.getByLabel('视频剪辑栏 2', { exact: true })).toHaveCount(1);
    await expect(page.locator('.studio-lane-label').filter({ hasText: '叠加' })).toHaveText('叠加2');
    const first = await lanes.nth(0).boundingBox(), second = await lanes.nth(1).boundingBox();
    if (!first || !second) throw new Error('Inserted video lanes unavailable');
    expect(second.y).toBeGreaterThan(first.y);

    // Adjacent clips share a lane. Overlapping them again splits the lane.
    const rows = page.getByLabel('视频叠加图层', { exact: true });
    const properties = page.getByLabel('属性面板', { exact: true });
    await rows.getByRole('button', { name: '1. overlay.webm', exact: true }).click();
    await properties.getByRole('tablist', { name: '视频片段属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    const vanish = properties.getByLabel('图层消失时间（秒）', { exact: true });
    const appear = properties.getByLabel('图层出现时间（秒）', { exact: true });
    const middle = (Number(await vanish.inputValue()) / 2).toFixed(3);
    await vanish.fill(middle);
    await rows.getByRole('button', { name: '2. overlay.webm', exact: true }).click();
    await appear.fill(middle);
    await expect(lanes).toHaveCount(1);
    await expect(lanes.nth(0).locator('.studio-video-overlay-clip')).toHaveCount(2);
    await appear.fill('0.100');
    await expect(lanes).toHaveCount(2);
    const lastVanish = await vanish.inputValue();

    // Reject moves into occupied time ranges. Allow moves into free ranges and preserve empty lanes.
    const laneField = page.getByLabel('视频叠加 2 轨道', { exact: true });
    await expect(laneField).toHaveValue('2');
    await laneField.fill('1');
    await expect(page.getByRole('alert').filter({ hasText: '该轨道这个时间段已有视频' })).toBeVisible();
    await expect(lanes).toHaveCount(2);
    await laneField.fill('3');
    await expect(lanes).toHaveCount(3);
    await expect(lanes.nth(1).locator('.studio-video-overlay-clip')).toHaveCount(0);
    await expect(lanes.nth(2).locator('.studio-video-overlay-clip')).toHaveCount(1);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline?.videoOverlays?.[1]) throw new Error('Lane repack did not save');
    expect(saved.value.edit.timeline.videoOverlays.map(layer => [layer.start, layer.end]))
      .toEqual([[0, Math.round(Number(middle) * 1000)], [100, Math.round(Number(lastVanish) * 1000)]]);
    expect(saved.value.edit.timeline.videoOverlays.map(layer => layer.lane)).toEqual([undefined, 2]);
    expect(saved.value.version).toBe(35);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-video-overlay-lanes.png` });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('the next inserted video lands on the playhead instead of the start', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-overlay-playhead-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await importYellowOverlay(app, page, clip.id, join(output, 'overlay.webm'));
    const ruler = page.getByRole('slider', { name: '时间线标尺', exact: true }), box = await ruler.boundingBox();
    if (!box) throw new Error('Timeline ruler unavailable');
    const total = Number(await ruler.getAttribute('aria-valuemax')) / 1000;
    await ruler.click({ position: { x: box.width * .9, y: box.height / 2 } });
    await page.getByRole('button', { name: '导入视频元素', exact: true }).click();
    const rows = page.getByLabel('视频叠加图层', { exact: true });
    const properties = page.getByLabel('属性面板', { exact: true });
    await rows.getByRole('button', { name: '1. overlay.webm', exact: true }).click();
    await properties.getByRole('tablist', { name: '视频片段属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    const first = Number(await properties.getByLabel('图层出现时间（秒）', { exact: true }).inputValue());
    await rows.getByRole('button', { name: '2. overlay.webm', exact: true }).click();
    const appear = properties.getByLabel('图层出现时间（秒）', { exact: true });
    const vanish = properties.getByLabel('图层消失时间（秒）', { exact: true });
    const start = Number(await appear.inputValue());
    expect(first).toBe(0);
    expect(start).toBeGreaterThan(total * .4);
    expect(start).toBeLessThan(Number(await vanish.inputValue()));
    expect(Number(await vanish.inputValue())).toBeLessThanOrEqual(total);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-video-overlay-playhead.png` });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('caption selection follows its alignment and shared subtitle colours apply immediately', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加正文文字', exact: true }).click();
    const inspector = page.getByLabel('属性面板', { exact: true });
    await inspector.getByLabel('图层对齐', { exact: true }).selectOption('right');
    const canvas = page.getByLabel('实时合成预览', { exact: true });
    const selection = page.getByLabel('文字画布选择框', { exact: true });
    await expect(selection).toBeVisible();
    // A right-aligned caption keeps its right edge on the anchor, so the box must hug that edge too.
    await expect.poll(async () => {
      const frame = await canvas.boundingBox(), box = await selection.boundingBox();
      if (!frame || !box) return Number.NaN;
      return Math.abs(box.x + box.width - (frame.x + frame.width * 0.5));
    }).toBeLessThan(3);

    await rail.getByRole('button', { name: '字幕', description: 'SRT/VTT 字幕' }).click();
    const captions = page.getByLabel('字幕图层', { exact: true });
    await captions.getByLabel('字幕文字颜色', { exact: true }).fill('#00ffff');
    await expect.poll(async () => canvas.evaluate(canvasElement => {
      const context = (canvasElement as HTMLCanvasElement).getContext('2d')!;
      const data = context.getImageData(0, 0, (canvasElement as HTMLCanvasElement).width, (canvasElement as HTMLCanvasElement).height).data;
      let cyan = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 80 && data[i + 1] > 180 && data[i + 2] > 180) cyan++;
      return cyan;
    })).toBeGreaterThan(50);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-caption-alignment.png` });
  } finally { await finish(app, root); }
});
