import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, appendFromFile, setup, finish, pixel, drag, setMinimumSize } from './annotation-fixture';

test('images move freely with linked marks, cancel and undo atomically, scale/rotate and reopen independently', async () => {
  const { app, page, root } = await setup();
  try {
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 100;
      const context = canvas.getContext('2d')!; context.fillStyle = '#3478d4'; context.fillRect(0, 0, 200, 100);
      return canvas.toDataURL();
    });
    const input = join(root, 'blue.png'); await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await appendFromFile(page);
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 400 px');
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [40, 330], [80, 360]);
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'true');
    for (const cancel of [true, 'pointer'] as const) {
      await drag(page, [100, 350], [250, 200], cancel);
      await expect.poll(() => pixel(page, 100, 350)).toEqual([52, 120, 212, 255]);
    }
    await drag(page, [100, 350], [250, 200]);
    await expect.poll(() => pixel(page, 250, 200)).toEqual([52, 120, 212, 255]);
    await expect.poll(() => pixel(page, 190, 195)).toEqual([237, 91, 69, 255]);
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 100, 350)).toEqual([52, 120, 212, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByLabel('图片缩放比例', { exact: true }).fill('150');
    await page.getByLabel('图片旋转角度', { exact: true }).fill('90');
    await page.getByRole('button', { name: '应用图片变换', exact: true }).click();
    await expect(page.getByLabel('图片旋转角度', { exact: true })).toHaveValue('90');
    await expect.poll(() => pixel(page, 300, 200)).toEqual([52, 120, 212, 255]);
    const output = join(root, 'layout.easyshot');
    await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const project = JSON.parse(await readFile(output, 'utf8'));
    expect(project.version).toBe(7);
    expect(project.document.imageLayers[1]).toMatchObject({ x: 150, y: 150, scale: 1.5, rotation: 90 });
    expect(project.document.annotations[5]).toMatchObject({ rotation: 90, stroke: 9 });
    const expected = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(expected);
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByRole('button', { name: '选择图片 2', exact: true }).click();
    await page.getByRole('button', { name: '图片左移', exact: true }).click();
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue('149');
    await page.getByRole('button', { name: '箭头', exact: true }).click();
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'false');
  } finally { await finish(app, root); }
});

test('image resize and rotation pointer handles preview, commit once, cancel cleanly and report invalid input', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByRole('button', { name: '选择图片 1', exact: true }).click();
    const handle = page.getByRole('button', { name: '图片缩放控制点', exact: true });
    const box = await handle.boundingBox(); if (!box) throw new Error('Missing image scale handle');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Number(await page.getByLabel('图片缩放比例', { exact: true }).inputValue())).toBeGreaterThan(105);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveValue('100');
    const rotation = page.getByRole('button', { name: '图片旋转控制点', exact: true });
    const rotationBox = await rotation.boundingBox(); if (!rotationBox) throw new Error('Missing image rotation handle');
    await page.mouse.move(rotationBox.x + rotationBox.width / 2, rotationBox.y + rotationBox.height / 2); await page.mouse.down();
    await page.mouse.move(rotationBox.x + rotationBox.width / 2 + 80, rotationBox.y + rotationBox.height / 2 + 20, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Number(await page.getByLabel('图片旋转角度', { exact: true }).inputValue())).toBeGreaterThan(5);
    await page.getByLabel('图片缩放比例', { exact: true }).fill('0');
    await page.getByRole('button', { name: '应用图片变换', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('缩放');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
  } finally { await finish(app, root); }
});

test('overlapping image order changes raw pixels, privacy remains above images, and free-layout append retains prior transforms', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    const dropBlue = () => page.getByLabel('图片追加区域').evaluate(element => {
      const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 100;
      const context = canvas.getContext('2d')!; context.fillStyle = '#3478d4'; context.fillRect(0, 0, 200, 100);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File([bytes], 'blue.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    });
    await dropBlue();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 400 px');
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByLabel('图片横向位置', { exact: true }).fill('40');
    await page.getByLabel('图片纵向位置', { exact: true }).fill('40');
    await page.getByRole('button', { name: '应用图片变换', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 110)).toEqual([52, 120, 212, 255]);
    await expect.poll(() => pixel(page, 80, 70)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '置底图片', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 110)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '置顶图片', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 110)).toEqual([52, 120, 212, 255]);
    await dropBlue();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 400 px');
    await expect(page.getByRole('button', { name: '选择图片 3', exact: true })).toBeVisible();
    await expect.poll(() => pixel(page, 80, 110)).toEqual([52, 120, 212, 255]);
    const png = join(root, 'free.png'), project = join(root, 'free.easyshot');
    await app.evaluate(({ dialog }, { png, project }) => { dialog.showSaveDialog = async (_owner, options) => ({ canceled: false, filePath: String(options.defaultPath).endsWith('.easyshot') ? project : png }); }, { png, project });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, png) => [...nativeImage.createFromPath(png).crop({ x: 80, y: 70, width: 1, height: 1 }).toBitmap().subarray(0, 4)], png)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    expect(JSON.parse(await readFile(project, 'utf8')).document.imageLayers[1]).toMatchObject({ x: 40, y: 40, scale: 1, rotation: 0 });
  } finally { await finish(app, root); }
});

test('cropped projects require explicit restoration and image controls support keyboard operation at minimum window size', async () => {
  const { app, page, root } = await setup(true);
  try {
    await setMinimumSize(app, page);
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('恢复原图范围');
    await expect(page.getByRole('button', { name: '图片布局', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByRole('button', { name: '恢复原图范围', exact: true }).click();
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByLabel('截图编辑画布').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue('10');
    await page.getByRole('button', { name: '图片缩放控制点', exact: true }).press('ArrowUp');
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveValue('101');
    await page.getByRole('button', { name: '图片旋转控制点', exact: true }).press('Shift+ArrowRight');
    await expect(page.getByLabel('图片旋转角度', { exact: true })).toHaveValue('15');
  } finally { await finish(app, root); }
});
