import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, stableCanvasBox, drag } from './annotation-fixture';

test('editor separates drawing tools from document actions and style controls', async () => {
  const { app, page, root } = await setup();
  try {
    const header = page.locator('.editor-header');
    await expect(header.locator('.editor-image-tools')).toBeVisible();
    await expect(header.getByRole('button', { name: '裁剪', exact: true })).toBeVisible();
    const drawing = page.getByRole('navigation', { name: '标注工具' });
    await expect(drawing.getByText('矩形', { exact: true })).toBeVisible();
    await expect(drawing.getByRole('button', { name: '矩形', exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: '保存项目', exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: '保存 PNG', exact: true })).toHaveCount(0);
    await expect(header.getByRole('button', { name: '发送图片到快捷浮窗', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '分享到快捷浮窗', exact: true })).toHaveCount(0);
    await expect(page.locator('.quick-style-context')).toBeVisible();
    await expect(page.locator('.quick-style-tools')).toHaveCount(0);
    await expect(page.locator('.editor-strip .color-control--compact')).toBeVisible();
    const colorMenu = page.locator('.compact-color-menu > summary');
    await expect(colorMenu).toBeVisible();
    await expect(colorMenu).toHaveCSS('width', '46px');
    const width = page.getByRole('slider', { name: '线条粗细', exact: true });
    const initial = Number(await width.inputValue());
    await page.getByRole('button', { name: '增加粗细' }).click();
    await expect(width).toHaveValue(String(initial + 1));
    await page.getByRole('button', { name: '减小粗细' }).click();
    await expect(width).toHaveValue(String(initial));
    await page.getByRole('button', { name: '实心双向' }).click();
    await expect(page.getByLabel('新箭头样式', { exact: true })).toHaveValue('double');
    await colorMenu.click();
    await expect(page.locator('.compact-color-popover')).toBeVisible();
    await expect(page.locator('.compact-quick-colors button')).toHaveCount(10);
    await page.getByRole('button', { name: '使用颜色 #228be6', exact: true }).click();
    await expect(page.getByLabel('标注颜色', { exact: true })).toHaveValue('#228be6');
    await expect(page.locator('.compact-color-popover')).toBeHidden();
    await expect(page.locator('.editor-bottombar')).toContainText('拖到应用');
    await expect(page.getByRole('button', { name: '标注模式', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      (globalThis as typeof globalThis & { dragStarts: number }).dragStarts = 0;
      contents.startDrag = () => { (globalThis as typeof globalThis & { dragStarts: number }).dragStarts += 1; };
    });
    await page.evaluate(() => {
      (globalThis as typeof globalThis & { dragPrevented?: boolean }).dragPrevented = undefined;
      // Bubble on document, i.e. after React's root listener, so this reads the final flag.
      document.addEventListener('dragstart', event => {
        (globalThis as typeof globalThis & { dragPrevented?: boolean }).dragPrevented = event.defaultPrevented;
      }, { once: true });
    });
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await page.getByRole('button', { name: '拖到应用', exact: true }).dispatchEvent('dragstart', { dataTransfer: transfer });
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { dragStarts: number }).dragStarts)).toBe(1);
    await expect.poll(() => page.evaluate(() => (globalThis as typeof globalThis & { dragPrevented?: boolean }).dragPrevented)).toBe(true);
    await transfer.dispose();

    await page.getByRole('button', { name: '样机展示模式', exact: true }).click();
    await expect(page.getByRole('button', { name: '样机展示模式', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.inspector')).toBeVisible();

    await page.getByRole('button', { name: '预览模式', exact: true }).click();
    await expect(page.locator('.editor-header')).toHaveCount(0);
    await expect(page.locator('.editor-strip')).toHaveCount(0);
    await expect(page.locator('.inspector')).toBeHidden();
    await expect(page.getByRole('button', { name: '拖到应用', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('.editor-header')).toBeVisible();
    await expect(page.getByRole('button', { name: '标注模式', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await finish(app, root);
  }
});

test('rotates the editable image and its annotations by ninety degrees', async () => {
  const { app, page, root } = await setup();
  try {
    await expect(page.getByTestId('image-dimensions')).toHaveText('400 × 300 px');
    await page.getByRole('button', { name: '向右旋转 90°', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('300 × 400 px');
    await expect.poll(async () => {
      const box = await stableCanvasBox(page);
      return box ? [Math.round(box.width), Math.round(box.height)] : null;
    }).not.toBeNull();
    const canvasSize = await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const element = canvas as HTMLCanvasElement;
      return [element.width, element.height];
    });
    expect(canvasSize).toEqual([300, 400]);
  } finally {
    await finish(app, root);
  }
});

test('rectangle settings expose rounded corners and line styles', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await page.getByLabel('对象圆角', { exact: true }).fill('18');
    await page.getByRole('button', { name: '虚线', exact: true }).click();
    await drag(page, [40, 40], [180, 120]);

    const path = join(root, 'rounded-dashed.easyshot');
    await app.evaluate(({ dialog }, output) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
    }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const project = JSON.parse(await readFile(path, 'utf8'));
    expect(project.version).toBe(16);
    expect(project.document.annotations[0]).toMatchObject({ type: 'rectangle', cornerRadius: 18, lineStyle: 'dashed' });
  } finally {
    await finish(app, root);
  }
});

test('image layout keeps direct dragging and hides the redundant alignment and balance form', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    await expect(page.getByLabel('图片输出比例', { exact: true })).toBeVisible();
    await expect(page.getByLabel('内容水平对齐', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('内容垂直对齐', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '自动平衡留白', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('预设名称', { exact: true })).toHaveCount(0);
  } finally {
    await finish(app, root);
  }
});

test('entering image layout leaves the background form and drags the original image directly', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    await expect(page.getByText('渐变', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '图片布局', exact: true }).click();
    await expect(page.locator('.image-layout-controls')).toBeVisible();
    await expect(page.getByLabel('内容水平对齐', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '自动平衡留白', exact: true })).toHaveCount(0);

    const horizontal = page.getByLabel('图片横向位置', { exact: true });
    const before = Number(await horizontal.inputValue());
    await drag(page, [200, 150], [280, 200]);
    await expect.poll(async () => Number(await horizontal.inputValue())).toBeGreaterThan(before);
    await expect(page.getByTestId('image-dimensions')).not.toHaveText('400 × 300 px');

    await page.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    for (const label of ['内容水平对齐', '内容垂直对齐', '预设名称']) {
      await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: '自动平衡留白', exact: true })).toHaveCount(0);
    await expect(page.locator('.notice')).toHaveCount(0);
  } finally {
    await finish(app, root);
  }
});

