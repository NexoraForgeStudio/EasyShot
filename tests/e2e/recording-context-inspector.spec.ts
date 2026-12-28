import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室右侧属性面板已移除（2026-11-01 决策：整 spec 先跳过）');

test('selected source and overlay items expose accessible inspector tabs in the right property panel', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    const left = page.getByLabel('编辑设置', { exact: true });
    const panel = page.getByLabel('属性面板', { exact: true });

    await page.getByLabel('片段轨道', { exact: true }).locator('.studio-clip').first().click();
    const sourceTabs = panel.getByRole('tablist', { name: '主轨视频属性' });
    await expect(panel.locator('.studio-panel-header strong')).toHaveText('主轨视频');
    await expect(sourceTabs.getByRole('tab')).toHaveCount(7);
    await expect(sourceTabs.getByRole('tab', { name: '画面', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(rail.getByRole('button', { name: '变换', exact: true })).toHaveCount(0);
    await expect(rail.getByRole('button', { name: '素材', exact: true })).toBeVisible();
    const pictureTabs = panel.getByRole('tablist', { name: '主轨画面效果' });
    await expect(pictureTabs.getByRole('tab')).toHaveCount(4);
    await expect(pictureTabs.getByRole('tab', { name: '基础', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByLabel('位置 X', { exact: true })).toBeVisible();
    await pictureTabs.getByRole('tab', { name: '抠像', exact: true }).click();
    await expect(panel.getByRole('tabpanel', { name: '主轨视频属性画面抠像' })).toBeVisible();
    await panel.getByRole('button', { name: '启用色度抠图', exact: true }).click();
    await expect(panel.getByLabel('抠图强度', { exact: true })).toHaveValue('30');
    await pictureTabs.getByRole('tab', { name: '蒙版', exact: true }).click();
    await panel.getByRole('button', { name: '添加蒙版', exact: true }).click();
    await expect(panel.getByLabel('蒙版羽化', { exact: true })).toHaveValue('10');
    await expect(panel.getByLabel('反转蒙版', { exact: true })).not.toBeChecked();
    await pictureTabs.getByRole('tab', { name: '美颜', exact: true }).click();
    await expect(panel.getByLabel('磨皮', { exact: true })).toHaveValue('0');
    await sourceTabs.getByRole('tab', { name: '画面', exact: true }).click();
    await pictureTabs.getByRole('tab', { name: '基础', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(pictureTabs.getByRole('tab', { name: '抠像', exact: true })).toHaveAttribute('aria-selected', 'true');
    await sourceTabs.getByRole('tab', { name: '画面', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(sourceTabs.getByRole('tab', { name: '变速', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(sourceTabs.getByRole('tab', { name: '动画', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByRole('tabpanel')).toHaveAttribute('aria-label', '主轨视频属性动画');
    await sourceTabs.getByRole('tab', { name: '时间', exact: true }).click();
    await expect(panel.getByRole('tabpanel', { name: '主轨视频属性时间' })).toContainText('保留片段');
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await left.getByRole('button', { name: '添加文字', exact: true }).click();
    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await left.getByRole('button', { name: '添加矩形元素', exact: true }).click();

    await page.getByLabel('文字字幕轨道', { exact: true }).locator('[data-layer-kind="text"]').click();
    const textTabs = panel.getByRole('tablist', { name: '文字属性' });
    await expect(textTabs.getByRole('tab')).toHaveCount(4);
    await expect(textTabs.getByRole('tab', { name: '内容', exact: true })).toHaveAttribute('aria-selected', 'true');
    await textTabs.getByRole('tab', { name: '样式', exact: true }).click();
    await expect(panel.getByRole('tabpanel', { name: '文字属性样式' })).toContainText('字体');
    const names = await panel.getByRole('tabpanel').locator('[aria-label]').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
    expect(new Set(names).size).toBe(names.length);
    const textColor = panel.getByLabel('图层文字颜色', { exact: true });
    await textColor.fill('#00ff00');
    await expect(textColor).toHaveValue('#00ff00');
    await page.locator('.studio-header-actions').getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(textColor).toHaveValue('#ffffff');
    await page.locator('.studio-header-actions').getByRole('button', { name: '重做编辑', exact: true }).click();
    await expect(textColor).toHaveValue('#00ff00');

    await page.getByLabel('元素轨道', { exact: true }).locator('[data-layer-kind="element"]').click();
    const elementTabs = panel.getByRole('tablist', { name: '图片/元素属性' });
    await expect(elementTabs.getByRole('tab')).toHaveCount(3);
    await expect(panel.getByRole('tabpanel', { name: '图片/元素属性基础' })).toBeVisible();
    await expect(panel.getByLabel('图层不透明度', { exact: true })).toBeVisible();
    await page.getByLabel('文字字幕轨道', { exact: true }).locator('[data-layer-kind="text"]').click();
    await expect(textTabs.getByRole('tab', { name: '样式', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByRole('tabpanel', { name: '文字属性样式' })).toBeVisible();

    await panel.getByRole('button', { name: '取消选中', exact: true }).click();
    await expect(panel.getByRole('tablist')).toHaveCount(0);
    await expect(panel.getByRole('tabpanel', { name: '项目属性' })).toContainText('点选时间线或画面上的片段');

    await rail.getByRole('button', { name: '素材', exact: true }).click();
    await expect(left.getByRole('tablist')).toHaveCount(0);
    await expect(rail.getByRole('button', { name: '更多', exact: true })).toBeVisible();
    await expect(left.getByText('当前项目', { exact: true })).toBeVisible();
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-context-inspector-v16.png` });
  } finally { await finish(app, root); }
});
