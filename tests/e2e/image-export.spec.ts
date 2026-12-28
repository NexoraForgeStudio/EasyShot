import { test, expect } from '@playwright/test';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { backToLibrary, setup, finish, openBackgroundPanel, closeBackgroundPanel, saveImageFile } from './annotation-fixture';

test('save shortcut follows JPEG settings and opening another image resets format, dimensions and ratio defaults', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await page.getByLabel('导出格式', { exact: true }).selectOption('jpeg');
    await page.getByLabel('保持导出比例', { exact: true }).uncheck();
    await page.getByLabel('导出宽度', { exact: true }).fill('123');
    await page.getByLabel('导出高度', { exact: true }).fill('77');
    const output = join(root, 'shortcut.JPEG');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText(output);
    expect(await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(), output)).toEqual({ width: 123, height: 77 });
    expect((await readFile(output)).subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]));
    const input = join(root, 'next.png');
    await writeFile(input, Buffer.from(project.document.source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    // A second image replaces the document, and Import image lives in the sidebar the editor hides, so the
    // fresh capture is started from the library; the export drafts must reset when it opens.
    await backToLibrary(page);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('png');
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('400');
    await expect(page.getByLabel('导出高度', { exact: true })).toHaveValue('300');
    await expect(page.getByLabel('保持导出比例', { exact: true })).toBeChecked();
    await page.getByLabel('导出格式', { exact: true }).selectOption('jpeg');
    await expect(page.getByLabel('JPEG 质量', { exact: true })).toHaveValue('90');
    await expect(page.getByLabel('JPEG 透明底色', { exact: true })).toHaveValue('#ffffff');
  } finally { await finish(app, root); }
});

test('default PNG keeps full pixels and resized PNG matches an independent complete raster without changing project or clipboard', async () => {
  const { app, page, root, project } = await setup(true);
  try {
    await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('png');
    await expect(page.getByLabel('保持导出比例', { exact: true })).toBeChecked();
    const canvas = page.getByLabel('截图编辑画布'), preview = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const full = join(root, 'native.png'), small = join(root, 'small.png'), saved = join(root, 'unchanged.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, full);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { path, reference }) => nativeImage.createFromPath(path).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()), { path: full, reference: preview })).toBe(true);
    await page.getByLabel('导出宽度', { exact: true }).fill('184');
    await expect(page.getByLabel('导出高度', { exact: true })).toHaveValue('144');
    const reference = await page.evaluate(() => {
      const input = document.querySelector('canvas[aria-label="截图编辑画布"]') as HTMLCanvasElement;
      const c = document.createElement('canvas'); c.width = 184; c.height = 144;
      const ctx = c.getContext('2d', { willReadFrequently: true })!; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(input, 0, 0, 184, 144); return c.toDataURL();
    });
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, small);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(small);
    expect(await app.evaluate(({ nativeImage }, { path, reference }) => {
      const image = nativeImage.createFromPath(path);
      return { size: image.getSize(), equal: image.toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()) };
    }, { path: small, reference })).toEqual({ size: { width: 184, height: 144 }, equal: true });
    expect(await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(preview);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, reference) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      return { size: image.getSize(), equal: image.toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()) };
    }, preview)).toEqual({ size: { width: 368, height: 288 }, equal: true });
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(saved, 'utf8')).document).toEqual(project.document);
  } finally { await finish(app, root); }
});

test('JPEG uses chosen matte, quality and exact dimensions with real JPEG bytes while preview alpha stays intact', async () => {
  const { app, page, root } = await setup(true);
  try {
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '透明', exact: true }).click();
    await page.getByLabel('画面圆角', { exact: true }).fill('16');
    await page.getByLabel('阴影强度', { exact: true }).fill('1');
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    await closeBackgroundPanel(page);
    const canvas = page.getByLabel('截图编辑画布');
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data[3])).toBe(0);
    const preview = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.getByLabel('导出宽度', { exact: true }).fill('736');
    const transparentReference = await page.evaluate(() => {
      const input = document.querySelector('canvas[aria-label="截图编辑画布"]') as HTMLCanvasElement;
      const c = document.createElement('canvas'); c.width = 736; c.height = 576;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.imageSmoothingQuality = 'high'; ctx.drawImage(input, 0, 0, 736, 576); return c.toDataURL();
    });
    const transparent = join(root, 'transparent.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, transparent);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(transparent);
    expect(await app.evaluate(({ nativeImage }, { path, reference }) => {
      const image = nativeImage.createFromPath(path);
      return { size: image.getSize(), alpha: image.toBitmap()[3], equal: image.toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()) };
    }, { path: transparent, reference: transparentReference })).toEqual({ size: { width: 736, height: 576 }, alpha: 0, equal: true });
    await page.getByLabel('导出格式', { exact: true }).selectOption('jpeg');
    await page.getByLabel('JPEG 透明底色', { exact: true }).fill('#2060a0');
    await page.getByLabel('导出宽度', { exact: true }).fill('184');
    const bytes: Buffer[] = [];
    for (const quality of [20, 95]) {
      await page.getByLabel('JPEG 质量', { exact: true }).fill(String(quality));
      const reference = await page.evaluate(quality => {
        const input = document.querySelector('canvas[aria-label="截图编辑画布"]') as HTMLCanvasElement;
        const c = document.createElement('canvas'); c.width = 184; c.height = 144;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.fillStyle = '#2060a0'; ctx.fillRect(0, 0, 184, 144);
        ctx.imageSmoothingQuality = 'high'; ctx.drawImage(input, 0, 0, 184, 144);
        return c.toDataURL('image/jpeg', quality / 100);
      }, quality);
      const requested = join(root, `quality-${quality}.png`), actual = join(root, `quality-${quality}.jpg`);
      await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, requested);
      await saveImageFile(page);
      await expect(page.getByRole('status')).toContainText(actual);
      const file = await readFile(actual); bytes.push(file);
      expect(file.subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]));
      expect(file.subarray(-2)).toEqual(Buffer.from([255, 217]));
      expect(file.equals(Buffer.from(reference.split(',')[1], 'base64'))).toBe(true);
      expect(await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(), actual)).toEqual({ width: 184, height: 144 });
    }
    expect(bytes[1].length).toBeGreaterThan(bytes[0].length);
    expect(await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(preview);
  } finally { await finish(app, root); }
});

