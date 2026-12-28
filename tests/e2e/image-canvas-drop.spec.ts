import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, pixel, drag } from './annotation-fixture';

const displayed = (value: number) => String(Number(value.toFixed(6)));

async function drop(page: Page, x: number, y: number, invalid = false, count = 1) {
  return page.getByLabel('截图编辑画布').evaluate((element, { x, y, invalid, count }) => {
    const canvas = element as HTMLCanvasElement, bounds = canvas.getBoundingClientRect();
    const image = document.createElement('canvas'); image.width = 80; image.height = 60;
    const ctx = image.getContext('2d')!; ctx.fillStyle = '#087f72'; ctx.fillRect(0, 0, 80, 60);
    const bytes = Uint8Array.from(atob(image.toDataURL().split(',')[1]), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    for (let i = 0; i < count; i++) transfer.items.add(new File([bytes], `placed-${i}.png`, { type: 'image/png' }));
    if (invalid) transfer.items.add(new File(['invalid'], 'bad.txt', { type: 'text/plain' }));
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer,
      clientX: bounds.left + x * bounds.width / canvas.width, clientY: bounds.top + y * bounds.height / canvas.height });
    element.dispatchEvent(event);
    return { prevented: event.defaultPrevented, x: (event.clientX - bounds.left) * canvas.width / bounds.width, y: (event.clientY - bounds.top) * canvas.height / bounds.height };
  }, { x, y, invalid, count });
}

test('dropping directly on the canvas places an independent image at release, preserves annotations and undoes once', async () => {
  const { app, page, root } = await setup();
  try {
    const placed = await drop(page, 120, 130);
    expect(placed.prevented).toBe(true);
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => pixel(page, 170, 140)).toEqual([8, 127, 114, 255]);
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue(displayed(placed.x));
    await expect(page.getByLabel('图片纵向位置', { exact: true })).toHaveValue(displayed(placed.y));
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    const output = join(root, 'placed.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const project = JSON.parse(await readFile(output, 'utf8'));
    expect(project.version).toBe(7);
    expect(project.document.imageStack).toBeUndefined();
    expect(project.document.imageLayers[1]).toMatchObject({ x: placed.x, y: placed.y, scale: 1, rotation: 0, width: 80, height: 60 });
    expect(project.document.annotations[0]).toMatchObject({ x: 40, y: 40, imageId: project.document.imageLayers[0].id });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => pixel(page, 170, 140)).toEqual([255, 255, 255, 255]);
  } finally { await finish(app, root); }
});

test('file hover highlights the whole canvas, stays active across children, and clears on exit and drop', async ({}, testInfo) => {
  const { app, page, root } = await setup();
  try {
    const stage = page.locator('.canvas-stage');
    await stage.evaluate(element => {
      const transfer = new DataTransfer(); transfer.items.add(new File(['image'], 'image.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
      element.querySelector('canvas')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
      element.querySelector('canvas')!.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: transfer }));
    });
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toContainText('松手');
    await page.screenshot({ path: testInfo.outputPath('canvas-drop-hint.png') });
    await stage.dispatchEvent('dragleave');
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toHaveCount(0);
    await stage.evaluate(element => {
      const transfer = new DataTransfer(); transfer.setData('text/plain', 'not a file');
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
    });
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toHaveCount(0);
    await stage.evaluate(element => {
      const transfer = new DataTransfer(); transfer.items.add(new File(['image'], 'image.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
    });
    await drop(page, 120, 130);
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('cropped canvas drops report restoration instructions, then padding and zoom map release to the original image', async () => {
  const { app, page, root } = await setup(true);
  try {
    await drop(page, 144, 154);
    await expect(page.getByRole('alert')).toContainText('恢复原图范围');
    await expect(page.getByTestId('image-dimensions')).toHaveText('368 × 288 px');
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByRole('button', { name: '恢复原图范围', exact: true }).click();
    await page.setViewportSize({ width: 1000, height: 700 });
    const placed = await drop(page, 144, 154);
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue(displayed(placed.x - 24));
    await expect(page.getByLabel('图片纵向位置', { exact: true })).toHaveValue(displayed(placed.y - 24));
    await expect.poll(() => pixel(page, 194, 164)).toEqual([8, 127, 114, 255]);
    await page.getByLabel('图片缩放比例', { exact: true }).fill('150');
    await page.getByLabel('图片旋转角度', { exact: true }).fill('30');
    await page.getByRole('button', { name: '应用图片变换', exact: true }).click();
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveValue('150');
    await expect(page.getByLabel('图片旋转角度', { exact: true })).toHaveValue('30');
  } finally { await finish(app, root); }
});

test('multiple canvas files start at the scrolled release point, remain one undo step and reopen as independent images', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByLabel('图片追加区域').evaluate(element => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 1600;
      const context = canvas.getContext('2d')!; context.fillStyle = '#3478d4'; context.fillRect(0, 0, 400, 1600);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'long.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 1900 px');
    await page.locator('.editor-zoom-menu summary').click();
    await page.getByRole('button', { name: '缩放至 100%', exact: true }).click();
    await expect(page.locator('.zoom-level')).toHaveText('100%');
    await page.locator('.canvas-stage').evaluate(stage => { stage.scrollTop = 1600; });
    const placed = await drop(page, 100, 1700, false, 2);
    await expect(page.getByRole('button', { name: '选择图片 4', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue(displayed(placed.x));
    await expect(page.getByLabel('图片纵向位置', { exact: true })).toHaveValue(displayed(placed.y + 60));
    await expect.poll(() => pixel(page, 120, 1720)).toEqual([8, 127, 114, 255]);
    const output = join(root, 'scrolled.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const layers = JSON.parse(await readFile(output, 'utf8')).document.imageLayers;
    expect(layers).toHaveLength(4);
    expect(layers[2]).toMatchObject({ x: placed.x, y: placed.y, name: 'placed-0.png' });
    expect(layers[3]).toMatchObject({ x: placed.x, y: placed.y + 60, name: 'placed-1.png' });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.locator('.image-stack-controls li')).toHaveCount(2);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
    await openProject(page);
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await expect(page.getByRole('button', { name: /^选择图片 \d+$/ })).toHaveCount(4);
    await expect(page.getByLabel('图片纵向位置', { exact: true })).toHaveValue(displayed(placed.y + 60));
  } finally { await finish(app, root); }
});

test('canvas drops preserve pending inline text and failed batches leave existing images unchanged', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    await page.getByRole('textbox', { name: '画布文字输入', exact: true }).fill('保留正在编辑的文字');
    await drop(page, 120, 130);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await expect(page.getByRole('textbox', { name: '画布文字输入', exact: true })).toHaveCount(0);
    await expect.poll(() => pixel(page, 170, 140)).toEqual([8, 127, 114, 255]);
    const before = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await drop(page, 140, 150, true);
    await expect(page.getByRole('alert')).toContainText('PNG');
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
    await expect(page.getByRole('button', { name: /^选择图片 \d+$/ })).toHaveCount(2);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
  } finally { await finish(app, root); }
});
