import { test, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test.skip(true, '工作室画面属性面板已移除（2026-11-01 决策：整 spec 先跳过）');

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}
async function livePixels(page: Page, points: number[][]) {
  return page.getByLabel('实时合成预览', { exact: true }).evaluate((canvas, points) => {
    const context = (canvas as HTMLCanvasElement).getContext('2d')!;
    return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
  }, points);
}
const peak = (pixel: number[]) => Math.max(pixel[0]!, pixel[1]!, pixel[2]!);
const isRed = (pixel: number[]) => pixel[0]! > 170 && pixel[1]! < 80 && pixel[2]! < 80;
const isWhite = (pixel: number[]) => pixel[0]! > 200 && pixel[1]! > 200 && pixel[2]! > 200;
const isGreen = (pixel: number[]) => pixel[1]! > 150 && pixel[0]! < 90 && pixel[2]! < 90;

async function openSource(page: Page, spatial = false) {
  const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial });
  await openRecorder(page, clip.id);
  await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
  const panel = page.getByLabel('属性面板', { exact: true });
  const tabs = panel.getByRole('tablist', { name: '主轨视频属性' });
  await tabs.getByRole('tab', { name: '时间', exact: true }).click();
  await panel.getByLabel('时间线播放头（秒）', { exact: true }).fill('0.4');
  await tabs.getByRole('tab', { name: '画面', exact: true }).click();
  return { clip, panel, tabs, pictureTabs: panel.getByRole('tablist', { name: '主轨画面效果' }) };
}

