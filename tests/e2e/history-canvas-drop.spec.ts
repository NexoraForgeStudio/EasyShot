import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openAppendMenu, openProject, setup, finish, pixel, drag } from './annotation-fixture';

const historyType = 'application/x-easyshot-history-id';

async function seed(page: Page, width = 80, height = 60) {
  const capture = await page.evaluate(async ({ width, height }) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d')!; context.fillStyle = '#087f72'; context.fillRect(0, 0, width, height);
    context.fillStyle = '#3478d4'; context.fillRect(width - 20, height - 20, 10, 10);
    const result = await window.easyshot.retainImage(canvas.toDataURL(), 'History source');
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }, { width, height });
  await openAppendMenu(page);
  await expect(page.getByRole('button', { name: '添加 History source 到画布', exact: true })).toBeVisible();
  return capture;
}

test('a real history drag adds full-resolution pixels at release without opening or duplicating the history record', async () => {
  const { app, page, root } = await setup();
  try {
    const capture = await seed(page, 520, 360);
    const source = page.getByRole('button', { name: '添加 History source 到画布', exact: true });
    await expect(source).toHaveAttribute('draggable', 'true');
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    let dialogs = 0;
    page.on('dialog', dialog => { dialogs++; void dialog.dismiss(); });
    await page.evaluate(() => {
      window.addEventListener('dragstart', event => {
        const transfer = event.dataTransfer!;
        document.body.dataset.dragPayload = JSON.stringify({ types: [...transfer.types], value: transfer.getData('application/x-easyshot-history-id') });
      });
    });
    const canvas = page.getByLabel('截图编辑画布');
    await canvas.evaluate(element => element.addEventListener('drop', event => {
      const e = event as DragEvent, canvas = element as HTMLCanvasElement, bounds = canvas.getBoundingClientRect();
      element.setAttribute('data-release', JSON.stringify({ x: (e.clientX - bounds.left) * canvas.width / bounds.width, y: (e.clientY - bounds.top) * canvas.height / bounds.height }));
    }));
    const box = await canvas.boundingBox(); if (!box) throw new Error('Canvas not available');
    // The drawer clicks above dismiss the popover, so bring it back for the drag.
    await openAppendMenu(page);
    await source.locator('img').dragTo(canvas, { targetPosition: { x: 120 * box.width / 400, y: 130 * box.height / 300 } });
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(dialogs).toBe(0);
    await expect(page.locator('.editor-name h1')).toHaveText('Object fixture');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect.poll(() => pixel(page, 180, 160)).toEqual([8, 127, 114, 255]);
    expect(await page.evaluate(() => JSON.parse(document.body.dataset.dragPayload!))).toEqual({ types: [historyType], value: capture.id });
    expect((await page.evaluate(() => window.easyshot.history())).value.map(item => item.id)).toEqual([capture.id]);
    const point = JSON.parse((await canvas.getAttribute('data-release'))!);
    const output = join(root, 'history-layout.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const saved = JSON.parse(await readFile(output, 'utf8')).document;
    expect(saved.imageLayers[1]).toMatchObject({ name: 'History source', x: point.x, y: point.y, width: 520, height: 360, scale: 1, rotation: 0 });
    expect(saved.annotations[0]).toMatchObject({ id: 'rect', x: 41, y: 40 });
    expect(await app.evaluate(({ nativeImage }, source) => nativeImage.createFromDataURL(source).getSize(), saved.imageLayers[1].source)).toEqual({ width: 520, height: 360 });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await expect(page.getByRole('button', { name: '重做', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.evaluate(async id => {
      const result = await window.easyshot.deleteCapture(id);
      if (!result.ok) throw new Error(result.error);
    }, capture.id);
    await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
    await openProject(page);
    await expect.poll(() => pixel(page, 180, 160)).toEqual([8, 127, 114, 255]);
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    expect((await page.evaluate(() => window.easyshot.history())).value).toHaveLength(0);
  } finally { await finish(app, root); }
});

test('history images can still be dragged to the lower append area for vertical combination', async () => {
  const { app, page, root } = await setup();
  try {
    await seed(page);
    await openAppendMenu(page);
    await page.getByRole('button', { name: '添加 History source 到画布', exact: true }).dragTo(page.getByLabel('图片追加区域'));
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 360 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect.poll(() => pixel(page, 40, 330)).toEqual([8, 127, 114, 255]);
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect((await page.evaluate(() => window.easyshot.history())).value).toHaveLength(1);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('the history add button supports keyboard insertion while ordinary clicks still open the original', async () => {
  const { app, page, root } = await setup();
  try {
    await seed(page);
    const add = page.getByRole('button', { name: '添加 History source 到画布', exact: true });
    await expect(add).toBeEnabled();
    await add.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    // The popover item only adds; opening the original capture is the library row's job.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '返回图库', exact: true }).click();
    await page.getByRole('button', { name: '打开 History source', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('80 × 60 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    expect((await page.evaluate(() => window.easyshot.history())).value).toHaveLength(1);
  } finally { await finish(app, root); }
});

test('a history item deleted between drag and drop reports an error and never replaces the current edit', async () => {
  const { app, page, root } = await setup();
  try {
    const capture = await seed(page);
    await page.evaluate(async id => {
      const result = await window.easyshot.deleteCapture(id);
      if (!result.ok) throw new Error(result.error);
    }, capture.id);
    const before = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await page.getByLabel('截图编辑画布').evaluate((element, { id, type }) => {
      const transfer = new DataTransfer(); transfer.setData(type, id);
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: bounds.x + 120, clientY: bounds.y + 130 }));
    }, { id: capture.id, type: historyType });
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
  } finally { await finish(app, root); }
});

test('dragging history while editing inline text preserves that text as a separate undo step', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await seed(page);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    await page.getByRole('textbox', { name: '画布文字输入', exact: true }).fill('保留当前输入');
    const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas not available');
    await openAppendMenu(page);
    await page.getByRole('button', { name: '添加 History source 到画布', exact: true }).locator('img').dragTo(canvas, { targetPosition: { x: 240 * box.width / 400, y: 170 * box.height / 300 } });
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('textbox', { name: '画布文字输入', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('Escape cancels a history drag and clears canvas feedback without changing the document', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await seed(page);
    const before = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await openAppendMenu(page);
    const source = await page.getByRole('button', { name: '添加 History source 到画布', exact: true }).locator('img').boundingBox();
    const target = await page.getByLabel('截图编辑画布').boundingBox();
    if (!source || !target) throw new Error('Drag endpoints not available');
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width + 20, source.y + source.height / 2, { steps: 3 });
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 });
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('history-drag.png') });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await expect(page.getByRole('status', { name: '画布图片拖入提示' })).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
  } finally { await finish(app, root); }
});
