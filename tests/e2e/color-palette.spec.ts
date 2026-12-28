import { test, expect, _electron as electron } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, drag, pixel, saveImageFile } from './annotation-fixture';

test('controlled screen result exports exact full pixels and favorites survive an actual application restart', async () => {
  let { app, page, root } = await setup(false, false, []);
  try {
    await page.evaluate(() => {
      Object.defineProperty(window, 'EyeDropper', { configurable: true, value: class {
        async open() { return { sRGBHex: '#1234AB' }; }
      } });
    });
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const newColor = page.getByRole('group', { name: '标注颜色设置', exact: true });
    await newColor.locator('summary').click();
    await newColor.getByRole('button', { name: '屏幕取色：标注颜色', exact: true }).click();
    await expect(page.getByLabel('标注颜色', { exact: true })).toHaveValue('#1234ab');
    await newColor.locator('summary').click();
    await newColor.getByRole('button', { name: '收藏标注颜色', exact: true }).click();
    await expect(newColor.getByRole('button', { name: '收藏标注颜色', exact: true })).toHaveText('已收藏');
    await newColor.locator('summary').click();
    expect(JSON.parse(await readFile(join(root, 'color-palette.json'), 'utf8'))).toEqual({ version: 1, colors: ['#1234ab'] });
    await drag(page, [40, 40], [140, 100]);
    await expect.poll(() => pixel(page, 80, 40)).toEqual([18, 52, 171, 255]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const group = page.getByRole('group', { name: '对象颜色设置', exact: true });
    await expect(group.getByLabel('对象颜色', { exact: true })).toHaveValue('#1234ab');
    const projectPath = join(root, 'favorite-color.easyshot'), pngPath = join(root, 'favorite-color.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, projectPath);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(projectPath, 'utf8')).document.annotations[0].color).toBe('#1234ab');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, pngPath);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存');
    const actual = await app.evaluate(({ nativeImage }, path) => {
      const bytes = nativeImage.createFromPath(path).toBitmap(), offset = (40 * 400 + 80) * 4;
      return [...bytes.subarray(offset, offset + 4)];
    }, pngPath);
    expect(actual).toEqual([171, 52, 18, 255]);
    const bitmap = await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).toBitmap().toString('base64'), pngPath);
    const reference = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, 400, 300);
      context.strokeStyle = '#1234ab'; context.lineWidth = 6; context.lineJoin = 'round'; context.strokeRect(40, 40, 100, 60);
      return [...context.getImageData(0, 0, 400, 300).data];
    });
    const rgba = Buffer.from(bitmap, 'base64');
    for (let i = 0; i < rgba.length; i += 4) [rgba[i], rgba[i + 2]] = [rgba[i + 2], rgba[i]];
    expect(rgba.equals(Buffer.from(reference))).toBe(true);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await expect.poll(async () => {
      const result = await page.evaluate(() => window.easyshot.colorPalette());
      return result.ok ? result.value : result.error;
    }).toEqual(['#1234ab']);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, projectPath);
    await openProject(page);
    const palette = page.getByRole('group', { name: '标注颜色设置', exact: true });
    await palette.locator('summary').click();
    await palette.getByRole('button', { name: '使用收藏颜色 #1234ab', exact: true }).click();
    await expect(palette.getByLabel('标注颜色', { exact: true })).toHaveValue('#1234ab');
  } finally { await finish(app, root); }
});

test('favorite colors in a selected annotation commit on click, then undo and redo preserve pixels', async () => {
  const { app, page, root } = await setup();
  try {
    await page.evaluate(async () => {
      const result = await window.easyshot.saveFavoriteColor('#abcdef');
      if (!result.ok) throw new Error(result.error);
    });
    await page.reload();
    await openProject(page);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const group = page.getByRole('group', { name: '对象颜色设置', exact: true });
    await group.locator('summary').click();
    await group.getByRole('button', { name: '使用收藏颜色 #abcdef', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 40)).toEqual([171, 205, 239, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 40)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 40)).toEqual([171, 205, 239, 255]);
    await group.getByRole('button', { name: '删除收藏颜色 #abcdef', exact: true }).click();
    await expect(group.getByRole('button', { name: '使用收藏颜色 #abcdef', exact: true })).toHaveCount(0);
    expect(await pixel(page, 80, 40)).toEqual([171, 205, 239, 255]);
    expect(JSON.parse(await readFile(join(root, 'color-palette.json'), 'utf8')).colors).toEqual([]);
  } finally { await finish(app, root); }
});
