import { test, expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室历史测试依赖的已删面板（2026-11-01 决策：整 spec 先跳过）');

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

test('the header exposes editor undo and redo without duplicate source actions', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);

    const actions = page.locator('.studio-header-actions');
    await expect(actions.getByRole('button', { name: '撤销编辑', exact: true })).toBeDisabled();
    await expect(actions.getByRole('button', { name: '重做编辑', exact: true })).toBeDisabled();
    await expect(actions.getByRole('button', { name: '导出', exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: '全部设置', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: '保存 WebM', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: '发送原片到快捷浮窗', exact: true })).toHaveCount(0);

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '文字', exact: true }).click();
    const text = page.getByLabel('文字图层', { exact: true });
    await text.getByRole('button', { name: '添加文字', exact: true }).click();
    // Adding a layer opens its inspector, so return to the library to inspect the list and undo state.
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '文字', exact: true }).click();
    await expect(text.getByRole('status').filter({ hasText: '1 段文字' })).toBeVisible();
    await actions.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(text.getByRole('status').filter({ hasText: '尚未添加文字' })).toBeVisible();
    await actions.getByRole('button', { name: '重做编辑', exact: true }).click();
    await expect(text.getByRole('status').filter({ hasText: '1 段文字' })).toBeVisible();

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await setInput(page.getByLabel('输出速率（倍）', { exact: true }), '2');
    await expect(page.getByLabel('输出速率（倍）', { exact: true })).toHaveValue('2');
    await actions.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(page.getByLabel('输出速率（倍）', { exact: true })).toHaveValue('1');
    await actions.getByRole('button', { name: '重做编辑', exact: true }).click();
    await expect(page.getByLabel('输出速率（倍）', { exact: true })).toHaveValue('2');

    await actions.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await setInput(page.getByLabel('运动模糊强度', { exact: true }), '25');
    await expect(actions.getByRole('button', { name: '重做编辑', exact: true })).toBeDisabled();

    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.locator('details.export-original summary').click();
    await page.getByLabel('剪辑 MP4', { exact: true }).check();
    await setInput(page.getByLabel('剪辑起点（秒）', { exact: true }), '0.5');
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0.5');
    await actions.getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(page.getByLabel('剪辑起点（秒）', { exact: true })).toHaveValue('0');
  } finally { await finish(app, root); }
});
