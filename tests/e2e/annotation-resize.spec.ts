import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, pixel, commitField, revealInfoTip, setMinimumSize } from './annotation-fixture';

async function dimensions(page: Page, width: string, height: string) {
  await page.getByLabel('对象宽度', { exact: true }).fill(width);
  // Taking focus in the height field blurs the width field, so that intermediate size commits first.
  await commitField(page, '对象高度', height);
}
async function handle(page: Page, dx: number, dy: number, cancel: false | 'escape' | 'pointer' = false, shift = false) {
  const button = page.getByRole('button', { name: '右下缩放控制点', exact: true });
  await button.hover();
  const box = await button.boundingBox();
  const canvas = await page.getByLabel('截图编辑画布').boundingBox();
  const size = await page.getByLabel('截图编辑画布').evaluate(c => ({ width: (c as HTMLCanvasElement).width, height: (c as HTMLCanvasElement).height }));
  if (!box || !canvas) throw new Error('Missing resize handle');
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx * canvas.width / size.width, box.y + box.height / 2 + dy * canvas.height / size.height, { steps: 4 });
  if (cancel === 'escape') await page.keyboard.press('Escape');
  if (cancel === 'pointer') await button.dispatchEvent('pointercancel');
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('numeric and handle resizing preserve stroke pixels, reject invalid sizes, undo once and cancel without committing', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    // Blurring an untouched size field recomputes the same bounds, which must not add history.
    await page.getByLabel('对象宽度', { exact: true }).blur();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await dimensions(page, '999', '90');
    await expect(page.getByRole('alert')).toContainText('超出');
    await dimensions(page, '160', '90');
    await expect.poll(() => pixel(page, 200, 85)).toEqual([237, 91, 69, 255]);
    expect(await pixel(page, 140, 85)).toEqual([255, 255, 255, 255]);
    await handle(page, 20, 30);
    await expect.poll(() => pixel(page, 220, 100)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 200, 85)).toEqual([237, 91, 69, 255]);
    await handle(page, 40, 50, 'escape');
    await expect.poll(() => pixel(page, 200, 85)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await handle(page, 40, 50, 'pointer');
    await expect.poll(() => pixel(page, 200, 85)).toEqual([237, 91, 69, 255]);
    const path = join(root, 'size.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(path, 'utf8')).document.annotations[0]).toMatchObject({ x: 40, y: 40, width: 160, height: 90, stroke: 4 });
  } finally { await finish(app, root); }
});

test('ellipse, path and arrow sizes persist exact coordinates and line widths through reopening', async () => {
  const { app, page, root, project } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click(); await dimensions(page, '120', '80');
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click(); await dimensions(page, '150', '75');
    await page.getByRole('button', { name: '选择标注 4', exact: true }).click(); await dimensions(page, '120', '60');
    const path = join(root, 'shapes.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.document.source).toBe(project.document.source);
    expect(saved.document.annotations[1]).toMatchObject({ width: 120, height: 80, stroke: 4 });
    expect(saved.document.annotations[2]).toMatchObject({ width: 150, height: 75, stroke: 4, points: [{ x: 40, y: 160 }, { x: 190, y: 160 }, { x: 190, y: 235 }] });
    expect(saved.document.annotations[3]).toMatchObject({ x: 220, y: 180, width: 120, height: 60, stroke: 4, end: { x: 340, y: 240 } });
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});

test('corner and keyboard resizing respect crop/padding coordinates, Shift ratio, and minimum-window access', async () => {
  const { app, page, root } = await setup(true);
  try {
    await setMinimumSize(app, page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByRole('button', { name: '右下缩放控制点', exact: true })).toBeInViewport();
    await handle(page, 50, 30, false, true);
    await expect.poll(async () => Number(await page.getByLabel('对象宽度', { exact: true }).inputValue())).toBeCloseTo(150, 3);
    await expect.poll(async () => Number(await page.getByLabel('对象高度', { exact: true }).inputValue())).toBeCloseTo(90, 3);
    await page.getByRole('button', { name: '右下缩放控制点', exact: true }).press('ArrowRight');
    await expect.poll(async () => Number(await page.getByLabel('对象宽度', { exact: true }).inputValue())).toBeCloseTo(151, 3);
    const path = join(root, 'framed.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.document.annotations[0].x).toBeCloseTo(40, 3);
    expect(saved.document.annotations[0].y).toBeCloseTo(40, 3);
    expect(saved.document.annotations[0].width).toBeCloseTo(151, 3);
    expect(saved.document.annotations[0].stroke).toBe(4);
    expect(saved.document.crop).toEqual({ x: 20, y: 20, width: 320, height: 240 });
  } finally { await finish(app, root); }
});

test('resizing redaction warns about exposure and a horizontal path keeps its zero axis', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(await revealInfoTip(page, '打码隐私说明')).toContainText('缩放');
    await dimensions(page, '60', '40');
    await expect.poll(() => pixel(page, 80, 70)).toEqual([23, 23, 23, 255]);
    expect(await pixel(page, 130, 70)).toEqual([52, 120, 212, 255]);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    await expect(page.getByLabel('对象高度', { exact: true })).toBeDisabled();
    await page.getByLabel('对象宽度', { exact: true }).fill('100');
    await page.getByLabel('对象宽度', { exact: true }).press('Enter');
    await expect.poll(() => pixel(page, 150, 70)).toEqual([255, 255, 255, 255]);
  } finally { await finish(app, root); }
});

test('text corner resize is proportional, undoable, and exports identical pixels without handles', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 5', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布');
    const target = await canvas.evaluate(c => {
      const element = c as HTMLCanvasElement, bounds = element.getBoundingClientRect();
      return { x: 100 * bounds.width / element.width, y: 280 * bounds.height / element.height };
    });
    await page.getByRole('button', { name: '右下缩放控制点', exact: true }).dragTo(canvas, { targetPosition: target });
    await expect(page.getByLabel('对象文字大小（数字）', { exact: true })).toHaveValue('40');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('对象文字大小（数字）', { exact: true })).toHaveValue('20');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const path = join(root, 'text.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { path, expected }) => nativeImage.createFromPath(path).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { path, expected })).toBe(true);
  } finally { await finish(app, root); }
});

test('pressing a handle off-center does not resize until movement and preserves the initial pointer offset', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const button = page.getByRole('button', { name: '右下缩放控制点', exact: true });
    await button.hover();
    const box = await button.boundingBox();
    if (!box) throw new Error('Missing resize handle');
    await page.mouse.click(box.x + 2, box.y + 2);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await button.hover();
    const next = await button.boundingBox();
    const canvas = await page.getByLabel('截图编辑画布').boundingBox();
    if (!canvas || !next) throw new Error('Missing canvas or handle');
    await page.mouse.move(next.x + 2, next.y + 2); await page.mouse.down();
    await page.mouse.move(next.x + 2 + 60 * canvas.width / 400, next.y + 2 + 30 * canvas.height / 300, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Number(await page.getByLabel('对象宽度', { exact: true }).inputValue())).toBeCloseTo(160, 3);
    await expect.poll(async () => Number(await page.getByLabel('对象高度', { exact: true }).inputValue())).toBeCloseTo(90, 3);
  } finally { await finish(app, root); }
});