test('picture position, mask and chroma key reach the same live and exported pixels', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-picture-'));
  try {
    const { clip, panel, pictureTabs } = await openSource(page);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-picture-basic.png` });
    await expect.poll(async () => peak((await livePixels(page, [[160, 90]]))[0]!)).toBeGreaterThan(170);

    await setInput(panel.getByLabel('位置 X', { exact: true }), '25');
    await setInput(panel.getByLabel('缩放', { exact: true }), '50');
    await expect(panel.getByRole('status').filter({ hasText: '画面变换' })).toContainText('X 25%');
    await expect.poll(async () => peak((await livePixels(page, [[230, 90]]))[0]!)).toBeGreaterThan(170);
    await expect.poll(async () => peak((await livePixels(page, [[120, 90]]))[0]!)).toBeLessThan(40);
    const moved = join(output, 'moved.mp4');
    await exportMp4(app, page, moved);
    const [outRight, outLeft] = await decodedRecordingPixels(page, moved, 0.4, [[230, 90], [120, 90]]);
    expect(isRed(outRight!)).toBe(true);
    expect(peak(outLeft!)).toBeLessThan(40);

    await pictureTabs.getByRole('tab', { name: '蒙版', exact: true }).click();
    await expect(pictureTabs.getByRole('tab', { name: '蒙版', exact: true })).toHaveAttribute('aria-selected', 'true');
    await panel.getByRole('button', { name: '添加蒙版', exact: true }).click();
    await panel.getByRole('button', { name: '矩形', exact: true }).click();
    for (const [label, value] of [['蒙版宽度', '60'], ['蒙版高度', '60'], ['蒙版羽化', '0']] as const)
      await setInput(panel.getByLabel(label, { exact: true }), value);
    await expect.poll(async () => peak((await livePixels(page, [[200, 90]]))[0]!)).toBeGreaterThan(170);
    await expect.poll(async () => peak((await livePixels(page, [[300, 90]]))[0]!)).toBeLessThan(40);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-picture-mask.png` });
    const masked = join(output, 'masked.mp4');
    await exportMp4(app, page, masked);
    const [inside, outside] = await decodedRecordingPixels(page, masked, 0.4, [[200, 90], [300, 90]]);
    expect(isRed(inside!)).toBe(true);
    expect(peak(outside!)).toBeLessThan(40);

    await panel.getByRole('button', { name: '移除蒙版', exact: true }).click();
    await pictureTabs.getByRole('tab', { name: '抠像', exact: true }).click();
    await panel.getByRole('button', { name: '启用色度抠图', exact: true }).click();
    await panel.getByLabel('抠图颜色', { exact: true }).fill('#ff0000');
    await expect(panel.getByRole('status').filter({ hasText: '抠图：' })).toContainText('#FF0000');
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-picture-keying.png` });
    await expect.poll(async () => peak((await livePixels(page, [[230, 90]]))[0]!)).toBeLessThan(40);
    const keyed = join(output, 'keyed.mp4');
    await exportMp4(app, page, keyed);
    const [removed] = await decodedRecordingPixels(page, keyed, 0.4, [[230, 90]]);
    expect(peak(removed!)).toBeLessThan(40);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline) throw new Error('Picture project did not save');
    expect(saved.value.version).toBe(36);
    expect(saved.value.edit.timeline.picture).toEqual({
      transform: { x: 25, y: 0, scale: 50, rotation: 0 },
      keying: { color: '#ff0000', similarity: 30, smoothness: 20 },
    });
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('picture masks combine with the composition background in preview and MP4', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-picture-composition-'));
  try {
    await openSource(page, true);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('320');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await setInput(background.getByLabel('背景颜色', { exact: true }), '#00ff00');
    await setInput(background.getByLabel('画面留白', { exact: true }), '0');
    await setInput(background.getByLabel('画面圆角', { exact: true }), '12');

    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '主轨视频属性' }).getByRole('tab', { name: '画面', exact: true }).click();
    await panel.getByRole('tablist', { name: '主轨画面效果' }).getByRole('tab', { name: '蒙版', exact: true }).click();
    await panel.getByRole('button', { name: '添加蒙版', exact: true }).click();
    await panel.getByRole('button', { name: '矩形', exact: true }).click();
    for (const [label, value] of [['蒙版宽度', '60'], ['蒙版高度', '60'], ['蒙版羽化', '0']] as const)
      await setInput(panel.getByLabel(label, { exact: true }), value);
    await expect.poll(async () => (await livePixels(page, [[160, 20]]))[0]![3]!).toBeLessThan(40);
    await expect.poll(async () => peak((await livePixels(page, [[160, 90]]))[0]!)).toBeLessThan(70);
    await expect.poll(async () => isWhite((await livePixels(page, [[80, 60]]))[0]!)).toBe(true);

    const file = join(output, 'composed.mp4');
    await exportMp4(app, page, file);
    const [outside, inside, square, corner] = await decodedRecordingPixels(page, file, 0.4, [[160, 20], [160, 90], [80, 60], [2, 2]]);
    expect(isGreen(outside!)).toBe(true);
    expect(peak(inside!)).toBeLessThan(70);
    expect(isWhite(square!)).toBe(true);
    expect(isGreen(corner!)).toBe(true);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('picture rotation and whitening turn the same way in the live canvas and the MP4', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-beauty-'));
  try {
    const { panel, pictureTabs } = await openSource(page, true);
    await expect.poll(async () => isWhite((await livePixels(page, [[80, 60]]))[0]!)).toBe(true);
    await expect.poll(async () => peak((await livePixels(page, [[150, 150]]))[0]!)).toBeLessThan(70);

    await setInput(panel.getByLabel('角度', { exact: true }), '90');
    await expect.poll(async () => isWhite((await livePixels(page, [[190, 10]]))[0]!)).toBe(true);
    await expect.poll(async () => peak((await livePixels(page, [[80, 60]]))[0]!)).toBeLessThan(70);
    const turned = join(output, 'turned.mp4');
    await exportMp4(app, page, turned);
    const [turnedIn, turnedOut] = await decodedRecordingPixels(page, turned, 0.4, [[190, 10], [80, 60]]);
    expect(isWhite(turnedIn!)).toBe(true);
    expect(peak(turnedOut!)).toBeLessThan(70);

    await setInput(panel.getByLabel('角度', { exact: true }), '0');
    await pictureTabs.getByRole('tab', { name: '美颜', exact: true }).click();
    await expect(pictureTabs.getByRole('tab', { name: '美颜', exact: true })).toHaveAttribute('aria-selected', 'true');
    await setInput(panel.getByLabel('美白', { exact: true }), '100');
    await expect(panel.getByRole('status').filter({ hasText: '美颜：' })).toContainText('美白 100');
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-picture-beauty.png` });
    await expect.poll(async () => peak((await livePixels(page, [[150, 150]]))[0]!)).toBeGreaterThan(36);
    const bright = join(output, 'bright.mp4');
    await exportMp4(app, page, bright);
    const [preview] = await livePixels(page, [[150, 150]]);
    const [exported] = await decodedRecordingPixels(page, bright, 0.4, [[150, 150]]);
    expect(peak(exported!)).toBeGreaterThan(36);
    expect(Math.abs(peak(preview!) - peak(exported!))).toBeLessThan(10);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
