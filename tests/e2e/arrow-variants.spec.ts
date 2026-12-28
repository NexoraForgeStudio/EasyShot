import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, drag, pixel, saveImageFile } from './annotation-fixture';

test('four new-arrow styles render independent exact pixels through PNG, clipboard and v11 reopen without changing originals', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await expect(page.getByLabel('新箭头样式', { exact: true })).toHaveCount(1);
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    for (const [index, style] of ['solid', 'open', 'double', 'curve'].entries()) {
      await page.getByRole('button', { name: '箭头', exact: true }).click();
      await page.getByLabel('新箭头样式', { exact: true }).selectOption(style);
      await drag(page, [60, 50 + index * 60], [260, 50 + index * 60]);
      await expect(page.getByTestId('annotation-count')).toHaveText(`${index + 1} 个标注`);
    }
    const reference = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const c = canvas.getContext('2d', { willReadFrequently: true })!; c.fillStyle = '#ffffff'; c.fillRect(0, 0, 400, 300);
      c.strokeStyle = c.fillStyle = '#ed5b45'; c.lineWidth = 6; c.lineCap = c.lineJoin = 'round';
      const head = (x: number, y: number, angle: number, open: boolean) => {
        // Heads are Math.max(10, stroke * 3.5) long, so the 6 px default gives 21 px.
        const left = { x: x - 21 * Math.cos(angle - Math.PI / 6), y: y - 21 * Math.sin(angle - Math.PI / 6) };
        const right = { x: x - 21 * Math.cos(angle + Math.PI / 6), y: y - 21 * Math.sin(angle + Math.PI / 6) };
        c.beginPath();
        if (open) { c.moveTo(left.x, left.y); c.lineTo(x, y); c.lineTo(right.x, right.y); c.stroke(); }
        else { c.moveTo(x, y); c.lineTo(left.x, left.y); c.lineTo(right.x, right.y); c.closePath(); c.fill(); }
      };
      for (let i = 0; i < 4; i++) {
        const y = 50 + i * 60;
        c.beginPath(); c.moveTo(60, y);
        if (i === 3) c.quadraticCurveTo(160, 280, 260, y); else c.lineTo(260, y);
        c.stroke(); head(260, y, i === 3 ? Math.atan2(-50, 100) : 0, i === 1);
        if (i === 2) head(60, y, Math.PI, false);
      }
      return canvas.toDataURL();
    });
    const canvas = page.getByLabel('截图编辑画布');
    await expect.poll(async () => app.evaluate(({ nativeImage }, { actual, reference }) =>
      nativeImage.createFromDataURL(actual).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()),
    { actual: await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL()), reference })).toBe(true);
    const png = join(root, 'arrows.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(png);
    expect(await app.evaluate(({ nativeImage }, { png, reference }) =>
      nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()), { png, reference })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, reference) => {
      const item = (await clipboard.read())[0], blob = await item.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap());
    }, reference)).toBe(true);
    const output = join(root, 'arrows.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(output, 'utf8'));
    expect(stored.version).toBe(11);
    expect(stored.document.source).toBe(project.document.source);
    expect(stored.document.annotations.map((a: { arrowStyle?: string }) => a.arrowStyle)).toEqual([undefined, 'open', 'double', 'curve']);
    expect(stored.document.annotations[3].control.x).toBeCloseTo(160, 3);
    expect(stored.document.annotations[3].control.y).toBeCloseTo(280, 3);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, output);
    await openProject(page);
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(reference);
  } finally { await finish(app, root); }
});

test('existing arrow styles commit as they are chosen, curve control edits follow mirrored directions and opaque masks stay last at minimum size', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByLabel('新箭头样式', { exact: true }).selectOption('solid');
    await drag(page, [60, 100], [260, 100]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布'), original = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.getByLabel('对象箭头样式', { exact: true }).selectOption('curve');
    // The style commits as it is chosen; there is no separate apply step.
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).not.toBe(original);
    await page.getByRole('button', { name: '编辑弯曲控制点', exact: true }).click();
    await page.getByLabel('节点 X', { exact: true }).fill('160');
    await page.getByLabel('节点 Y', { exact: true }).fill('240');
    await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    const handle = page.getByRole('button', { name: '曲线弯曲控制点', exact: true });
    const before = await handle.boundingBox(); if (!before) throw new Error('Missing curve control');
    await handle.press('ArrowRight');
    await expect.poll(async () => (await handle.boundingBox())!.x).toBeGreaterThan(before.x);
    const beforeDrag = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const start = await handle.boundingBox(), surface = await canvas.boundingBox();
    if (!start || !surface) throw new Error('Missing editable curve surface');
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + surface.width * 10 / 400, start.y + start.height / 2 - surface.height * 20 / 300, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => Number(await page.getByLabel('节点 X', { exact: true }).inputValue())).toBeCloseTo(149, 3);
    await expect.poll(async () => Number(await page.getByLabel('节点 Y', { exact: true }).inputValue())).toBeCloseTo(220, 3);
    const afterDrag = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    expect(afterDrag).not.toBe(beforeDrag);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(beforeDrag);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(afterDrag);
    await page.getByLabel('节点 X', { exact: true }).fill('-1');
    await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('超出原图');
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await drag(page, [210, 140], [270, 190]);
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await page.getByRole('button', { name: '箭头', exact: true }).click();
    await page.getByLabel('新箭头样式', { exact: true }).selectOption('open');
    await drag(page, [200, 170], [280, 170]);
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    await expect.poll(() => pixel(page, 240, 170)).toEqual([23, 23, 23, 255]);
    const output = join(root, 'curve-edit.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(output, 'utf8'));
    expect(stored.version).toBe(11);
    expect(stored.document.annotations[0]).toMatchObject({ type: 'arrow', arrowStyle: 'curve', end: { x: 260, y: 100 }, control: { x: 149, y: 220 } });
    const expected = await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, output);
    await openProject(page);
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('对象箭头样式', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByLabel('对象箭头样式', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('arrow-variants-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});