test('the primary send action caches the edited image in Quick Access and closes the editor', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await drag(page, [40, 40], [180, 120]);
    await expect(page.locator('.editor-unsaved-chip')).toHaveText('未保存');
    const edited = await page.getByLabel('截图编辑画布', { exact: true }).evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('easyshot:quick-send');
      ipcMain.handle('easyshot:quick-send', (_event, png: string, name: string, id: string) => {
        Reflect.set(globalThis, '__quickSend', { png, name, id });
        return { ok: true, value: undefined };
      });
    });
    await page.getByRole('button', { name: '发送图片到快捷浮窗', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
    const sent = await app.evaluate(() => Reflect.get(globalThis, '__quickSend') as { png: string; name: string; id: string });
    expect(sent.name).toBe('Object fixture');
    expect(sent.id).toBeTruthy();
    expect(sent.png).toBe(edited);
  } finally {
    await finish(app, root);
  }
});

test('redaction uses mode icons and a compact size control', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await expect(page.getByRole('group', { name: '模糊类型', exact: true })).toBeVisible();
    // Solid cover left the blur group, so the group holds the four blur effects only.
    await expect(page.getByRole('group', { name: '模糊类型', exact: true }).getByRole('button')).toHaveCount(4);
    await page.getByRole('button', { name: '像素化', exact: true }).click();
    await expect(page.getByRole('button', { name: '像素化', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('打码强度', { exact: true })).toBeVisible();
    await expect(page.getByLabel('打码强度', { exact: true })).toHaveValue('12');
    await page.screenshot({ path: info.outputPath('redaction-row-size.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '实心遮盖', exact: true }).click();
    await expect(page.getByRole('button', { name: '实心遮盖', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('实心 · 无参数')).toBeVisible();
    await expect(page.getByLabel('打码强度', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('redaction-row-solid.png'), animations: 'disabled' });
  } finally {
    await finish(app, root);
  }
});

test('mockup presets render in place and persist their transform as project version 17', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '样机展示模式', exact: true }).click();
    const strip = page.getByRole('toolbar', { name: '样机预设', exact: true });
    await expect(strip).toBeVisible();
    await expect(strip.getByRole('button')).toHaveCount(8);
    await expect(page.locator('.editor-strip')).toHaveCount(0);
    await expect(page.locator('.inspector')).toContainText('旋转');

    const canvas = page.getByLabel('截图编辑画布', { exact: true });
    const flat = await canvas.evaluate(element => (element as HTMLCanvasElement).toDataURL());
    await strip.getByRole('button', { name: 'Left Tilt', exact: true }).click();
    await expect(strip.getByRole('button', { name: 'Left Tilt', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => canvas.evaluate(element => (element as HTMLCanvasElement).toDataURL())).not.toBe(flat);

    const path = join(root, 'left-tilt.easyshot');
    await app.evaluate(({ dialog }, output) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
    }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const project = JSON.parse(await readFile(path, 'utf8'));
    expect(project.version).toBe(17);
    expect(project.document.mockup).toEqual({
      presetId: 'left-tilt', rotationX: 0, rotationY: -15, rotationZ: 0, perspective: 0.5,
    });

    await page.getByRole('button', { name: '标注模式', exact: true }).click();
    await expect(strip).toHaveCount(0);
    await expect.poll(() => canvas.evaluate(element => (element as HTMLCanvasElement).toDataURL())).toBe(flat);
  } finally {
    await finish(app, root);
  }
});
