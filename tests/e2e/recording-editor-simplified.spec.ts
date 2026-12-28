import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室简版编辑器已移除（2026-11-01 决策：整 spec 先跳过）');

test('the editor keeps only global tools, hides routine help copy and preserves object properties', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);

    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await expect(rail.getByRole('button')).toHaveCount(11);
    await expect(rail.getByRole('button')).toHaveText(['素材', '视频', '图片', '文字', '字幕', '元素', '音频', '旁白', '画布', '导出', '更多']);
    for (const name of ['变换', '调色', '速度', '时间', '光标']) await expect(rail.getByRole('button', { name, exact: true })).toHaveCount(0);

    await expect(page.locator('.studio-eyebrow')).toHaveCount(0);
    await expect(page.getByLabel('编辑设置').locator('.studio-panel-header')).toHaveCount(0);
    await expect(page.getByLabel('实时合成预览', { exact: true })).toBeVisible();
    await expect(page.getByLabel('编辑设置').locator('.feature-description:visible')).toHaveCount(0);
    await expect(page.getByLabel('文字字幕轨道', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('元素轨道', { exact: true })).toHaveCount(0);
    expect(await page.getByLabel('片段轨道', { exact: true }).evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThan(80);
    await expect(page.getByLabel('当前录制素材', { exact: true })).toBeVisible();
    await expect(page.getByText('原片导出', { exact: true })).toHaveCount(0);
    const mergeDetails = page.locator('details.media-secondary');
    await expect(mergeDetails.locator('summary')).toHaveText('合并录制');
    await expect(mergeDetails).not.toHaveAttribute('open', '');
    await expect(mergeDetails.locator('h3')).toBeHidden();
    expect(await page.getByLabel('编辑设置').locator('.studio-panel-scroll').evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-simplified-media-v30.png` });

    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    await expect(page.getByLabel('文字字幕轨道', { exact: true }).locator('[data-layer-kind="text"]')).toHaveCount(1);
    await expect(page.locator('.studio-panel .feature-description:visible')).toHaveCount(0);

    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '添加 Emoji 元素', exact: true }).click();
    await expect(page.getByLabel('元素轨道', { exact: true }).locator('[data-layer-kind="element"]')).toHaveCount(1);
    await expect(page.locator('.element-add-button').first()).toHaveCSS('min-height', '44px');

    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
    const properties = page.getByLabel('属性面板', { exact: true });
    await expect(properties.locator('.studio-panel-header')).toBeVisible();
    const context = properties.getByRole('tablist', { name: '主轨视频属性' });
    await expect(context.getByRole('tab')).toHaveCount(7);
    await expect(context.getByRole('tab', { name: '光标', exact: true })).toBeVisible();
    await context.getByRole('tab', { name: '调整', exact: true }).click();
    await expect(page.getByRole('group', { name: '滤镜预设', exact: true })).toBeVisible();
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-simplified-v29.png` });
    expect(Math.max(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0)).toBe(0);
  } finally { await finish(app, root); }
});
