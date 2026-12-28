import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

// The zoom rail tab is the panel recording edits live in: one card per range, quick
// magnitudes, and the auto-follow / manual-centre split. These specs pin the interaction contract.
async function openZoomPanel(page: Page, clipId: string) {
  await openRecorder(page, clipId);
  const rail = page.getByRole('navigation', { name: '编辑工具' });
  await rail.getByRole('button', { name: '背景', exact: true }).click();
  await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
  await rail.getByRole('button', { name: '缩放', exact: true }).click();
}

test('the zoom rail tab edits ranges and a second add places itself after the first instead of colliding', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true });
    await openZoomPanel(page, clip.id);
    await expect(page.getByLabel('可编辑缩放区间', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();
    await expect(page.getByLabel('缩放 1 起点（秒）', { exact: true })).toHaveValue('0');
    await expect(page.getByLabel('缩放 1 终点（秒）', { exact: true })).toHaveValue('1');
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();
    await expect(page.getByLabel('缩放 2 起点（秒）', { exact: true })).toHaveValue('1');
    await expect(page.getByLabel('缩放 2 终点（秒）', { exact: true })).toHaveValue('2');
    await expect(page.getByRole('alert')).toHaveCount(0);
    const pickFirst = page.getByRole('button', { name: /^区间 1 · / }), pickSecond = page.getByRole('button', { name: /^区间 2 · / });
    await pickFirst.click();
    await page.getByRole('button', { name: '缩放到 3×', exact: true }).click();
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('3');
    await page.getByRole('button', { name: '快速 150 ms', exact: true }).click();
    await expect(page.getByLabel('缩放 1 进出动画（毫秒）', { exact: true })).toHaveValue('150');
    await expect(pickFirst).toHaveAttribute('aria-pressed', 'true');
    await pickSecond.click();
    await expect(pickSecond).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('缩放 2 进出动画（毫秒）', { exact: true })).toHaveValue('300');
    const applyRamp = page.getByRole('button', { name: '进出动画应用到全部区间', exact: true });
    await expect(applyRamp).toBeEnabled();
    await applyRamp.click();
    await pickFirst.click();
    await expect(page.getByLabel('缩放 1 进出动画（毫秒）', { exact: true })).toHaveValue('300');
    await page.getByLabel('缩放 1 启用', { exact: true }).uncheck();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    const zooms = saved.ok && saved.value?.edit?.timeline?.composition?.zooms;
    expect(zooms).toHaveLength(2);
    expect(zooms?.[0]).toMatchObject({ start: 0, end: 1000, scale: 3, enabled: false });
    expect(zooms?.[1]).toMatchObject({ start: 1000, end: 2000, scale: 2, enabled: true });
  } finally { await finish(app, root); }
});

test('auto follow reveals the smoothing controls and manual keeps the centre inside the visible crop', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true, spatial: true });
    await openZoomPanel(page, clip.id);
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();
    await expect(page.getByLabel('缩放 1 中心选取', { exact: true })).toBeVisible();
    await expect(page.getByLabel('缩放 1 跟随速度', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '缩放 1 跟随光标', exact: true }).click();
    await expect(page.getByRole('button', { name: '缩放 1 跟随光标', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('缩放 1 中心选取', { exact: true })).toHaveCount(0);
    await page.getByLabel('缩放 1 跟随速度', { exact: true }).fill('0.9');
    await page.getByLabel('缩放 1 焦点边界', { exact: true }).fill('0.7');
    await expect(page.getByRole('button', { name: '进出动画应用到全部区间', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '缩放 1 手动中心', exact: true }).click();
    await expect(page.getByLabel('缩放 1 中心选取', { exact: true })).toBeVisible();
    await page.getByLabel('缩放 1 倍率', { exact: true }).fill('4');
    await page.getByLabel('缩放 1 中心 X（%）', { exact: true }).fill('95');
    await expect(page.getByLabel('缩放 1 中心 X（%）', { exact: true })).toHaveValue('88');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit?.timeline?.composition?.zooms?.[0]).toMatchObject({ follow: false, followSpeed: 0.9, focusMargin: 0.7, scale: 4, x: 0.875 });
  } finally { await finish(app, root); }
});

test('a disabled range keeps its card and controls but drops out of the saved render path', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true });
    await openZoomPanel(page, clip.id);
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();
    await page.getByRole('button', { name: '平衡 350 ms', exact: true }).click();
    await expect(page.getByLabel('缩放 1 进出动画（毫秒）', { exact: true })).toHaveValue('350');
    await page.getByLabel('缩放 1 启用', { exact: true }).uncheck();
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit?.timeline?.composition?.zooms?.[0]?.enabled).toBe(false);
  } finally { await finish(app, root); }
});
