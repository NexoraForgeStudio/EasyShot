import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, drag, saveImageFile } from './annotation-fixture';

const canvasPng = (page: Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
const input = (page: Page, label: string) => page.getByLabel(`裁剪${label}`, { exact: true });
async function fields(page: Page) {
  return Promise.all(['横向位置', '纵向位置', '宽度', '高度'].map(async label => Number(await input(page, label).inputValue())));
}

test('crop presets stage exact linked integer dimensions, preserve originals through undo and export independent pixels', async () => {
  const { app, page, root, path, project } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await expect(page.getByLabel('裁剪比例', { exact: true })).toHaveValue('free');
    await expect(page.getByLabel('吸附图像边缘', { exact: true })).not.toBeChecked();
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const c = canvas.getContext('2d', { willReadFrequently: true })!, data = c.createImageData(400, 300);
      for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
        const index = (y * 400 + x) * 4;
        data.data.set([x % 256, y % 256, (x + y) % 256, 255], index);
      }
      c.putImageData(data, 0, 0); return canvas.toDataURL();
    });
    await writeFile(path, JSON.stringify({ ...project, document: { ...project.document, source } }));
    await openProject(page);
    await expect.poll(() => canvasPng(page)).toBe(source);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    const presets = page.getByLabel('裁剪比例', { exact: true });
    for (const [aspect, expected] of [
      ['1:1', [0, 0, 300, 300]], ['4:3', [0, 0, 400, 300]], ['16:9', [0, 0, 400, 225]],
      ['9:16', [0, 0, 162, 288]], ['original', [0, 0, 400, 300]],
    ] as [string, number[]][]) {
      await presets.selectOption('free');
      await input(page, '宽度').fill('400'); await input(page, '高度').fill('300');
      await presets.selectOption(aspect);
      expect(await fields(page)).toEqual(expected);
      expect(await canvasPng(page)).toBe(source);
      await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    }
    await presets.selectOption('4:3');
    await input(page, '横向位置').fill('40'); await input(page, '纵向位置').fill('30');
    await input(page, '宽度').fill('101');
    await expect(input(page, '高度')).toHaveValue('75');
    await expect(page.getByTestId('crop-preview-size')).toHaveText('待应用：100 × 75 px');
    const reference = await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 75;
      canvas.getContext('2d', { willReadFrequently: true })!.drawImage(image, -40, -30); return canvas.toDataURL();
    }, source);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect.poll(() => canvasPng(page)).toBe(reference);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => canvasPng(page)).toBe(source);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => canvasPng(page)).toBe(reference);
    const png = join(root, 'crop.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(png);
    expect(await app.evaluate(({ nativeImage }, { png, reference }) =>
      nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()), { png, reference })).toBe(true);
    const saved = join(root, 'crop.easyshot');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.version).toBe(1);
    expect(stored.document).toEqual({ ...project.document, source, crop: { x: 40, y: 30, width: 100, height: 75 } });
    await app.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] }); }, saved);
    await openProject(page);
    await expect.poll(() => canvasPng(page)).toBe(reference);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByRole('button', { name: '恢复原图范围', exact: true }).click();
    await expect.poll(() => canvasPng(page)).toBe(source);
  } finally { await finish(app, root); }
});

for (const minimum of [false, true]) test(`snapping uses eight CSS pixels, content edges and mirrored reverse drags (${minimum ? 'minimum' : 'normal'} window)`, async () => {
  const { app, page, root } = await setup(true, false, []);
  try {
    if (minimum) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('吸附图像边缘', { exact: true }).check();
    const canvas = page.getByLabel('截图编辑画布');
    const box = await canvas.boundingBox(); if (!box) throw new Error('Missing crop surface');
    const insetX = 24 * box.width / 368, insetY = 24 * box.height / 288;
    const from = { x: box.x + insetX + 7, y: box.y + insetY + 7 };
    const to = { x: box.x + box.width - insetX - 7, y: box.y + box.height - insetY - 7 };
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
    expect(await fields(page)).toEqual([0, 0, 320, 240]);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    // Applying the unchanged visible crop must not add history beyond the two flips.
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '垂直翻转成图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByLabel('吸附图像边缘', { exact: true }).uncheck();
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
    const unsnapped = await fields(page);
    expect(unsnapped[0]).toBeGreaterThan(0); expect(unsnapped[1]).toBeGreaterThan(0);
    expect(unsnapped[2]).toBeLessThan(320); expect(unsnapped[3]).toBeLessThan(240);
    await page.getByLabel('吸附图像边缘', { exact: true }).check();
    await page.mouse.move(from.x + 2, from.y + 2); await page.mouse.down();
    await page.mouse.move(to.x - 2, to.y - 2, { steps: 4 }); await page.mouse.up();
    const outsideThreshold = await fields(page);
    expect(outsideThreshold[0]).toBeGreaterThan(0); expect(outsideThreshold[1]).toBeGreaterThan(0);
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('16:9');
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
    expect(await fields(page)).toEqual([0, 60, 320, 180]);
  } finally { await finish(app, root); }
});

