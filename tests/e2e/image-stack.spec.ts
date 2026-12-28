import { test, expect } from '@playwright/test';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, appendFromFile, setup, finish, pixel, drag, saveImageFile } from './annotation-fixture';

test('append and reorder retain editable annotations, export pixels and reopen the ordered stack offline', async () => {
  const { app, page, root } = await setup();
  try {
    const source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 200; c.height = 100;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#3478d4'; ctx.fillRect(0, 0, 200, 100); return c.toDataURL();
    });
    const file = join(root, 'second.png');
    await writeFile(file, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, file);
    await appendFromFile(page);
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 400 px');
    await expect.poll(() => pixel(page, 100, 350)).toEqual([52, 120, 212, 255]);
    await expect.poll(() => pixel(page, 300, 350)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [60, 330], [100, 360]);
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await page.getByRole('button', { name: '上移图片 2', exact: true }).click();
    await expect.poll(() => pixel(page, 120, 50)).toEqual([52, 120, 212, 255]);
    await expect.poll(() => pixel(page, 60, 45)).toEqual([237, 91, 69, 255]);
    await expect.poll(() => pixel(page, 40, 170)).toEqual([237, 91, 69, 255]);
    await drag(page, [40, 170], [50, 180]);
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await expect.poll(() => pixel(page, 50, 180)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    const output = join(root, 'stack.easyshot'), png = join(root, 'stack.png');
    await app.evaluate(({ dialog }, { output, png }) => { dialog.showSaveDialog = async (_owner, options) => ({ canceled: false, filePath: String(options.defaultPath).endsWith('.easyshot') ? output : png }); }, { output, png });
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
    const project = JSON.parse(await readFile(output, 'utf8'));
    expect(project.version).toBe(6);
    expect(project.document.imageStack.map((item: { height: number }) => item.height)).toEqual([100, 300]);
    expect(project.document.annotations[5].imageId).toBe(project.document.imageStack[0].id);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, png) => nativeImage.createFromPath(png).getSize(), png)).toEqual({ width: 400, height: 400 });
    expect(await app.evaluate(({ nativeImage }, png) => [...nativeImage.createFromPath(png).crop({ x: 40, y: 170, width: 1, height: 1 }).toBitmap().subarray(0, 4)], png)).toEqual([69, 91, 237, 255]);
    await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
    await openProject(page);
    await expect.poll(() => pixel(page, 40, 170)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '下移图片 1', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
  } finally { await finish(app, root); }
});

