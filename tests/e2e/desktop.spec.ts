import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backToLibrary, openMoreMenu, openEditorAfterCapture, openInspector, startCapture, tapHoverRevealed, saveImageFile } from './annotation-fixture';

// The redesign deleted the Start capturing welcome panel: an app with nothing captured shows the media library heading
// over its empty state, and the capture action moved into that empty state.
async function expectCaptureHome(page: Page) {
  await expect(page.getByRole('heading', { name: '最近捕捉', exact: true })).toBeVisible();
  await expect(page.locator('.library-empty strong')).toHaveText('还没有本地记录');
}

test('real desktop import, edit, crop, export, clipboard and restart history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-e2e-'));
  let app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const page = await app.firstWindow();
    await expectCaptureHome(page);
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 400;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#f1f5f9'; context.fillRect(0, 0, 640, 400);
      context.fillStyle = '#ff0000'; context.fillRect(50, 50, 200, 100);
      return canvas.toDataURL('image/png');
    });
    const input = join(root, 'fixture.png');
    const output = join(root, 'export.png');
    await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.input] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.output });
    }, { input, output });
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    const canvas = page.getByLabel('截图编辑画布');
    await expect(canvas).toBeVisible();
    // The layer section lives in the property drawer, which opens collapsed.
    await openInspector(page);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas missing bounds');
    async function draw(x1: number, y1: number, x2: number, y2: number) {
      const current = await canvas.boundingBox();
      if (!current) throw new Error('Canvas missing bounds');
      await page.mouse.move(current.x + current.width * x1, current.y + current.height * y1);
      await page.mouse.down();
      await page.mouse.move(current.x + current.width * x2, current.y + current.height * y2, { steps: 8 });
      await page.mouse.up();
    }
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await draw(0.05, 0.05, 0.5, 0.5);
    await expect(page.getByText(/^图层 · 1$/)).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByText(/^图层 · \d+$/)).toHaveCount(0);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(page.getByText(/^图层 · 1$/)).toBeVisible();
    await page.getByRole('button', { name: '箭头', exact: true }).click();
    await draw(0.6, 0.6, 0.8, 0.8);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await canvas.click({ position: { x: box.width * 0.6, y: box.height * 0.3 } });
    await page.getByRole('textbox', { name: '画布文字输入', exact: true }).fill('Review this\nSecond line');
    await page.getByRole('textbox', { name: '画布文字输入', exact: true }).press('Control+Enter');
    await expect(page.getByText(/^图层 · 3$/)).toBeVisible();
    await expect.poll(() => canvas.evaluate(element => {
      const pixels = (element as HTMLCanvasElement).getContext('2d')!.getImageData(384, 147, 50, 22).data;
      let redPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 180 && pixels[i + 1] < 130 && pixels[i + 2] < 130) redPixels++;
      return redPixels;
    })).toBeGreaterThan(5);
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await draw(0.7, 0.1, 0.9, 0.5);
    await expect(page.getByText(/^图层 · 4$/)).toBeVisible();
    await expect.poll(() => canvas.evaluate(element => {
      const context = (element as HTMLCanvasElement).getContext('2d')!;
      return [...context.getImageData(448, 100, 1, 1).data];
    })).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('裁剪宽度').fill('320');
    await page.getByLabel('裁剪高度').fill('200');
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('320 × 200 px');
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存');
    const bytes = await readFile(output);
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(320);
    expect(bytes.readUInt32BE(20)).toBe(200);
    const pixels = await app.evaluate(({ nativeImage }, imagePath) => {
      const image = nativeImage.createFromPath(imagePath);
      const bitmap = image.toBitmap();
      const offset = (100 * image.getSize().width + 100) * 4;
      return [...bitmap.subarray(offset, offset + 4)];
    }, output);
    expect(pixels).toEqual([23, 23, 23, 255]);
    // Pin as a sticker lives in the header's more menu, which starts closed.
    await openMoreMenu(page);
    const [pin] = await Promise.all([app.waitForEvent('window'), page.locator('.editor-header').getByRole('button', { name: '置顶贴图', exact: true }).click()]);
    await expect(pin.getByRole('img', { name: '置顶截图' })).toBeVisible();
    const flattened = await pin.evaluate(async () => {
      const result = await window.easyshot.toolWindowData(); if (!result.ok) throw new Error(result.error); return result.value;
    });
    expect(flattened.imageWidth).toBe(320); expect(flattened.imageHeight).toBe(200);
    expect(await app.evaluate(({ nativeImage }, png) => {
      const image = nativeImage.createFromDataURL(png), offset = (100 * image.getSize().width + 100) * 4;
      return [...image.toBitmap().subarray(offset, offset + 4)];
    }, flattened.dataUrl)).toEqual([23, 23, 23, 255]);
    await pin.getByRole('button', { name: '关闭贴图', exact: true }).click();
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const items = await clipboard.read();
      const item = items.find(entry => entry.types.includes('image/png'));
      if (!item) throw new Error('System clipboard did not contain image/png');
      const blob = await item.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
    })).toEqual({ width: 320, height: 200 });
    await page.screenshot({ path: 'test-results/easyshot-editor.png' });
    expect(await page.evaluate(() => typeof window.easyshot)).toBe('object');
    expect(await page.evaluate(() => 'require' in window)).toBe(false);
    await app.close();
    app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
    const reopened = await app.firstWindow();
    await expect(reopened.getByRole('button', { name: '打开 fixture.png', exact: true })).toBeVisible();
    await reopened.getByRole('button', { name: '打开 fixture.png', exact: true }).click();
    await expect(reopened.getByTestId('image-dimensions')).toHaveText('640 × 400 px');
    // Opening the history entry hides the list its delete button lives in, so the restarted document is
    // closed again before the original is removed. The delete only rises out of the card on hover.
    await backToLibrary(reopened);
    await tapHoverRevealed(reopened.getByRole('button', { name: '删除 fixture.png', exact: true }));
    await expectCaptureHome(reopened);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('capture source picker reports real sources or a permission error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-capture-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await openEditorAfterCapture(page);
    await startCapture(page, '新建截图');
    await expect(page.getByRole('dialog', { name: '选择截图来源' })).toBeVisible();
    await expect(page.getByTestId('source-state')).toHaveAttribute('data-state', /ready|error/);
    const state = await page.getByTestId('source-state').getAttribute('data-state');
    console.log(`Capture verification: ${state === 'ready' ? 'real sources available' : 'permission/error path only'}`);
    if (state === 'ready') {
      await page.getByTestId('capture-source').first().click();
      await expect(page.getByLabel('截图编辑画布')).toBeVisible();
      await expect(page.locator('.editor-name p')).not.toHaveText(/^0 × 0/);
    } else {
      await expect(page.getByTestId('source-state')).toContainText(/权限|录制|无法|失败/);
    }
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancelled import and invalid image fail explicitly without fake history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-errors-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });

    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expectCaptureHome(page);
    await expect(page.getByLabel('截图编辑画布')).not.toBeVisible();
    const invalid = join(root, 'broken.png');
    await writeFile(invalid, 'This is not an image');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, invalid);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.getByRole('alert')).toContainText('无法读取图片');
    await expectCaptureHome(page);
    const invalidExport = await page.evaluate(() => window.easyshot.saveImage('data:text/plain,invalid'));
    expect(invalidExport.ok).toBe(false);
    if (!invalidExport.ok) expect(invalidExport.error).toContain('格式无效');
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 0;
    });
    await page.setViewportSize({ width: 1000, height: 700 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/easyshot-compact.png' });
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('first-time macOS capture reaches the OS permission request instead of preemptively blocking', async () => {
  test.skip(process.platform !== 'darwin', 'macOS permission lifecycle only');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-permission-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    await app.evaluate(({ systemPreferences, desktopCapturer }) => {
      systemPreferences.getMediaAccessStatus = () => 'not-determined';
      desktopCapturer.getSources = async () => { throw new Error('OS capture request reached'); };
    });
    const page = await app.firstWindow();
    await openEditorAfterCapture(page);
    await startCapture(page, '新建截图');
    await expect(page.getByTestId('source-state')).toContainText('OS capture request reached');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
