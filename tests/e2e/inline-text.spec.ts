import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, drag, pixel } from './annotation-fixture';

test('clicking the text tool canvas starts direct multiline input; outside click saves one undoable text mark', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await input.fill('直接输入');
    await input.press('Enter');
    await input.press('End');
    await input.press('a');
    await expect(input).toHaveValue('直接输入\na');
    await expect(page.getByRole('button', { name: '箭头', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await expect(input).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    const path = join(root, 'inline.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    expect(JSON.parse(await readFile(path, 'utf8')).document.annotations[0]).toMatchObject({ type: 'text', x: 40, y: 50, text: '直接输入\na' });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('double-click edits existing text, Escape restores pixels, empty text deletes and single drag still moves text', async () => {
  const { app, page, root } = await setup();
  try {
    const canvas = page.getByLabel('截图编辑画布');
    const size = await canvas.boundingBox(); if (!size) throw new Error('Missing canvas');
    const before = await canvas.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await page.mouse.dblclick(size.x + 60 * size.width / 400, size.y + 250 * size.height / 300);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await expect(input).toHaveValue('NOTE');
    await input.press('Control+Enter');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.mouse.dblclick(size.x + 60 * size.width / 400, size.y + 250 * size.height / 300);
    await input.fill('取消编辑');
    await input.press('Escape');
    await expect(input).toHaveCount(0);
    await expect.poll(() => canvas.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.mouse.dblclick(size.x + 60 * size.width / 400, size.y + 250 * size.height / 300);
    await input.fill('');
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('4 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await drag(page, [60, 250], [70, 240]);
    await expect(page.getByRole('button', { name: '选择标注 5', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(input).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('IME composition never commits or cancels on candidate Enter/Escape; save shortcuts include the final direct input', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.dispatchEvent('compositionstart', { data: '' });
    await input.fill('中文输入');
    await input.dispatchEvent('keydown', { key: 'Escape', code: 'Escape', isComposing: true });
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await input.dispatchEvent('keydown', { key: 'Escape', code: 'Escape' });
    await expect(input).toBeFocused();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await input.dispatchEvent('compositionend', { data: '中文输入' });
    const output = join(root, 'ime.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await input.press('Meta+Shift+s');
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    expect(JSON.parse(await readFile(output, 'utf8')).document.annotations[0].text).toBe('中文输入');
    await expect(input).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '编辑画布文字', exact: true }).click();
    await input.fill('中文输入\n直接保存');
    const png = join(root, 'inline.png');
    await app.evaluate(({ dialog }, png) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: png }); }, png);
    await input.press('Meta+s');
    await expect(page.getByRole('status').filter({ hasText: '已保存 PNG' })).toBeVisible();
    const rendered = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    expect(await app.evaluate(({ nativeImage }, { png, rendered }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(rendered).toBitmap()), { png, rendered })).toBe(true);
  } finally { await finish(app, root); }
});

test('new empty/cancelled drafts add no history and successive outside canvas clicks save each text exactly once', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.press('Control+Enter');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await drag(page, [40, 50], [40, 50]);
    await input.fill('Discard me');
    await input.press('Escape');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await drag(page, [40, 50], [40, 50]);
    await input.fill('First');
    await drag(page, [240, 150], [240, 150]);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await input.fill('Second');
    await input.press('Control+Enter');
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
  } finally { await finish(app, root); }
});

test('rotated multiline text stays aligned with crop, padding and zoom while preview and export keep privacy masks last', async () => {
  const { app, page, root } = await setup(true, false, [
    { id: 'rotated', type: 'text', x: 40, y: 120, width: 0, height: 0, rotation: 30, color: '#171717', stroke: 4, text: 'Original' },
    { id: 'mask', type: 'redact', x: 40, y: 120, width: 180, height: 100, color: '#171717', stroke: 4 },
  ]);
  try {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '编辑画布文字', exact: true }).click();
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.fill('旋转文字\nSecond line');
    await expect(input).toBeFocused();
    const geometry = await input.evaluate(element => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="截图编辑画布"]')!;
      const scale = canvas.getBoundingClientRect().width / canvas.width;
      const style = getComputedStyle(element);
      return { left: parseFloat(style.left), top: parseFloat(style.top), size: parseFloat(style.fontSize), transform: style.transform, scale };
    });
    expect(geometry.left).toBeCloseTo(44 * geometry.scale, 2);
    expect(geometry.top).toBeCloseTo(124 * geometry.scale, 2);
    expect(geometry.size).toBeCloseTo(20 * geometry.scale, 2);
    expect(geometry.transform).toContain('matrix(0.866025, 0.5');
    await expect.poll(() => pixel(page, 84, 144)).toEqual([23, 23, 23, 255]);
    await expect(input).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const preview = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await input.press('Control+Enter');
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(preview);
    const output = join(root, 'rotated.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    expect(JSON.parse(await readFile(output, 'utf8')).document.annotations[0]).toMatchObject({ x: 40, y: 120, rotation: 30, stroke: 4, text: '旋转文字\nSecond line' });
  } finally { await finish(app, root); }
});

test('new direct text belongs to its image layer and follows later image movement', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    await page.getByRole('textbox', { name: '画布文字输入', exact: true }).fill('Image-owned text');
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByRole('button', { name: '选择图片 1', exact: true }).click();
    await page.getByRole('button', { name: '图片右移', exact: true }).click();
    const output = join(root, 'owned.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const document = JSON.parse(await readFile(output, 'utf8')).document;
    expect(document.annotations[0]).toMatchObject({ text: 'Image-owned text', x: 41, y: 50, imageId: document.imageLayers[0].id });
  } finally { await finish(app, root); }
});

test('inline editing aligns through crop/padding and export preserves the final text without editor decorations', async () => {
  const { app, page, root } = await setup(true);
  try {
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    await page.getByRole('button', { name: '编辑画布文字', exact: true }).click();
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.fill('成图文字');
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制图片');
    await expect(input).toHaveCount(0);
    const expected = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const data = (await clipboard.read())[0], blob = await data.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    expect(await pixel(page, 44, 74)).toEqual([237, 91, 69, 255]);
  } finally { await finish(app, root); }
});
