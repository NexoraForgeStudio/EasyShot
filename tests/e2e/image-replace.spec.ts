import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, pixel } from './annotation-fixture';

// Both entry points hand over the same 500 × 200 blue bitmap, so the new size and the new pixels are
// distinguishable from the 400 × 300 white fixture.
const replacementBytes = async (page: Page) => Buffer.from((await page.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = 500; canvas.height = 200;
  const context = canvas.getContext('2d')!; context.fillStyle = '#2f6fed'; context.fillRect(0, 0, 500, 200);
  return canvas.toDataURL('image/png');
})).split(',')[1]!, 'base64');

test('the replace button turns the canvas into a drop target that keeps the picture until a file lands', async ({}, testInfo) => {
  const { app, page, root } = await setup();
  try {
    const trigger = page.getByRole('button', { name: '替换图片', exact: true });
    await trigger.click();
    const zone = page.getByRole('button', { name: '替换图片拖放区', exact: true });
    await expect(zone).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-pressed', 'true');
    await expect(zone).toContainText('将图片拖到这里');
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await page.screenshot({ path: testInfo.outputPath('replace-drop-zone.png') });
    // Cancelling leaves the current picture and its annotations exactly as they were.
    await page.keyboard.press('Escape');
    await expect(zone).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect.poll(() => pixel(page, 41, 70)).toEqual([237, 91, 69, 255]);
    await trigger.click();
    const bytes = await replacementBytes(page);
    const dropped = await page.locator('.replace-dropzone').evaluate((element, bytes) => {
      const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], 'replacement.png', { type: 'image/png' }));
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }, [...bytes]);
    expect(dropped).toBe(true);
    await expect(page.getByTestId('image-dimensions')).toHaveText('500 × 200 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect(page.locator('.replace-dropzone')).toHaveCount(0);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => {
      const canvas = c as HTMLCanvasElement; return [canvas.width, canvas.height];
    })).toEqual([500, 200]);
    await expect.poll(() => pixel(page, 41, 70)).toEqual([237, 91, 69, 255]);
    await expect.poll(() => pixel(page, 400, 150)).toEqual([47, 111, 237, 255]);
    await expect(page.getByRole('status').filter({ hasText: '已替换画布图片' })).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await expect.poll(() => pixel(page, 390, 150)).toEqual([255, 255, 255, 255]);
  } finally { await finish(app, root); }
});

test('clicking the drop zone picks a local file and a dismissed picker changes nothing', async () => {
  const { app, page, root } = await setup();
  try {
    const file = join(root, 'replacement.png');
    await writeFile(file, await replacementBytes(page));
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await page.getByRole('button', { name: '替换图片', exact: true }).click();
    await page.getByRole('button', { name: '替换图片拖放区', exact: true }).click();
    await expect(page.getByRole('button', { name: '替换图片拖放区', exact: true })).toBeVisible();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, file);
    await page.getByRole('button', { name: '替换图片拖放区', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('500 × 200 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect.poll(() => pixel(page, 400, 150)).toEqual([47, 111, 237, 255]);
  } finally { await finish(app, root); }
});

test('the bottom-right corner offers replace, copy and delete only', async () => {
  const { app, page, root } = await setup();
  try {
    const footer = page.locator('.editor-bottom-actions');
    await expect(footer.getByRole('button')).toHaveCount(3);
    await expect(footer.getByRole('button', { name: '替换图片', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: '复制成图', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: '删除当前图片', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: '将成图置顶', exact: true })).toHaveCount(0);
    await footer.getByRole('button', { name: '复制成图', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已复制图片到系统剪贴板' })).toBeVisible();
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const data = (await clipboard.read())[0], blob = await data.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    // The fixture came from a project file, so delete closes the edit instead of touching history.
    await footer.getByRole('button', { name: '删除当前图片', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
  } finally { await finish(app, root); }
});
