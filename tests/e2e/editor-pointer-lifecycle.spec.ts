import { test, expect } from '@playwright/test';
import { setup, finish, pixel, stableCanvasBox } from './annotation-fixture';

for (const flip of ['off', 'horizontal', 'both'] as const) {
  test(`owned renderer uses CDP focus without native focus while ${flip} and commits a drag once`, async () => {
    const { app, page, root } = await setup(false, false, []);
    try {
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocusable())).toBe(false);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
      expect(await page.evaluate(() => document.hasFocus())).toBe(true);
      await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
      if (flip !== 'off') await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
      if (flip === 'both') await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
      await page.getByRole('button', { name: '矩形', exact: true }).click();
      const canvas = page.getByLabel('截图编辑画布'), bounds = await stableCanvasBox(page);
      if (!bounds) throw new Error('Missing canvas');
      const at = (x: number, y: number) => ({ x: bounds.x + x * bounds.width / 400, y: bounds.y + y * bounds.height / 300 });
      const start = at(40, 40), middle = at(90, 70), end = at(140, 100);
      await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.mouse.move(middle.x, middle.y);
      await page.mouse.move(end.x, end.y); await page.mouse.up();
      await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
      await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
      if (flip === 'off') await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
      else await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    } finally { await finish(app, root); }
  });
}

test('a deliberately injected native no-button hover reproduces capture loss and cancels rather than committing partial geometry', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布'), bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Missing canvas');
    await page.mouse.move(bounds.x + bounds.width / 10, bounds.y + bounds.height / 10);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    expect(await canvas.evaluate(element => element.hasPointerCapture(1))).toBe(true);
    await canvas.evaluate(element => element.addEventListener('lostpointercapture', event => {
      element.setAttribute('data-native-capture-loss', JSON.stringify({ id: event.pointerId, x: event.clientX, y: event.clientY, buttons: event.buttons }));
    }, { once: true }));
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
    });
    await expect(canvas).toHaveAttribute('data-native-capture-loss', JSON.stringify({ id: 1, x: 5, y: 5, buttons: 0 }));
    await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.6);
    await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('genuine loss of the active canvas capture cancels the unfinished gesture without an undo step', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布'), bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Missing canvas');
    await page.mouse.move(bounds.x + bounds.width / 10, bounds.y + bounds.height / 10);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await canvas.evaluate(element => {
      if (!element.hasPointerCapture(1)) throw new Error('The test must own an active mouse capture');
      element.releasePointerCapture(1);
    });
    await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.6);
    await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});
