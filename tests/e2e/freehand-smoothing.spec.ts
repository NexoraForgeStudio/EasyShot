import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Point, ProjectFile } from '../../src/shared/model';
import { openProject, setup, finish, saveImageFile } from './annotation-fixture';

async function save(app: ElectronApplication, page: Page, root: string, name: string): Promise<ProjectFile> {
  const path = join(root, `${name}.easyshot`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(path);
  return JSON.parse(await readFile(path, 'utf8'));
}

async function stroke(page: Page, points: Point[], release = true) {
  const canvas = page.getByLabel('截图编辑画布');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing drawing canvas');
  const size = await canvas.evaluate(c => ({ width: (c as HTMLCanvasElement).width, height: (c as HTMLCanvasElement).height }));
  for (const [index, point] of points.entries()) {
    await page.mouse.move(box.x + point.x * box.width / size.width, box.y + point.y * box.height / size.height);
    if (!index) await page.mouse.down();
  }
  if (release) await page.mouse.up();
}

const samples = Array.from({ length: 21 }, (_, i) => ({ x: 40 + i * 12, y: 100 + (i % 2 ? 8 : -8) }));

test('default-off samples stay exact; enabled live preview, saved nodes and complete PNG share smoothed geometry', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '自由画笔', exact: true }).click();
    const toggle = page.getByRole('checkbox', { name: '画笔自动平滑', exact: true });
    await expect(toggle).not.toBeChecked();
    await stroke(page, samples);
    const raw = (await save(app, page, root, 'raw')).document.annotations[0];
    expect(raw.points).toHaveLength(samples.length);
    const points = raw.points!.map((point, i, all) => !i || i === all.length - 1 ? point : {
      x: all[i - 1].x / 4 + point.x / 2 + all[i + 1].x / 4,
      y: all[i - 1].y / 4 + point.y / 2 + all[i + 1].y / 4,
    });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toBeChecked();
    await stroke(page, samples, false);
    const reference = await page.evaluate(({ points, color, stroke }) => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 300;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.strokeStyle = color; ctx.lineWidth = stroke; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
      for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.stroke();
      return c.toDataURL();
    }, { points, color: raw.color, stroke: raw.stroke });
    const pixels = () => page.getByLabel('截图编辑画布').evaluate(async (c, reference) => {
      const canvas = c as HTMLCanvasElement, image = new Image(); image.src = reference; await image.decode();
      const expected = document.createElement('canvas'); expected.width = canvas.width; expected.height = canvas.height;
      const ctx = expected.getContext('2d', { willReadFrequently: true })!; ctx.drawImage(image, 0, 0);
      const a = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      const b = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let changed = 0;
      const differences = [];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) {
        changed++;
        if (differences.length < 3) differences.push({ x: Math.floor(i / 4) % canvas.width, y: Math.floor(i / 4 / canvas.width), channel: i % 4, actual: a[i], expected: b[i] });
      }
      return { changed, differences };
    }, reference);
    await expect.poll(pixels).toEqual({ changed: 0, differences: [] });
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await page.mouse.up();
    const smoothed = await save(app, page, root, 'smoothed');
    expect(smoothed.version).toBe(2);
    expect(smoothed.document.annotations[0].points).toEqual(points);
    await expect.poll(pixels).toEqual({ changed: 0, differences: [] });
    expect(points).not.toEqual(raw.points);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(pixels).toEqual({ changed: 0, differences: [] });
    const png = join(root, 'smoothed.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(png);
    expect(await app.evaluate(({ nativeImage }, { png, reference }) =>
      nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(reference).toBitmap()), { png, reference })).toBe(true);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'smoothed.easyshot'));
    await openProject(page);
    await expect.poll(pixels).toEqual({ changed: 0, differences: [] });
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('节点序号', { exact: true }).fill('2');
    await page.getByLabel('节点 Y', { exact: true }).fill('130');
    await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    const edited = (await save(app, page, root, 'edited')).document.annotations[0].points!;
    expect(edited[1]).toEqual({ x: points[1].x, y: 130 });
    expect(edited.filter((_, i) => i !== 1)).toEqual(points.filter((_, i) => i !== 1));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(pixels).toEqual({ changed: 0, differences: [] });
    await page.getByRole('button', { name: '自由画笔', exact: true }).click();
    await expect(toggle).toBeChecked();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 720));
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toBeInViewport();
    await page.screenshot({ path: info.outputPath('pencil-smoothing.png') });
  } finally { await finish(app, root); }
});

test('enabling smoothing leaves old project strokes untouched and keeps dots, short strokes and cancel atomic', async () => {
  const { app, page, root, project } = await setup(true);
  try {
    await page.getByRole('button', { name: '自由画笔', exact: true }).click();
    const toggle = page.getByRole('checkbox', { name: '画笔自动平滑', exact: true });
    await toggle.check();
    const before = await save(app, page, root, 'old-unchanged');
    expect(before.document.annotations).toEqual(project.document.annotations);
    await stroke(page, [{ x: 180, y: 140 }]);
    const dot = (await save(app, page, root, 'dot')).document.annotations.at(-1)!;
    expect(dot.points).toHaveLength(1);
    expect(dot.width).toBe(0); expect(dot.height).toBe(0);
    await stroke(page, [{ x: 190, y: 140 }, { x: 210, y: 140 }]);
    const short = (await save(app, page, root, 'short')).document.annotations.at(-1)!;
    expect(short.points).toHaveLength(2);
    await stroke(page, [{ x: 190, y: 160 }, { x: 210, y: 170 }], false);
    await page.keyboard.press('Escape'); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('7 个标注');
    expect((await save(app, page, root, 'cancelled')).document.annotations.slice(0, 5)).toEqual(project.document.annotations);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await toggle.uncheck();
    expect((await save(app, page, root, 'toggle-off')).document.annotations.at(-1)).toEqual(dot);
  } finally { await finish(app, root); }
});

for (const ending of ['release', 'extra-move'] as const) {
  test(`enabled smoothing preserves the 4096-node cap and exact endpoints on ${ending}`, async () => {
    const { app, page, root } = await setup(false, false, []);
    try {
      await page.getByRole('button', { name: '自由画笔', exact: true }).click();
      await page.getByRole('checkbox', { name: '画笔自动平滑', exact: true }).check();
      await stroke(page, [{ x: 20, y: 20 }], false);
      await page.getByLabel('截图编辑画布').evaluate((canvas, ending) => {
        const box = canvas.getBoundingClientRect();
        const move = (x: number, y: number) => canvas.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: 1,
          clientX: box.x + x * box.width / 400, clientY: box.y + y * box.height / 300,
        }));
        for (let i = 0; i < 4095; i++) move(100 + i % 2 * 4, 100 + i % 2 * 4);
        if (ending === 'extra-move') move(200, 180);
      }, ending);
      await page.mouse.up();
      await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
      await expect(page.getByRole('alert')).toContainText('4096');
      const annotation = (await save(app, page, root, `limit-${ending}`)).document.annotations[0];
      expect(annotation.points).toHaveLength(4096);
      expect(annotation.points![0].x).toBeCloseTo(20, 0);
      expect(annotation.points![0].y).toBeCloseTo(20, 0);
      expect(annotation.points!.at(-1)).toEqual({ x: 100, y: 100 });
      expect(annotation.points![200]).toEqual({ x: 102, y: 102 });
    } finally { await finish(app, root); }
  });
}