test('dropping local images appends in order and invalid files report errors without discarding edits', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByLabel('图片追加区域').evaluate(element => {
      const c = document.createElement('canvas'); c.width = 80; c.height = 60;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#087f72'; ctx.fillRect(0, 0, 80, 60);
      const bytes = Uint8Array.from(atob(c.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });

    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 360 px');
    await expect.poll(() => pixel(page, 40, 330)).toEqual([8, 127, 114, 255]);
    await page.getByLabel('图片追加区域').evaluate(element => {
      const canvas = document.createElement('canvas'); canvas.width = 10; canvas.height = 10;
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'valid.png', { type: 'image/png' }));
      transfer.items.add(new File(['not an image'], 'bad.txt', { type: 'text/plain' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByRole('alert')).toContainText('PNG');
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 360 px');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
  } finally { await finish(app, root); }
});

test('long stacks remain scrollable at readable scale and cropped sorting reports an actionable error', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByLabel('图片追加区域').evaluate(element => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 2400;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#087f72'; ctx.fillRect(0, 0, 400, 2400);
      const bytes = Uint8Array.from(atob(c.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'long.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 2700 px');
    await page.getByRole("slider", { name: "画布缩放比例" }).fill("100");
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(canvas => canvas.getBoundingClientRect().width)).toBeGreaterThan(300);
    expect(await page.locator('.canvas-stage').evaluate(stage => stage.scrollHeight > stage.clientHeight)).toBe(true);
    await page.locator('.canvas-stage').evaluate(stage => { stage.scrollTop = stage.scrollHeight; });
    await expect(page.locator('.editor-append > summary')).toBeInViewport();
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('裁剪高度', { exact: true }).fill('200');
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await page.getByRole('button', { name: '上移图片 2', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('恢复原图范围');
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 200 px');
    await page.getByRole('button', { name: '恢复原图范围', exact: true }).click();
    await page.getByRole('button', { name: '上移图片 2', exact: true }).click();
    await expect.poll(() => pixel(page, 100, 100)).toEqual([8, 127, 114, 255]);
  } finally { await finish(app, root); }
});

test('a multi-file batch preserves PNG alpha, accepts JPEG/WebP in order and undoes as one operation', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByLabel('图片追加区域').evaluate(element => {
      const transfer = new DataTransfer();
      for (const [type, name, color] of [
        ['image/png', 'transparent.png', ''],
        ['image/jpeg', 'red.jpg', '#ff0000'],
        ['image/webp', 'green.webp', '#00ff00'],
      ]) {
        const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 20;
        const context = canvas.getContext('2d')!;
        if (color) { context.fillStyle = color; context.fillRect(0, 0, 40, 20); }
        const bytes = Uint8Array.from(atob(canvas.toDataURL(type, 1).split(',')[1]), c => c.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
      }
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 360 px');
    await expect.poll(() => pixel(page, 20, 310)).toEqual([0, 0, 0, 0]);
    await expect.poll(() => pixel(page, 100, 310)).toEqual([255, 255, 255, 255]);
    const red = await pixel(page, 20, 330), green = await pixel(page, 20, 350);
    expect(red[0]).toBeGreaterThanOrEqual(250); expect(red[1]).toBeLessThanOrEqual(5); expect(red[2]).toBeLessThanOrEqual(5);
    expect(green[1]).toBeGreaterThanOrEqual(250); expect(green[0]).toBeLessThanOrEqual(5); expect(green[2]).toBeLessThanOrEqual(5);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
  } finally { await finish(app, root); }
});

test('dropping a tall image resets manual zoom and centers the whole stack', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '放大', exact: true }).click();
    await page.getByLabel('图片追加区域').evaluate(element => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 1800;
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'tall.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 2100 px');
    await expect(page.getByRole('button', { name: '适合', exact: true })).toBeDisabled();
    await expect.poll(() => page.locator('.canvas-stage').evaluate(stage => {
      const bounds = stage.getBoundingClientRect();
      const image = stage.querySelector('canvas')!.getBoundingClientRect();
      return image.top >= bounds.top && image.bottom <= bounds.bottom &&
        Math.abs(image.top + image.bottom - bounds.top - bounds.bottom) < 2 &&
        Math.abs(image.left + image.right - bounds.left - bounds.right) < 2;
    })).toBe(true);
    const zoom = page.getByRole('slider', { name: '画布缩放比例' });
    await zoom.fill('75');
    await expect(page.locator('.zoom-level')).toHaveText('75%');
    await page.getByRole('button', { name: '适合', exact: true }).click();
    const fitted = await zoom.inputValue();
    await page.getByRole('button', { name: '调整图片 2 大小' }).click();
    await expect(page.getByRole('button', { name: '选择图片 2' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('图片缩放比例', { exact: true }).fill('125');
    await page.getByRole('button', { name: '应用图片变换' }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('500 × 2550 px');
    await expect(zoom).toHaveValue(fitted);
    await page.getByRole('button', { name: '适合', exact: true }).click();
    await expect.poll(async () => Number(await zoom.inputValue())).toBeLessThan(Number(fitted));
  } finally { await finish(app, root); }
});

test('click a stacked image to resize from any corner and move it directly', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByLabel('图片追加区域').evaluate(element => {
      const canvas = document.createElement('canvas');
      canvas.width = 200; canvas.height = 120;
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], 'second.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 420 px');
    const canvas = page.getByLabel('截图编辑画布');
    const box = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: box.width / 4, y: box.height * 360 / 420 } });
    const selection = page.getByTestId('image-layer-selection');
    await expect(selection).toBeVisible();
    await expect(page.getByRole('button', { name: '选择图片 2' })).toHaveAttribute('aria-pressed', 'true');
    const initial = (await selection.boundingBox())!;
    const cx = box.x + box.width / 2, cy = initial.y + initial.height / 2;
    await page.mouse.move(initial.x + initial.width / 2, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 3, cy + 3, { steps: 4 });
    await expect(page.locator('.image-alignment')).toHaveCount(2);
    await page.mouse.up();
    await expect(page.locator('.image-alignment')).toHaveCount(0);
    await expect(page.getByLabel('图片横向位置', { exact: true })).toHaveValue('100');
    await expect(page.getByLabel('图片纵向位置', { exact: true })).toHaveValue('300');
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const before = (await selection.boundingBox())!;
      const handle = (await selection.locator('.' + corner).boundingBox())!;
      const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + (corner.endsWith('e') ? -15 : 15), y + (corner.startsWith('s') ? -9 : 9), { steps: 3 });
      await page.mouse.up();
      await expect.poll(async () => (await selection.boundingBox())!.width).toBeLessThan(before.width - 10);
    }
    const rect = (await selection.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 30, rect.y + rect.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => (await selection.boundingBox())!.x).toBeGreaterThan(rect.x + 25);
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(page.getByRole('button', { name: '选择图片 1' })).toHaveAttribute('aria-pressed', 'true');
  } finally { await finish(app, root); }
});
