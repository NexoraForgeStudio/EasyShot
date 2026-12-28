import { test, expect, _electron as electron } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openHomeDrawer, openMoreMenu, openProject, openOcrViewer, closeOcrViewer, saveImageFile, setMinimumSize } from './annotation-fixture';

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

test('frame pixels, redaction coordinates and portable editable project survive restart', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-project-'));
  let app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    let page = await app.firstWindow();
    await openHomeDrawer(page);
    await expect(page.getByRole('button', { name: '打开项目', exact: true })).toBeVisible();
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 240; c.height = 160;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 240, 160); return c.toDataURL();
    });
    const input = join(root, 'input.png'), project = join(root, 'portable.easyshot'), output = join(root, 'out.png');
    await writeFile(input, Buffer.from(png.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    await page.getByRole('button', { name: '#ffffff', exact: true }).click();
    await page.getByLabel('背景颜色', { exact: true }).fill('#102030');
    await setInput(page.getByLabel('画面留白', { exact: true }), '40');
    await expect(page.getByTestId('image-dimensions')).toHaveText('320 × 240 px');
    const canvas = page.getByLabel('截图编辑画布');
    const pixel = (x: number, y: number) => canvas.evaluate((c, p) => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(p.x,p.y,1,1).data], { x,y });
    await expect.poll(() => pixel(5,5)).toEqual([16,32,48,255]);
    await expect.poll(() => pixel(50,50)).toEqual([255,255,255,255]);
    await page.getByRole('button', { name: '关闭背景面板', exact: true }).click();
    await page.getByRole('button', { name: '打码', exact: true }).click();
    const bounds = await canvas.boundingBox(); if (!bounds) throw new Error('Missing frame canvas');
    await page.mouse.move(bounds.x + bounds.width * 60/320, bounds.y + bounds.height * 60/240);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 100/320, bounds.y + bounds.height * 100/240);
    await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await expect.poll(() => pixel(80,80)).toEqual([23,23,23,255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(80,80)).toEqual([255,255,255,255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
    })).toEqual({ width: 320, height: 240 });
    const pinOpened = app.waitForEvent('window');
    // Pin as a sticker and Recognize text left the hidden sidebar for the header's more menu, so one opening serves both.
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '置顶贴图', exact: true }).click();
    const pin = await pinOpened;
    const pinData = await pin.evaluate(async () => {
      const r = await window.easyshot.toolWindowData(); if (!r.ok) throw new Error(r.error); return r.value;
    });
    expect([pinData.imageWidth, pinData.imageHeight]).toEqual([320,240]);
    expect((await pin.evaluate(() => window.easyshot.openProject())).ok).toBe(false);
    await pin.getByRole('button', { name: '关闭贴图', exact: true }).click();
    await app.evaluate(({ ipcMain, nativeImage }) => {
      ipcMain.removeHandler('easyshot:ocr');
      ipcMain.handle('easyshot:ocr', (_event, png) => {
        const image = nativeImage.createFromDataURL(png), size = image.getSize();
        const pixel = [...image.toBitmap().subarray((80 * size.width + 80) * 4, (80 * size.width + 80) * 4 + 4)];
        return { ok: true, value: { text: `${size.width}x${size.height}:${pixel.join(',')}`, confidence: 100 } };
      });
    });
    await page.getByRole('button', { name: '识别文字', exact: true }).click();
    const viewer = await openOcrViewer(app);
    await expect(viewer.locator('.ocr-viewer-text')).toHaveText('320x240:23,23,23,255');
    await closeOcrViewer(app);
    await page.locator('.editor-more:has(.editor-more-menu) > summary').click();
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    for (const [name, value] of [['裁剪横向位置','20'],['裁剪纵向位置','10'],['裁剪宽度','160'],['裁剪高度','100']]) {
      await page.getByLabel(name, { exact: true }).fill(value);
    }
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 180 px');
    await page.getByRole('button', { name: '恢复原图范围', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('320 × 240 px');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, project);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(project, 'utf8'));
    expect(saved.document.annotations).toHaveLength(1);
    expect(saved.document.frame.padding).toBe(40);
    await rm(input);
    await app.close();
    app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'fresh-data') } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, project);
    await openProject(page);
    await expect(page.getByTestId('image-dimensions')).toHaveText('320 × 240 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    const reopened = page.getByLabel('截图编辑画布');
    await expect.poll(() => reopened.evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(80,80,1,1).data])).toEqual([23,23,23,255]);
    await expect(page.getByRole('status')).toContainText('项目保留原图');
    await page.getByRole('button', { name: '删除标注 1', exact: true }).click();
    await expect.poll(() => reopened.evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(80,80,1,1).data])).toEqual([255,255,255,255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => reopened.evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(80,80,1,1).data])).toEqual([23,23,23,255]);
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const b = await reopened.boundingBox(); if (!b) throw new Error('Missing reopened canvas');
    await page.mouse.move(b.x+b.width*0.6,b.y+b.height*0.5); await page.mouse.down();
    await page.mouse.move(b.x+b.width*0.8,b.y+b.height*0.7); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(), output)).toEqual({ width: 320, height: 240 });
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    const padding = page.getByLabel('画面留白', { exact: true });
    await setInput(padding, '513');
    await expect(padding).toHaveValue('200');
    await expect(page.getByTestId('image-dimensions')).toHaveText('640 × 560 px');
    await setInput(padding, '40');
    await expect(page.getByTestId('image-dimensions')).toHaveText('320 × 240 px');
    await page.getByRole('button', { name: '透明', exact: true }).click();
    await setInput(page.getByLabel('画面圆角', { exact: true }), '20');
    await expect.poll(() => reopened.evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.getImageData(40,40,1,1).data[3])).toBeLessThan(255);
    await setInput(page.getByLabel('阴影强度', { exact: true }), '1');
    await expect.poll(() => reopened.evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.getImageData(0,0,1,1).data[3])).toBe(0);
    await expect.poll(() => reopened.evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.getImageData(40,40,1,1).data[3])).toBeLessThan(255);
    await expect.poll(() => reopened.evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.getImageData(35,120,1,1).data[3])).toBeGreaterThan(0);
    await page.getByRole('button', { name: '柔和青绿', exact: true }).click();
    await page.getByLabel('渐变起始色', { exact: true }).fill('#ff0000');
    await page.getByLabel('渐变终点色', { exact: true }).fill('#0000ff');
    await expect.poll(() => reopened.evaluate(c => {
      const ctx = (c as HTMLCanvasElement).getContext('2d')!;
      const start = ctx.getImageData(5,5,1,1).data, end = ctx.getImageData(315,5,1,1).data;
      return start[0] > end[0] && start[2] < end[2];
    })).toBe(true);
    await setMinimumSize(app, page);
    // The sidebar this bar used to sit under is gone with the library rebuild; the editor's own footer
    // is now the lowest chrome, so at the app's minimum size its lower edge still has to be on screen.
    expect(await page.locator('.editor-footer').evaluate(element => element.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('framed-editor.png') });
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});

