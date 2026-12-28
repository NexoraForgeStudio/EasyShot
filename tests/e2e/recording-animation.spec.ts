import { test, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test.skip(true, '工作室元素/文字入场动画面板已移除（2026-11-01 决策：整 spec 先跳过）');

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

test('an element slides on the output clock, holds at its final position and saves as v23', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-animation-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', description: '形状、Emoji 与本地图片' }).click();
    const library = page.getByLabel('元素图层', { exact: true });
    await library.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '动画', exact: true }).click();
    await panel.getByLabel('入场动画', { exact: true }).selectOption('left');
    await setInput(panel.getByLabel('动画时长（毫秒）', { exact: true }), '500');
    await expect(panel.getByLabel('入场动画', { exact: true })).toHaveValue('left');
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await panel.getByLabel('图层动画', { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'layer-animation.png'), fullPage: true });
    }

    const exported = join(output, 'animated.mp4');
    await exportMp4(app, page, exported);
    const entering = await decodedRecordingPixels(page, exported, 0.1, [[160, 90]]);
    expect(entering[0][0]).toBeGreaterThan(200);
    expect(entering[0][1]).toBeLessThan(60);
    const settled = await decodedRecordingPixels(page, exported, 0.6, [[160, 90]]);
    expect(settled[0][0]).toBeGreaterThan(170);
    expect(settled[0][1]).toBeGreaterThan(60);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(23);
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0].animation).toEqual({ enter: 'left', exit: 'none', duration: 500 });
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('a pure fade preserves the final position and saves as project v25', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-fade-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', description: '形状、Emoji 与本地图片' }).click();
    const library = page.getByLabel('元素图层', { exact: true });
    await library.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '动画', exact: true }).click();
    await panel.getByRole('button', { name: '淡入', exact: true }).click();
    await expect(panel.getByRole('button', { name: '淡入', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await setInput(panel.getByLabel('动画时长（毫秒）', { exact: true }), '500');
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await panel.getByLabel('图层动画', { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'layer-fade.png'), fullPage: true });
    }

    const exported = join(output, 'faded.mp4');
    await exportMp4(app, page, exported);
    const entering = await decodedRecordingPixels(page, exported, 0.1, [[160, 90]]);
    expect(entering[0][0]).toBeGreaterThan(200);
    expect(entering[0][1]).toBeLessThan(90);
    const settled = await decodedRecordingPixels(page, exported, 0.6, [[160, 90]]);
    expect(settled[0][0]).toBeGreaterThan(200);
    expect(settled[0][1]).toBeGreaterThan(90);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(25);
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0].animation).toEqual({
      enter: 'none', exit: 'none', duration: 500, fadeIn: true,
    });
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('Zoom Out and Circle reveal advance from a smaller/clipped shape to the final rectangle', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-effects-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', description: '形状、Emoji 与本地图片' }).click();
    const library = page.getByLabel('元素图层', { exact: true });
    await library.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '动画', exact: true }).click();
    await panel.getByLabel('入场特效', { exact: true }).selectOption('zoom-out');
    await setInput(panel.getByLabel('动画时长（毫秒）', { exact: true }), '500');
    await expect(panel.getByLabel('动画时长（毫秒）', { exact: true })).toHaveValue('500');
    const zoom = join(output, 'zoom.mp4');
    await exportMp4(app, page, zoom);
    const zoomEarly = await decodedRecordingPixels(page, zoom, 0.1, [[130, 74]]);
    expect(zoomEarly[0][1]).toBeLessThan(60);
    const zoomFinal = await decodedRecordingPixels(page, zoom, 0.7, [[130, 74]]);
    expect(zoomFinal[0][1]).toBeGreaterThan(60);

    await panel.getByLabel('入场特效', { exact: true }).selectOption('circle');
    const circle = join(output, 'circle.mp4');
    await exportMp4(app, page, circle);
    const circleEarly = await decodedRecordingPixels(page, circle, 0.1, [[130, 74]]);
    expect(circleEarly[0][1]).toBeLessThan(60);
    const circleFinal = await decodedRecordingPixels(page, circle, 0.7, [[130, 74]]);
    expect(circleFinal[0][1]).toBeGreaterThan(60);

    await panel.getByLabel('入场特效', { exact: true }).selectOption('none');
    await panel.getByLabel('出场特效', { exact: true }).selectOption('circle');
    await setInput(panel.getByLabel('动画时长（毫秒）', { exact: true }), '500');
    await expect(panel.getByLabel('动画时长（毫秒）', { exact: true })).toHaveValue('500');
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await panel.getByLabel('图层动画', { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'advanced-animation.png'), fullPage: true });
    }
    const circleOut = join(output, 'circle-out.mp4');
    await exportMp4(app, page, circleOut);
    const beforeExit = await decodedRecordingPixels(page, circleOut, 0.7, [[130, 74]]);
    expect(beforeExit[0][1]).toBeGreaterThan(60);
    const exiting = await decodedRecordingPixels(page, circleOut, clip.durationMs / 1000 - 0.2, [[130, 74]]);
    expect(exiting[0][1]).toBeLessThan(60);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(26);
    expect(saved.ok && saved.value?.edit.timeline?.elements?.[0].animation).toMatchObject({
      enter: 'none', exit: 'none', duration: 500, exitEffect: 'circle',
    });
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('Blur, Zoom In and Soft Reveal each become fully opaque at the final rectangle edge', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-more-effects-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '元素', description: '形状、Emoji 与本地图片' }).click();
    const library = page.getByLabel('元素图层', { exact: true });
    await library.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    const panel = page.getByLabel('属性面板', { exact: true });
    await panel.getByRole('tablist', { name: '图片/元素属性' }).getByRole('tab', { name: '动画', exact: true }).click();
    await setInput(panel.getByLabel('动画时长（毫秒）', { exact: true }), '500');
    for (const effect of ['blur', 'zoom-in', 'soft-reveal'] as const) {
      await panel.getByLabel('入场特效', { exact: true }).selectOption(effect);
      const file = join(output, `${effect}.mp4`);
      await exportMp4(app, page, file);
      const early = (await decodedRecordingPixels(page, file, 0.1, [[130, 74]]))[0];
      const final = (await decodedRecordingPixels(page, file, 0.7, [[130, 74]]))[0];
      expect(early[1], `${effect} begins below the final edge coverage`).toBeLessThan(55);
      expect(final[1], `${effect} reaches the full rectangle edge`).toBeGreaterThan(60);
    }
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