test('invalid numeric input is explicit and canceled or lost-capture crops do not leave partial pending selections', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('16:9');
    await input(page, '宽度').fill('');
    await expect(page.getByTestId('crop-error')).not.toBeEmpty();
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('裁剪');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await input(page, '宽度').fill('160');
    await expect(input(page, '高度')).toHaveValue('90');
    await drag(page, [40, 40], [200, 160], true);
    await expect(page.getByTestId('crop-selection')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
    if (!box) throw new Error('Missing crop surface');
    await page.mouse.move(box.x + 40 * box.width / 400, box.y + 40 * box.height / 300); await page.mouse.down();
    await page.mouse.move(box.x + 200 * box.width / 400, box.y + 180 * box.height / 300);
    await expect.poll(() => canvas.evaluate(c => c.hasPointerCapture(1))).toBe(true);
    await canvas.evaluate(c => c.releasePointerCapture(1)); await page.mouse.up();
    await expect(page.getByTestId('crop-selection')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.getByLabel('裁剪比例', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByLabel('裁剪比例', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByLabel('吸附图像边缘', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByLabel('吸附图像边缘', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('crop-options-minimum.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '应用裁剪', exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: '应用裁剪', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('crop-controls-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('cropping a flipped editable composition preserves curve nodes and masks through independent complete raster, PNG and project reopen', async () => {
  const { app, page, root, path, project } = await setup(true, false, []);
  try {
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const c = canvas.getContext('2d', { willReadFrequently: true })!;
      c.fillStyle = '#087f72'; c.fillRect(0, 0, 400, 300);
      c.fillStyle = '#3478d4'; c.fillRect(40, 80, 120, 100);
      c.clearRect(70, 90, 20, 20); return canvas.toDataURL();
    });
    const annotations = [
      { id: 'mask', type: 'redact', x: 150, y: 120, width: 50, height: 60, color: '#171717', stroke: 4 },
      { id: 'curve', type: 'arrow', arrowStyle: 'curve', x: 40, y: 140, width: 260, height: 0,
        end: { x: 300, y: 140 }, control: { x: 170, y: 220 }, color: '#ed5b45', stroke: 4 },
    ];
    const document = { ...project.document, source, annotations, flip: { horizontal: true, vertical: true } };
    await writeFile(path, JSON.stringify({ ...project, version: 11, document }));
    await openProject(page);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('16:9');
    await page.getByLabel('吸附图像边缘', { exact: true }).check();
    await drag(page, [25, 25], [343, 263]);
    expect(await fields(page)).toEqual([0, 60, 320, 180]);
    const reference = await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const scene = window.document.createElement('canvas'); scene.width = 400; scene.height = 300;
      const c = scene.getContext('2d', { willReadFrequently: true })!; c.drawImage(image, 0, 0);
      c.strokeStyle = c.fillStyle = '#ed5b45'; c.lineWidth = 4; c.lineCap = c.lineJoin = 'round';
      c.beginPath(); c.moveTo(40, 140); c.quadraticCurveTo(170, 220, 300, 140); c.stroke();
      const angle = Math.atan2(-80, 130); c.beginPath(); c.moveTo(300, 140);
      // Heads are Math.max(10, stroke * 3.5) long, so this 4 px arrow gets 14 px wings.
      c.lineTo(300 - 14 * Math.cos(angle - Math.PI / 6), 140 - 14 * Math.sin(angle - Math.PI / 6));
      c.lineTo(300 - 14 * Math.cos(angle + Math.PI / 6), 140 - 14 * Math.sin(angle + Math.PI / 6));
      c.closePath(); c.fill(); c.fillStyle = '#171717'; c.fillRect(150, 120, 51, 61);
      const canvas = window.document.createElement('canvas'); canvas.width = 368; canvas.height = 228;
      const out = canvas.getContext('2d', { willReadFrequently: true })!;
      out.fillStyle = '#fff'; out.fillRect(0, 0, 368, 228);
      out.drawImage(scene, 20, 80, 320, 180, 24, 24, 320, 180);
      const original = out.getImageData(0, 0, 368, 228), reversed = out.createImageData(368, 228);
      for (let index = 0; index < 368 * 228; index++) reversed.data.set(original.data.subarray(index * 4, index * 4 + 4), (368 * 228 - 1 - index) * 4);
      out.putImageData(reversed, 0, 0); return canvas.toDataURL();
    }, source);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect.poll(() => canvasPng(page)).toBe(reference);
    const output = join(root, 'flipped-crop.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(output);
    expect(await app.evaluate(({ nativeImage }, { output, reference }) =>
      nativeImage.createFromPath(output).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()), { output, reference })).toBe(true);
    const saved = join(root, 'flipped-crop.easyshot');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.version).toBe(11);
    expect(stored.document).toEqual({ ...document, crop: { x: 20, y: 80, width: 320, height: 180 } });
    await app.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] }); }, saved);
    await openProject(page);
    await expect.poll(() => canvasPng(page)).toBe(reference);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('original');
    expect(await fields(page)).toEqual([0, 0, 320, 180]);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});
