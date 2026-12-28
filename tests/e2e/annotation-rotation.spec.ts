import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, pixel, drag, marks, commitField, revealInfoTip } from './annotation-fixture';
import type { Annotation } from '../../src/shared/model';

async function angle(page: Page, value: string) {
  await commitField(page, '对象旋转角度', value);
}
async function bitmap(page: Page) {
  return page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
}
async function rotateDrag(page: Page, destination: number[], cancel?: 'escape' | 'pointer') {
  const handle = page.getByRole('button', { name: '旋转控制点', exact: true });
  await handle.hover();
  const box = await handle.boundingBox(), canvas = await page.getByLabel('截图编辑画布').boundingBox();
  const size = await page.getByLabel('截图编辑画布').evaluate(c => ({ w: (c as HTMLCanvasElement).width, h: (c as HTMLCanvasElement).height }));
  if (!box || !canvas) throw new Error('Missing rotation control');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(canvas.x + destination[0] * canvas.width / size.w, canvas.y + destination[1] * canvas.height / size.h, { steps: 5 });
  if (cancel === 'escape') await page.keyboard.press('Escape');
  if (cancel === 'pointer') await handle.dispatchEvent('pointercancel');
  await page.mouse.up();
}

test('numeric rotation changes real pixels, inverse hits the painted object, ignores a blank angle and undoes atomically', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toBeVisible();
    await angle(page, '360');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    // A blank angle is ignored instead of committing 0°, so it must not add history either.
    await angle(page, '');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await angle(page, '90');
    await page.keyboard.down('Shift');
    await page.getByRole('button', { name: '旋转控制点', exact: true }).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => pixel(page, 60, 70)).toEqual([237, 91, 69, 255]);
    expect(await pixel(page, 40, 70)).toEqual([255, 255, 255, 255]);
    await page.getByLabel('截图编辑画布').press('Escape');
    // Hit-test the rotated outline where it is painted, then move it whole pixels; a pointer drag
    // would quantize the delta at fractional display scales and blur the pixel checks below.
    await drag(page, [60, 70], [60, 70]);
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('90');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => pixel(page, 70, 80)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    // Each nudge is its own step, so one undo leaves the mark moved sideways only.
    await expect.poll(() => pixel(page, 70, 70)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 60, 70)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('rotation handle preserves click offset, previews one undo, snaps with Shift and supports cancellation and keyboard', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const original = await bitmap(page), handle = page.getByRole('button', { name: '旋转控制点', exact: true });
    await handle.click({ position: { x: 3, y: 3 } });
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await angle(page, '37');
    await page.keyboard.down('Shift'); await handle.click(); await page.keyboard.up('Shift');
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('37');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await rotateDrag(page, [160, 70], 'pointer');
    expect(await bitmap(page)).toBe(original);
    await rotateDrag(page, [160, 70], 'escape');
    expect(await bitmap(page)).toBe(original);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.keyboard.down('Shift');
    await rotateDrag(page, [160, 70]);
    await page.keyboard.up('Shift');
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('90');
    await handle.press('Shift+ArrowRight');
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('105');
    await handle.press('ArrowLeft');
    await expect(page.getByLabel('对象旋转角度', { exact: true })).toHaveValue('104');
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await bitmap(page)).toBe(original);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('all rotated shapes preserve editable geometry and exact PNG and clipboard pixels after a fresh process reopen', async () => {
  const layers = marks.map(mark => mark.type === 'text' ? { ...mark, text: '中文\nNOTE' } : mark);
  const fixture = await setup(false, false, layers);
  let app = fixture.app, page = fixture.page;
  const { root, project } = fixture;
  try {
    const rotations = [37, 90, 180, 270, 23];
    for (let i = 0; i < rotations.length; i++) {
      await page.getByRole('button', { name: `选择标注 ${i + 1}`, exact: true }).click();
      await angle(page, String(rotations[i]));
    }
    const expected = await bitmap(page), path = join(root, 'rotated.easyshot'), png = join(root, 'rotated.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.version).toBe(3);
    expect(saved.document.source).toBe(project.document.source);
    expect(saved.document.annotations).toEqual(layers.map((mark, i) => ({ ...mark, rotation: rotations[i] })));
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, png);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText('已保存');
    expect(await app.evaluate(({ nativeImage }, { bytes, expected }) =>
      nativeImage.createFromBuffer(Buffer.from(bytes, 'base64')).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()),
    { bytes: (await readFile(png)).toString('base64'), expected })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    const clipboard = await app.evaluate(async ({ clipboard }) => {
      const blob = await (await clipboard.read())[0].getType('image/png');
      return Buffer.from(await blob.arrayBuffer()).toString('base64');
    });
    const clipboardBitmap = await page.evaluate(async source => {
      const image = new Image(); image.src = `data:image/png;base64,${source}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      canvas.getContext('2d')!.drawImage(image, 0, 0); return canvas.toDataURL();
    }, clipboard);
    expect(clipboardBitmap).toBe(expected);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect.poll(() => bitmap(page)).toBe(expected);
    await page.getByRole('button', { name: '全选标注', exact: true }).click();
    await page.getByLabel('截图编辑画布').press('ArrowRight');
    expect(await bitmap(page)).not.toBe(expected);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => bitmap(page)).toBe(expected);
  } finally { await finish(app, root); }
});

test('rotated resizing keeps the opposite visual anchor, local dimensions, crop and privacy order at minimum window size', async ({}, testInfo) => {
  const layers: Annotation[] = [
    { id: 'mask', type: 'redact', x: 100, y: 80, width: 100, height: 40, color: '#171717', stroke: 4 },
    { ...marks[0], x: 60, y: 100, width: 200, height: 40 },
  ];
  const { app, page, root, project } = await setup(true, false, layers);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(await revealInfoTip(page, '打码隐私说明')).toContainText('旋转');
    await angle(page, '90');
    await expect.poll(() => pixel(page, 134, 104)).toEqual([23, 23, 23, 255]);
    await expect(page.getByRole('button', { name: '置顶标注', exact: true })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('rotated-mask-editor.png') });
    const handle = page.getByRole('button', { name: '右下缩放控制点', exact: true });
    await expect(handle).toBeInViewport();
    // Native pointer coordinates may be quantized at fractional display scales.
    await page.evaluate(() => {
      for (const type of ['pointerdown', 'pointerup']) window.addEventListener(type, event => {
        const e = event as PointerEvent;
        document.body.dataset[type] = JSON.stringify({ x: e.clientX, y: e.clientY });
      }, { once: true, capture: true });
    });
    const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
    if (!box) throw new Error('Missing canvas');
    await handle.dragTo(canvas, { targetPosition: { x: 124 * box.width / 368, y: 174 * box.height / 288 } });
    const pointer = await page.evaluate(() => ({ down: JSON.parse(document.body.dataset.pointerdown!), up: JSON.parse(document.body.dataset.pointerup!) }));
    const dw = (pointer.up.y - pointer.down.y) * 288 / box.height, dh = -(pointer.up.x - pointer.down.x) * 368 / box.width;
    expect(Math.abs(dw - 20)).toBeLessThan(1);
    expect(Math.abs(dh - 10)).toBeLessThan(1);
    await expect.poll(async () => Number(await page.getByLabel('对象宽度', { exact: true }).inputValue())).toBeCloseTo(100 + dw, 6);
    await expect.poll(async () => Number(await page.getByLabel('对象高度', { exact: true }).inputValue())).toBeCloseTo(40 + dh, 6);
    await handle.press('ArrowDown');
    await expect.poll(async () => Number(await page.getByLabel('对象宽度', { exact: true }).inputValue())).toBeCloseTo(101 + dw, 6);
    const path = join(root, 'rotated-mask.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.document.crop).toEqual(project.document.crop);
    const mask = saved.document.annotations[0];
    expect(mask.x).toBeCloseTo(100 - (dw + 1 + dh) / 2, 6);
    expect(mask.y).toBeCloseTo(80 + (dw + 1 - dh) / 2, 6);
    expect(mask).toMatchObject({ rotation: 90, stroke: 4 });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 134, 104)).toEqual([23, 23, 23, 255]);
  } finally { await finish(app, root); }
});

test('cardinal and arbitrary rectangle rotation match independently composed raster pixels', async () => {
  const { app, page, root } = await setup(false, false, [marks[0]]);
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    for (const degrees of [90, 180, 270, 37, 0]) {
      await angle(page, String(degrees));
      const expected = await page.evaluate(degrees => {
        const c = document.createElement('canvas'); c.width = 400; c.height = 300;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 400, 300);
        ctx.translate(90, 70); ctx.rotate(degrees * Math.PI / 180);
        ctx.strokeStyle = '#ed5b45'; ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.strokeRect(-50, -30, 100, 60);
        return c.toDataURL();
      }, degrees);
      expect(await bitmap(page)).toBe(expected);
    }
  } finally { await finish(app, root); }
});
