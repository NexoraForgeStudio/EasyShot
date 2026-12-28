import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, saveImageFile } from './annotation-fixture';
import type { Annotation } from '../../src/shared/model';

test('real offline height matching preserves width, supports undo/redo, reopens geometry and exports identical highlight pixels', async () => {
  const mark: Annotation = { id: 'h', type: 'highlight', x: 40, y: 95, width: 250, height: 4, color: '#ffe066', opacity: 0.35, stroke: 4 };
  const { app, page, root, project, path } = await setup(false, false, [mark]);
  try {
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, 400, 300);
      context.fillStyle = '#000000'; context.font = '24px Arial'; context.fillText('MATCH HEIGHT', 40, 110);
      return canvas.toDataURL();
    });
    await writeFile(path, JSON.stringify({ ...project, document: { ...project.document, source } }));
    await openProject(page);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '匹配文字高度', exact: true }).click();
    await expect(page.getByText('已匹配文字高度，横向范围不变；可撤销或继续手动调整。', { exact: true })).toBeVisible({ timeout: 60000 });
    const height = Number(await page.getByLabel('对象高度', { exact: true }).inputValue());
    expect(height).toBeGreaterThan(10);
    await expect(page.getByLabel('对象宽度', { exact: true })).toHaveValue('250');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('对象高度', { exact: true })).toHaveValue('4');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(page.getByLabel('对象高度', { exact: true })).toHaveValue(String(height));
    const savedPath = join(root, 'height.easyshot'), pngPath = join(root, 'height.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, savedPath);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(savedPath, 'utf8')), actual = saved.document.annotations[0];
    expect(actual).toMatchObject({ id: 'h', x: 40, width: 250, height, color: '#ffe066', opacity: 0.35 });
    expect(actual.y).toBeLessThan(95);
    const reference = await page.evaluate(async ({ source, y, height, color, opacity }) => {
      const image = new Image();
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('Reference source failed')); image.src = source; });
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      // Alpha rounding differs between Chromium backends; use an independent same-runtime reference.
      context.globalAlpha = opacity; context.fillStyle = color; context.fillRect(40, y, 250, height);
      return canvas.toDataURL();
    }, { source, y: actual.y, height, color: mark.color, opacity: mark.opacity! });
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(reference);
    await page.getByRole('button', { name: '删除选中标注', exact: true }).click();
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, savedPath);
    page.once('dialog', async dialog => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('放弃未导出的修改');
      await dialog.accept();
    });
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(reference);
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, pngPath);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存');
    expect(await app.evaluate(({ nativeImage }, { path, reference }) => {
      const actual = nativeImage.createFromPath(path), expected = nativeImage.createFromDataURL(reference);
      return actual.getSize().width === 400 && actual.getSize().height === 300 && actual.toBitmap().equals(expected.toBitmap());
    }, { path: pngPath, reference })).toBe(true);
  } finally { await finish(app, root); }
});
