import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation } from '../../src/shared/model';
import { openProject, setup, finish, drag, pixel, openBackgroundPanel, closeBackgroundPanel, saveImageFile } from './annotation-fixture';

async function mirroredPng(page: Page, original: string, horizontal: boolean, vertical: boolean) {
  return page.evaluate(async ({ original, horizontal, vertical }) => {
    const image = new Image(); image.src = original; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!; context.drawImage(image, 0, 0);
    const source = context.getImageData(0, 0, canvas.width, canvas.height), output = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const target = (y * canvas.width + x) * 4;
      const input = ((vertical ? canvas.height - 1 - y : y) * canvas.width + (horizontal ? canvas.width - 1 - x : x)) * 4;
      output.data.set(source.data.subarray(input, input + 4), target);
    }
    context.putImageData(output, 0, 0); return canvas.toDataURL();
  }, { original, horizontal, vertical });
}

// The largest single-channel difference between two rendered compositions.
async function maxDelta(page: Page, actual: string, reference: string) {
  return page.evaluate(async ({ actual, reference }) => {
    const load = async (data: string) => {
      const image = new Image(); image.src = data; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d', { willReadFrequently: true })!; context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height);
    };
    const a = await load(actual), b = await load(reference);
    if (a.width !== b.width || a.height !== b.height) return 1000;
    let worst = 0;
    for (let i = 0; i < a.data.length; i += 4) worst = Math.max(worst,
      Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3]));
    return worst;
  }, { actual, reference });
}

test('whole composition mirrors alpha, text, privacy and background pixels through undo, clipboard, PNG and v10 reopen', async () => {
  const layers: Annotation[] = [
    { id: 'text', type: 'text', x: 60, y: 180, width: 0, height: 0, color: '#1234ab', stroke: 5, text: 'FLIP', rotation: 17 },
    { id: 'ellipse', type: 'ellipse', x: 240, y: 160, width: 50, height: 40, color: '#e45b34', stroke: 4, filled: true },
    { id: 'mask', type: 'redact', x: 140, y: 100, width: 80, height: 50, color: '#171717', stroke: 4 },
    { id: 'highlight', type: 'highlight', x: 145, y: 105, width: 60, height: 30, color: '#ffe066', stroke: 4, opacity: 0.35 },
    { id: 'spotlight', type: 'spotlight', x: 50, y: 50, width: 180, height: 130, color: '#ffffff', stroke: 4 },
  ];
  const { app, page, root, path, project } = await setup(true, false, []);
  try {
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toHaveCount(1);
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#538d4e'; context.fillRect(20, 20, 320, 240);
      context.clearRect(30, 30, 50, 60);
      context.fillStyle = '#d43e7277'; context.fillRect(250, 40, 60, 80);
      context.fillStyle = '#1249ba'; context.fillRect(30, 200, 120, 40);
      return canvas.toDataURL();
    });
    const loaded = { ...project, version: 9, document: { ...project.document, source, annotations: layers,
      frame: { background: 'transparent', color: '#ffffff', colorEnd: '#087f72', padding: 24, radius: 14, shadow: 'soft' },
      spotlightOpacity: 0.6 } };
    await writeFile(path, JSON.stringify(loaded));
    await openProject(page);
    await expect.poll(() => pixel(page, 154, 104)).toEqual([23, 23, 23, 255]);
    const canvas = page.getByLabel('截图编辑画布'), original = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    expect(await canvas.evaluate(c => {
      const canvas = c as HTMLCanvasElement, data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      return data.some((value, index) => index % 4 === 3 && value > 0 && value < 255);
    })).toBe(true);
    const references = {
      horizontal: await mirroredPng(page, original, true, false),
      both: await mirroredPng(page, original, true, true),
      vertical: await mirroredPng(page, original, false, true),
    };
    async function matches(reference: string) {
      await expect.poll(async () => app.evaluate(({ nativeImage }, { actual, reference }) =>
        nativeImage.createFromDataURL(actual).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()),
      { actual: await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL()), reference })).toBe(true);
    }
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click(); await matches(references.horizontal);
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click(); await matches(references.both);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await matches(references.horizontal);
    await page.getByRole('button', { name: '重做', exact: true }).click(); await matches(references.both);
    const png = join(root, 'mirrored.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(png);
    expect(await app.evaluate(({ nativeImage }, { path, reference }) =>
      nativeImage.createFromPath(path).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()),
    { path: png, reference: references.both })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, reference) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap());
    }, references.both)).toBe(true);
    const saved = join(root, 'mirrored.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.version).toBe(10);
    expect(stored.document).toEqual({ ...loaded.document, flip: { horizontal: true, vertical: true } });
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, saved);
    await openProject(page);
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '垂直翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await matches(references.both);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click(); await matches(references.vertical);
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click(); await matches(original);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click(); await matches(references.horizontal);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: '垂直翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await matches(original);
    await openBackgroundPanel(page);
    // The gallery's only gradient carries the 48 px frame, so restore the geometry this test measures on.
    await page.getByRole('button', { name: '柔和青绿', exact: true }).click();
    await page.getByLabel('画面留白', { exact: true }).fill('24');
    await page.getByLabel('画面圆角', { exact: true }).fill('14');
    await page.getByLabel('阴影强度', { exact: true }).fill('1');
    await expect(page.getByTestId('image-dimensions')).toHaveText('368 × 288 px');
    await expect.poll(async () => (await pixel(page, 0, 0))[3]).toBe(255);
    expect(await pixel(page, 0, 0)).not.toEqual(await pixel(page, 367, 287));
    const gradient = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await closeBackgroundPanel(page);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    const reference = await mirroredPng(page, gradient, true, false);
    // Skia re-dithers the wallpaper gradient by one level per channel on every repaint pass, and the
    // same pixels move again when the flip is undone, so the mirrored gradient is checked at that
    // measured tolerance. The geometry itself is exact: no pixel ever differs by more than one level.
    await expect.poll(async () => (await maxDelta(page, await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL()), reference)))
      .toBeLessThanOrEqual(1);
  } finally { await finish(app, root); }
});

