import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, drag, pixel, commitField, saveImageFile } from './annotation-fixture';

test('spotlight draws overlapping bright regions, edits shared dimming with undo and preserves privacy masks', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await expect.poll(() => pixel(page, 20, 20)).toEqual([255, 255, 255, 255]);
    await page.getByLabel('截图编辑画布').press('s');
    await expect(page.getByRole('button', { name: '聚光', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await drag(page, [40, 40], [140, 100]); await drag(page, [80, 60], [180, 120]);
    await expect(page.getByRole('button', { name: '选择标注 2', exact: true })).toBeVisible();
    await expect(page.getByRole('slider', { name: '区域外压暗程度', exact: true })).toHaveCount(1);
    await expect(page.getByRole('region', { name: '文件导出设置', exact: true })).toHaveCount(1);
    for (const [x, y] of [[60, 60], [100, 80], [160, 100]]) expect(await pixel(page, x, y)).toEqual([255, 255, 255, 255]);
    expect(await pixel(page, 20, 20)).toEqual([102, 102, 102, 255]);
    const dimming = page.getByLabel('区域外压暗程度', { exact: true });
    // The control is a bounded slider now, so the 5 %–95 % guard is the widget's own range.
    await expect(dimming).toHaveAttribute('min', '5');
    await expect(dimming).toHaveAttribute('max', '95');
    await dimming.fill('50');
    // The slider applies on a short timer, so the pixel check is the gate that it landed.
    await expect.poll(() => pixel(page, 20, 20)).toEqual([127, 127, 127, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 20, 20)).toEqual([102, 102, 102, 255]);
    await page.getByLabel('截图编辑画布').press('b'); await drag(page, [90, 70], [120, 90]);
    await expect.poll(() => pixel(page, 100, 80)).toEqual([23, 23, 23, 255]);
    await page.getByLabel('截图编辑画布').press('s'); await drag(page, [200, 140], [280, 200]);
    expect(await pixel(page, 100, 80)).toEqual([23, 23, 23, 255]);
  } finally { await finish(app, root); }
});

test('spotlight geometry, shared opacity and privacy pixels survive version 8 save, reopen and real PNG export', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await expect.poll(() => pixel(page, 20, 20)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '聚光', exact: true }).click();
    await expect(page.getByRole('button', { name: '聚光', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await drag(page, [40, 40], [140, 100]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toBeVisible();
    await drag(page, [200, 140], [280, 200]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('对象宽度', { exact: true }).fill('120');
    await commitField(page, '对象高度', '80');
    await commitField(page, '对象旋转角度', '90');
    await expect(page.getByRole('button', { name: '上移一层', exact: true })).toBeDisabled();
    const projectPath = join(root, 'spotlight.easyshot'), pngPath = join(root, 'spotlight.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, projectPath);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(projectPath, 'utf8'));
    expect(saved.version).toBe(8);
    expect(saved.document.annotations[0]).toMatchObject({ type: 'spotlight', width: 120, height: 80, rotation: 90 });
    await page.getByRole('button', { name: '删除选中标注', exact: true }).click();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, projectPath);
    page.once('dialog', dialog => dialog.accept());
    await openProject(page);
    await expect(page.getByRole('button', { name: '选择标注 2', exact: true })).toBeVisible();
    expect(await pixel(page, 100, 80)).toEqual([255, 255, 255, 255]);
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, pngPath);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存');
    const bitmap = await app.evaluate(({ nativeImage }, path) => { const image = nativeImage.createFromPath(path); return { size: image.getSize(), data: image.toBitmap().toString('base64') }; }, pngPath);
    expect(bitmap.size).toEqual({ width: 400, height: 300 });
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 400, 300).data]);
    const actual = Buffer.from(bitmap.data, 'base64');
    for (let i = 0; i < actual.length; i += 4) [actual[i], actual[i + 2]] = [actual[i + 2], actual[i]];
    expect(actual.equals(Buffer.from(expected))).toBe(true);
  } finally { await finish(app, root); }
});

test('spotlight settings mount once without resetting export drafts, and a new document resets both controls', async ({}, info) => {
  const { app, page, root, path } = await setup(false, false, []);
  try {
    await expect.poll(() => pixel(page, 20, 20)).toEqual([255, 255, 255, 255]);
    const dimming = page.getByRole('slider', { name: '区域外压暗程度', exact: true });
    const exports = page.getByRole('region', { name: '文件导出设置', exact: true });
    await expect(exports).toHaveCount(1);
    await page.getByLabel('导出宽度', { exact: true }).fill('200');
    await page.getByRole('button', { name: '聚光', exact: true }).click();
    await drag(page, [40, 40], [140, 100]);
    await expect(dimming).toHaveCount(1);
    await dimming.fill('50');
    // The slider applies on a short timer, so the pixel check is the gate that it landed.
    await expect.poll(() => pixel(page, 20, 20)).toEqual([127, 127, 127, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(dimming).toHaveValue('60');
    await page.getByRole('button', { name: '全选标注', exact: true }).click();
    await page.getByRole('button', { name: '删除选中标注', exact: true }).click();
    await expect(dimming).toHaveCount(0);
    await expect(exports).toHaveCount(1);
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('200');
    await page.getByRole('button', { name: '聚光', exact: true }).click();
    await drag(page, [200, 140], [280, 200]);
    await expect(dimming).toHaveCount(1);
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('200');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    page.once('dialog', dialog => dialog.accept());
    await openProject(page);
    await expect(dimming).toHaveCount(0);
    await expect(exports).toHaveCount(1);
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('400');
    await page.getByRole('button', { name: '聚光', exact: true }).click();
    await expect(dimming).toHaveCount(1);
    await expect(dimming).toHaveValue('60');
    const window = await app.browserWindow(page); await window.evaluate(w => w.setContentSize(1000, 700)); await window.dispose();
    await dimming.scrollIntoViewIfNeeded();
    await expect(dimming).toBeInViewport({ ratio: 1 });
    // The section shares the strip with the other object properties, and there its heading gives way to the
    // slider's own label, so the group box is what a minimum-size window has to keep whole.
    await expect(page.getByRole('region', { name: '统一聚光设置', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('spotlight-single-inspector.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});
