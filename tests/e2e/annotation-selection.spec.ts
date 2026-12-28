import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, pixel, drag, revealInfoTip, saveImageFile, setMinimumSize } from './annotation-fixture';

test('checkbox selection moves rigidly, commits one undo, cancels previews and persists original coordinates', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByLabel('多选标注 1', { exact: true }).check();
    await page.getByLabel('多选标注 3', { exact: true }).check();
    await expect(page.getByText('已选择 2 个标注', { exact: true })).toBeVisible();
    await drag(page, [40, 70], [60, 80]);
    await expect.poll(() => pixel(page, 60, 85)).toEqual([237, 91, 69, 255]);
    expect(await pixel(page, 40, 70)).toEqual([255, 255, 255, 255]);
    expect(await pixel(page, 100, 170)).toEqual([52, 120, 212, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await drag(page, [40, 70], [80, 100], 'pointer');
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await drag(page, [40, 70], [80, 100], true);
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.getByLabel('多选标注 1', { exact: true }).check();
    await page.getByLabel('多选标注 3', { exact: true }).check();
    // Multi-selection nudges live in the group panel, named after the group they move.
    await page.getByRole('button', { name: '右移选中标注', exact: true }).click();
    await page.getByLabel('截图编辑画布').focus();
    await page.keyboard.press('Shift+ArrowDown');
    const path = join(root, 'group.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const items = JSON.parse(await readFile(path, 'utf8')).document.annotations;
    expect(items[0]).toMatchObject({ x: 41, y: 50, width: 100, height: 60, stroke: 4 });
    expect(items[2].points).toEqual([{ x: 41, y: 170 }, { x: 141, y: 170 }, { x: 141, y: 220 }]);
    expect(items[1]).toMatchObject({ x: 220, y: 40 });
  } finally { await finish(app, root); }
});

test('Shift canvas clicks toggle selection, select-all/delete is one undo, and text inputs keep their normal shortcuts', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await drag(page, [40, 70], [40, 70]);
    await page.keyboard.down('Shift');
    await drag(page, [260, 40], [260, 40]);
    await page.keyboard.up('Shift');
    await expect(page.getByText('已选择 2 个标注', { exact: true })).toBeVisible();
    await page.keyboard.down('Shift');
    await drag(page, [260, 40], [260, 40]);
    await page.keyboard.up('Shift');
    await expect(page.getByLabel('对象线条粗细（数字）', { exact: true })).toHaveValue('4');
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    await page.getByLabel('对象文字', { exact: true }).focus();
    await page.keyboard.press('Meta+a'); await page.keyboard.type('REPLACEMENT');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await page.getByLabel('截图编辑画布').focus();
    await page.keyboard.press('Meta+a');
    await expect(page.getByText('已选择 5 个标注', { exact: true })).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    // Leaving the textarea for the canvas committed the typed text, so that edit is the older undo entry.
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    await expect(page.getByLabel('对象文字', { exact: true })).toHaveValue('REPLACEMENT');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await expect(page.getByLabel('对象文字', { exact: true })).toHaveValue('NOTE');
    await page.getByRole('button', { name: '全选标注', exact: true }).click();
    await page.getByLabel('截图编辑画布').focus(); await page.keyboard.press('Escape');
    await expect(page.getByLabel('多选标注 1', { exact: true })).not.toBeChecked();
  } finally { await finish(app, root); }
});

test('group coordinates respect crop/padding, privacy stays last, and deleting a mixed group warns and undoes atomically', async () => {
  const { app, page, root } = await setup(true, true);
  try {
    await page.getByRole('button', { name: '全选标注', exact: true }).click();
    await expect(await revealInfoTip(page, '打码隐私说明')).toContainText('整体变换');
    await drag(page, [84, 74], [94, 84]);
    await expect.poll(() => pixel(page, 84, 84)).toEqual([23, 23, 23, 255]);
    expect(await pixel(page, 164, 84)).toEqual([52, 120, 212, 255]);
    await page.getByRole('button', { name: '删除选中标注', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await expect.poll(() => pixel(page, 84, 84)).toEqual([23, 23, 23, 255]);
    const png = join(root, 'group.png'), expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, png) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: png }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { png, expected }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { png, expected })).toBe(true);
  } finally { await finish(app, root); }
});

test('minimum-window keyboard selection and repeated edge nudges preserve group spacing without no-op history', async () => {
  const { app, page, root } = await setup(true);
  try {
    await setMinimumSize(app, page);
    await page.getByLabel('多选标注 1', { exact: true }).press('Space');
    await page.getByLabel('多选标注 3', { exact: true }).press('Space');
    await page.getByLabel('多选标注属性', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: '删除选中标注', exact: true })).toBeInViewport();
    await page.getByLabel('截图编辑画布').focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
    const path = join(root, 'clamped.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const saved = JSON.parse(await readFile(path, 'utf8')).document;
    expect(saved.annotations[0]).toMatchObject({ x: 0, y: 40, width: 100, stroke: 4 });
    expect(saved.annotations[2].points).toEqual([{ x: 0, y: 160 }, { x: 100, y: 160 }, { x: 100, y: 210 }]);
    expect(saved.crop).toEqual({ x: 20, y: 20, width: 320, height: 240 });
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});