test('mirrored creation, selection, keyboard, path handles and crop use the displayed direction at minimum size', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toHaveCount(1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    const unpressed = await page.getByRole('button', { name: '水平翻转成图', exact: true }).evaluate(element => getComputedStyle(element).backgroundColor);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.getByRole('button', { name: '水平翻转成图', exact: true }).evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(unpressed);
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [260, 40], [360, 100]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(1);
    await page.getByLabel('截图编辑画布').press('v'); await drag(page, [300, 40], [300, 40]);
    await expect(page.getByRole('region', { name: '选中标注属性' })).toBeVisible();
    const corner = page.getByRole('button', { name: '左上缩放控制点', exact: true });
    const initialCorner = await corner.boundingBox(); if (!initialCorner) throw new Error('Mirrored corner missing');
    await corner.press('ArrowLeft');
    await expect.poll(async () => (await corner.boundingBox())!.x).toBeLessThan(initialCorner.x);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右转 90°', exact: true }).click();
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('270');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('截图编辑画布').press('ArrowRight');
    await drag(page, [300, 40], [310, 50]);
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '直线', exact: true }).click();
    await drag(page, [50, 40], [150, 40]);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    const handle = page.getByRole('button', { name: '路径节点控制点', exact: true });
    const before = await handle.boundingBox(); if (!before) throw new Error('Mirrored node handle missing');
    await handle.press('ArrowRight');
    await expect.poll(async () => (await handle.boundingBox())!.x).toBeGreaterThan(before.x);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await drag(page, [20, 20], [220, 180]);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    const saved = join(root, 'interactions.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.version).toBe(10);
    expect(stored.document.crop).toEqual({ x: 180, y: 120, width: 200, height: 160 });
    expect(stored.document.annotations[0].x).toBeCloseTo(29, 3);
    expect(stored.document.annotations[0].y).toBeCloseTo(50, 3);
    expect(stored.document.annotations[1].x).toBeCloseTo(349, 3);
    expect(stored.document.annotations[1].end.x).toBeCloseTo(250, 3);
    expect(stored.document.annotations[1].end.y).toBeCloseTo(260, 3);
    const controls = page.getByRole('region', { name: '成图翻转', exact: true });
    await controls.scrollIntoViewIfNeeded();
    await expect(controls.getByRole('button', { name: '水平翻转成图', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(controls.getByRole('button', { name: '垂直翻转成图', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('image-flip-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('mirrored inline input and independent image layout retain original assets, visual movement and editable v10 persistence', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [340, 100], [340, 100]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await expect(input).toBeFocused();
    await input.fill('Editable\nFLIP');
    const inputBox = await input.boundingBox(); if (!inputBox) throw new Error('Mirrored text input missing');
    await page.mouse.click(inputBox.x + inputBox.width / 2, inputBox.y + inputBox.height / 2);
    await expect(input).toBeFocused();
    await expect(page.getByRole('button', { name: '水平翻转成图', exact: true })).toBeDisabled();
    await input.press('Control+Enter');
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '编辑画布文字', exact: true }).click();
    await expect(input).toHaveValue('Editable\nFLIP');
    await input.fill('Cancelled'); await input.press('Escape');
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    const release = await page.getByLabel('截图编辑画布').evaluate(element => {
      const canvas = element as HTMLCanvasElement, bounds = canvas.getBoundingClientRect();
      const source = document.createElement('canvas'); source.width = 80; source.height = 60;
      const context = source.getContext('2d')!; context.fillStyle = '#087f72'; context.fillRect(0, 0, 80, 60);
      const bytes = Uint8Array.from(atob(source.toDataURL().split(',')[1]), char => char.charCodeAt(0));
      const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File([bytes], 'mirrored.png', { type: 'image/png' }));
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer,
        clientX: bounds.left + 250 * bounds.width / canvas.width, clientY: bounds.top + 180 * bounds.height / canvas.height });
      element.dispatchEvent(event);
      return { x: 400 - (event.clientX - bounds.left) * canvas.width / bounds.width, y: 300 - (event.clientY - bounds.top) * canvas.height / bounds.height };
    });
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => pixel(page, 220, 150)).toEqual([8, 127, 114, 255]);
    const selection = page.getByTestId('image-layer-selection'), before = await selection.boundingBox();
    if (!before) throw new Error('Mirrored image overlay missing');
    await page.getByRole('button', { name: '图片右移', exact: true }).click();
    await expect.poll(async () => (await selection.boundingBox())!.x).toBeGreaterThan(before.x);
    await page.getByLabel('截图编辑画布').press('ArrowDown');
    await drag(page, [220, 150], [230, 160]);
    await page.getByRole('button', { name: '图片右转 90°', exact: true }).click();
    await expect(page.getByLabel('图片旋转角度', { exact: true })).toHaveValue('90');
    const output = join(root, 'flip-layout.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(output, 'utf8'));
    expect(stored.version).toBe(10);
    expect(stored.document.annotations[0]).toMatchObject({ type: 'text', text: 'Editable\nFLIP' });
    expect(stored.document.annotations[0].x).toBeCloseTo(60, 3);
    expect(stored.document.annotations[0].y).toBeCloseTo(100, 3);
    expect(stored.document.imageLayers[1]).toMatchObject({ width: 80, height: 60, rotation: 90, scale: 1 });
    expect(stored.document.imageLayers[1].x).toBeCloseTo(release.x - 11, 3);
    expect(stored.document.imageLayers[1].y).toBeCloseTo(release.y - 11, 3);
    expect(stored.document.flip).toEqual({ horizontal: true, vertical: true });
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, output);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});
