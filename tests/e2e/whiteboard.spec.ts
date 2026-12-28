import { test, expect } from '@playwright/test';
import { setup, finish, drag } from './annotation-fixture';

// The whiteboard is also a page-level action inside the editor: it swaps whatever is on the canvas
// for a blank page, so the pen has to arrive preselected and unsaved work has to be guarded.
test('the editor starts a whiteboard page from its header', async () => {
  const { app, page, root } = await setup();
  try {
    const button = page.locator('.editor-header .editor-whiteboard');
    await expect(button).toHaveAttribute('aria-label', '新建白板');
    await expect(button).toBeEnabled();

    await button.click();

    await expect(page.locator('.canvas-blank-hint')).toBeVisible();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.locator('.editor-drawing-tools .tool.active')).toHaveAttribute('aria-label', '自由画笔');
  } finally {
    await finish(app, root);
  }
});

// A page with unexported marks must ask before it disappears: the whiteboard replaces the canvas in
// place, so the same discard guard that guards "import image" has to cover it.
test('the editor whiteboard asks before discarding unsaved marks', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [60, 60], [160, 120]);
    await expect(page.locator('.editor-unsaved-chip')).toBeVisible();

    const dialogs: string[] = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
    await page.locator('.editor-header .editor-whiteboard').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('放弃未导出的修改');
    await expect(page.locator('.canvas-blank-hint')).toBeVisible();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
  } finally {
    await finish(app, root);
  }
});
