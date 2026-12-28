import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

// The lane lays ranges out on the output clock and edits them by pointer, so the ruler, the panel and
// the render all read the same numbers. These specs cover the keyboard path and a real drag.
test('the zoom lane appears with the screen source and Z adds ranges the panel already selects', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true });
    await openRecorder(page, clip.id);
    await expect(page.getByLabel('缩放轨道', { exact: true })).toHaveCount(0);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    const lane = page.getByLabel('缩放轨道', { exact: true });
    await expect(lane.getByText('点击空白处或按 Z 添加缩放区间')).toBeVisible();
    await lane.focus();
    await page.keyboard.press('z');
    await expect(lane.getByRole('button', { name: '缩放区间 1', exact: true })).toHaveCount(1);
    await expect(page.getByLabel('缩放 1 起点（秒）', { exact: true })).toHaveValue('0');
    await expect(page.getByRole('button', { name: '选中缩放区间 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await lane.focus();
    await page.keyboard.press('z');
    await expect(lane.getByRole('button', { name: '缩放区间 2', exact: true })).toHaveCount(1);
    await lane.focus();
    await page.keyboard.press('Delete');
    await expect(lane.getByRole('button', { name: '缩放区间 2', exact: true })).toHaveCount(0);
    await expect(lane.getByRole('button', { name: '缩放区间 1', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit?.timeline?.composition?.zooms).toHaveLength(1);
  } finally { await finish(app, root); }
});

test('dragging a lane clip moves the range without changing its length, and clicking selects it', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    const lane = page.getByLabel('缩放轨道', { exact: true });
    await lane.focus();
    await page.keyboard.press('z');
    const range = lane.getByRole('button', { name: '缩放区间 1', exact: true });
    const laneBox = await lane.boundingBox();
    const before = await range.boundingBox();
    expect(laneBox && before).toBeTruthy();
    await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
    await page.mouse.down();
    await page.mouse.move(before!.x + before!.width / 2 + laneBox!.width * 0.25, before!.y + before!.height / 2, { steps: 6 });
    await page.mouse.up();
    const after = await range.boundingBox();
    expect(after!.x).toBeGreaterThan(before!.x + laneBox!.width * 0.15);
    expect(Math.abs(after!.width - before!.width)).toBeLessThanOrEqual(2);
    const start = Number(await page.getByLabel('缩放 1 起点（秒）', { exact: true }).inputValue());
    const end = Number(await page.getByLabel('缩放 1 终点（秒）', { exact: true }).inputValue());
    expect(start).toBeGreaterThan(0.2);
    expect(end - start).toBeCloseTo(1, 2);
    await expect(page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '缩放', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // An edge handle drags only its own edge; the far edge and the length follow.
    await page.getByLabel('缩放区间 1 终点手柄', { exact: true }).hover();
    const handle = await page.getByLabel('缩放区间 1 终点手柄', { exact: true }).boundingBox();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle!.x + handle!.width / 2 + laneBox!.width * 0.2, handle!.y + handle!.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(Number(await page.getByLabel('缩放 1 起点（秒）', { exact: true }).inputValue())).toBeCloseTo(start, 2);
    expect(Number(await page.getByLabel('缩放 1 终点（秒）', { exact: true }).inputValue())).toBeGreaterThan(end + 0.2);
  } finally { await finish(app, root); }
});