test('unlocking ratio permits exact dimensions and changing crop resets output size without recording settings in undo', async ({}, info) => {
  const { app, page, root } = await setup(true, false, []);
  try {
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1000, 700); });
    await page.getByLabel('保持导出比例', { exact: true }).uncheck();
    await page.getByLabel('导出宽度', { exact: true }).fill('200');
    await page.getByLabel('导出高度', { exact: true }).fill('80');
    const output = join(root, 'stretched');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(`${output}.png`);
    expect(await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(), `${output}.png`)).toEqual({ width: 200, height: 80 });
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    for (const [name, value] of [['裁剪横向位置', '0'], ['裁剪纵向位置', '0'], ['裁剪宽度', '200'], ['裁剪高度', '120']]) await page.getByLabel(name, { exact: true }).fill(value);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('248');
    await expect(page.getByLabel('导出高度', { exact: true })).toHaveValue('168');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('368');
    await page.getByLabel('保持导出比例', { exact: true }).check();
    await page.getByLabel('导出高度', { exact: true }).fill('101');
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('129');
    await page.getByRole('button', { name: '恢复原始导出尺寸', exact: true }).click();
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('368');
    await page.getByLabel('导出格式', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('image-export-controls.png') });
  } finally { await finish(app, root); }
});

test('invalid output dimensions and quality report errors before allocation or save dialog and preserve dirty edits', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await openBackgroundPanel(page);
    // Any background change now commits as it is made, which is what makes the document dirty here.
    await page.getByRole('button', { name: '柔和青绿', exact: true }).click();
    await closeBackgroundPanel(page);
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('Invalid export must not open dialog'); }; });
    await page.getByLabel('保持导出比例', { exact: true }).uncheck();
    for (const [width, height, message] of [['0', '300', '30000'], ['30001', '1', '30000'], ['10000', '8001', '8000 万']]) {
      await page.getByLabel('导出宽度', { exact: true }).fill(width);
      await page.getByLabel('导出高度', { exact: true }).fill(height);
      await saveImageFile(page);
      await expect(page.getByRole('alert')).toContainText(message);
      await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '恢复原始导出尺寸', exact: true }).click();
    await page.getByLabel('导出格式', { exact: true }).selectOption('jpeg');
    await page.getByLabel('JPEG 质量', { exact: true }).fill('0');
    await saveImageFile(page);
    await expect(page.getByRole('alert')).toContainText('质量');
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('cancelled export and atomic destination failure preserve previous bytes and dirty state; malformed IPC never opens dialog', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '柔和青绿', exact: true }).click();
    await closeBackgroundPanel(page);
    const path = join(root, 'keep.png'); await writeFile(path, 'previous bytes');
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => {
        Reflect.set(globalThis, '__cancelledExports', (Reflect.get(globalThis, '__cancelledExports') as number | undefined ?? 0) + 1);
        return { canceled: true, filePath: path };
      };
    }, path);
    await saveImageFile(page);
    // The redesign removed the panel's Save PNG button, so the claim that a cancelled export leaves the action
    // available is read from the route that replaced it: ⌘/Ctrl S still reaches the native dialog.
    expect(await app.evaluate(() => Reflect.get(globalThis, '__cancelledExports'))).toBe(1);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    expect(await readFile(path, 'utf8')).toBe('previous bytes');
    const directory = join(root, 'blocked.png'); await mkdir(directory);
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, directory);
    await saveImageFile(page);
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    expect((await readdir(root)).filter(p => p.endsWith('.tmp'))).toEqual([]);
    expect(await readFile(path, 'utf8')).toBe('previous bytes');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('Malformed export reached dialog'); }; });
    const results = await page.evaluate(async () => {
      const png = (document.querySelector('canvas[aria-label="截图编辑画布"]') as HTMLCanvasElement).toDataURL();
      return Promise.all([
        window.easyshot.saveImage(png, { format: 'jpeg', width: 496, height: 396 }),
        window.easyshot.saveImage(png, { format: 'png', width: 1, height: 1 }),
        window.easyshot.saveImage('data:image/jpeg;base64,/9j/2Q==', { format: 'jpeg', width: 1, height: 1 }),
      ]);
    });
    expect(results.every(r => !r.ok)).toBe(true);
    for (const r of results) if (!r.ok) expect(r.error).not.toContain('reached dialog');
  } finally { await finish(app, root); }
});
