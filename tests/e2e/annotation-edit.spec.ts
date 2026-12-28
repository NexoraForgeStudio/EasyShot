import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, marks, setup, finish, pixel, drag, commitField, revealInfoTip, setAnnotationColor, setMinimumSize } from './annotation-fixture';

test('selection, whole-drag undo, cancellation and applied style changes alter real pixels without adding layers', async () => {
  const { app, page, root } = await setup();
  try {
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await drag(page, [40, 70], [60, 100]);
    await expect.poll(() => pixel(page, 60, 100)).toEqual([237, 91, 69, 255]);
    expect(await pixel(page, 40, 70)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await drag(page, [60, 100], [100, 100], true);
    await expect.poll(() => pixel(page, 60, 100)).toEqual([237, 91, 69, 255]);
    await drag(page, [60, 100], [100, 100], 'pointer');
    await expect.poll(() => pixel(page, 60, 100)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await setAnnotationColor(page, '对象颜色', '#8556c8');
    await commitField(page, '对象线条粗细（数字）', '8');
    await expect.poll(() => pixel(page, 60, 100)).toEqual([133, 86, 200, 255]);
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 60, 100)).toEqual([237, 91, 69, 255]);
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#ed5b45');
    await expect(page.getByLabel('对象线条粗细（数字）', { exact: true })).toHaveValue('4');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => pixel(page, 60, 100)).toEqual([133, 86, 200, 255]);
    const output = join(root, 'edited.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(output, 'utf8')).document.annotations[0]).toMatchObject({ id: 'rect', x: 60, y: 70, color: '#8556c8', stroke: 8 });
  } finally { await finish(app, root); }
});

test('text changes validate explicitly, survive project reopening and never export selection decoration', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    const text = page.getByLabel('对象文字', { exact: true });
    // A blur on an untouched field must not add a history entry.
    await text.blur();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await text.fill(' ');
    await text.blur();
    await expect(page.getByRole('alert')).toContainText('文字');
    await text.fill('Changed\n第二行');
    await text.blur();
    await setAnnotationColor(page, '对象颜色', '#3478d4');
    await page.getByRole('button', { name: '上移标注', exact: true }).click();
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await expect(page.getByTestId('annotation-selection')).toBeVisible();
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制图片');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const data = (await clipboard.read())[0], blob = await data.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    const output = join(root, 'text.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(output, 'utf8')).document.annotations[4]).toMatchObject({ text: 'Changed\n第二行', color: '#3478d4', y: 239 });
    await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});

test('canvas picks the visually topmost redaction and keyboard-moving a hidden stroke cannot paint over it', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await drag(page, [80, 70], [80, 70]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(await revealInfoTip(page, '打码隐私说明')).toContainText('移动');
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => pixel(page, 80, 70)).toEqual([23, 23, 23, 255]);
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
  } finally { await finish(app, root); }
});

test('object drag uses original coordinates through crop and padding, and minimum-size controls remain accessible', async () => {
  const { app, page, root } = await setup(true);
  try {
    await setMinimumSize(app, page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('button', { name: '选择', exact: true })).toBeInViewport();
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await drag(page, [44, 74], [74, 94]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => pixel(page, 74, 94)).toEqual([237, 91, 69, 255]);
    await drag(page, [4, 4], [4, 4]);
    await expect(page.getByTestId('annotation-selection')).toHaveCount(0);
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    const output = join(root, 'crop.easyshot'), png = join(root, 'crop.png');
    await app.evaluate(({ dialog }, { output, png }) => { dialog.showSaveDialog = async (_owner, options) => ({ canceled: false, filePath: String(options.defaultPath).endsWith('.easyshot') ? output : png }); }, { output, png });
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const moved = JSON.parse(await readFile(output, 'utf8')).document.annotations[0];
    expect(moved.x).toBeCloseTo(70, 3); expect(moved.y).toBeCloseTo(60, 3);
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { png, expected }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { png, expected })).toBe(true);
  } finally { await finish(app, root); }
});

test('all object types retain their geometry and field edits commit on focus change or Enter', async () => {
  const { app, page, root, project } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await setAnnotationColor(page, '对象颜色', '#8556c8');
    await page.getByLabel('对象宽度', { exact: true }).fill('140');
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#8556c8');
    await expect(page.getByLabel('对象宽度', { exact: true })).toHaveValue('140');
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await page.getByRole('button', { name: '下移标注', exact: true }).click();
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await page.getByRole('button', { name: '选择标注 4', exact: true }).click();
    await page.keyboard.press('Shift+ArrowLeft'); await page.keyboard.press('Shift+ArrowUp');
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    await commitField(page, '对象文字大小（数字）', '0');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByLabel('对象文字大小（数字）', { exact: true })).toHaveValue('0');
    await commitField(page, '对象文字大小（数字）', '24');
    await page.getByRole('button', { name: '左移标注', exact: true }).click();
    const output = join(root, 'objects.easyshot'), png = join(root, 'objects.png');
    await app.evaluate(({ dialog }, { output, png }) => { dialog.showSaveDialog = async (_owner, options) => ({ canceled: false, filePath: String(options.defaultPath).endsWith('.easyshot') ? output : png }); }, { output, png });
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(output, 'utf8'));
    expect(saved.document.source).toBe(project.document.source);
    expect(saved.document.annotations.map((a: { id: string }) => a.id)).toEqual(marks.map(a => a.id));
    expect(saved.document.annotations[0]).toMatchObject({ x: 41, y: 40, width: 140, color: '#8556c8' });
    expect(saved.document.annotations[1]).toMatchObject({ x: 221, y: 41, width: 80, height: 60 });
    expect(saved.document.annotations[2]).toMatchObject({ x: 41, y: 160, points: [{ x: 41, y: 160 }, { x: 141, y: 160 }, { x: 141, y: 210 }] });
    expect(saved.document.annotations[3]).toMatchObject({ x: 210, y: 170, end: { x: 290, y: 210 } });
    expect(saved.document.annotations[4]).toMatchObject({ x: 39, y: 240, stroke: 4.8, text: 'NOTE' });
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { png, expected }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { png, expected })).toBe(true);
    await drag(page, [221, 71], [221, 71]);
    await expect(page.getByRole('button', { name: '选择标注 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await drag(page, [261, 71], [261, 71]);
    await expect(page.getByTestId('annotation-selection')).toHaveCount(0);
    await drag(page, [49, 250], [49, 250]);
    await expect(page.getByRole('button', { name: '选择标注 5', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally { await finish(app, root); }
});