test('project cancellation and invalid versions never replace the editor or overwrite an existing file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-project-errors-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root,'data') } });
  try {
    const page = await app.firstWindow();
    expect(await page.evaluate(() => typeof window.easyshot.openProject)).toBe('function');
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    expect(await page.evaluate(() => window.easyshot.openProject())).toEqual({ ok: true, value: null });
    const path = join(root, 'invalid.easyshot');
    await writeFile(path, '{"format":"easyshot","version":999}');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    // The window reads the library here, so the refusal is reached with the rail's own button rather than
    // with the fixture's openProject, which would wait for a drawer this rejected file never opens. The rail
    // keeps that button folded under More actions, so the drawer is opened by its own attribute first.
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('版本');
    await expect(page.getByLabel('截图编辑画布')).toHaveCount(0);
    expect(await readFile(path,'utf8')).toBe('{"format":"easyshot","version":999}');
    const mismatch = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1; c.height = 1;
      return window.easyshot.saveProject({ format: 'easyshot', version: 1, name: 'Invalid metadata',
        document: { source: c.toDataURL(), width: 2, height: 1, crop: { x: 0, y: 0, width: 2, height: 1 }, annotations: [] } });
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error).toContain('尺寸');
    expect(await readFile(path,'utf8')).toBe('{"format":"easyshot","version":999}');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
