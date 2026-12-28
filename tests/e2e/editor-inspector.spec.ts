import { expect, test } from '@playwright/test';
import { finish, setup } from './annotation-fixture';

test.skip(true, '工作室右侧属性面板已移除（2026-11-01 决策：整 spec 先跳过）');

// The image is the focus of the editor, so a reopened project must not spend width on a panel the
// owner did not ask for; the layer list only exists while the header toggle has opened the drawer.
test('the inspector drawer starts collapsed, opens from the header toggle and closes from its own button', async () => {
  const { app, page, root } = await setup();
  try {
    await page.reload();
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择', exact: true })).toBeVisible();
    const toggle = page.locator('.inspector-toggle-btn');
    const canvas = page.getByLabel('截图编辑画布');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(0);
    const centredLeft = (await canvas.boundingBox())?.x;
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toBeVisible();
    // The image gives the drawer its width, so it slides left rather than shrinking.
    await expect.poll(async () => (await canvas.boundingBox())?.x).toBeLessThan(centredLeft!);
    await page.getByRole('button', { name: '关闭属性面板', exact: true }).click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(0);
    await expect.poll(async () => (await canvas.boundingBox())?.x).toBeCloseTo(centredLeft!, 1);
  } finally { await finish(app, root); }
});
