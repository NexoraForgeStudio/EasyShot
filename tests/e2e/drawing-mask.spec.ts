import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEditorAfterCapture, openProject, openSettings, closeSettings, startCapture, setAnnotationColor, saveImageFile } from './annotation-fixture';

const args = [process.env.EASYSHOT_TEST_APP ?? '.'];
async function input(app: ElectronApplication, page: Page, root: string) {
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const ctx = c.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 400, 300); return c.toDataURL();
  });
  const path = join(root, 'drawing.png'); await writeFile(path, Buffer.from(png.split(',')[1], 'base64'));
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
  return { png, path };
}
async function draw(page: Page, points: number[][], shift = false) {
  const box = await page.getByLabel('截图编辑画布').boundingBox(); if (!box) throw new Error('Missing canvas');
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(box.x + points[0][0] * box.width / 400, box.y + points[0][1] * box.height / 300); await page.mouse.down();
  for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x * box.width / 400, box.y + y * box.height / 300, { steps: 3 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}
async function pixel(page: Page, x: number, y: number) {
  return page.getByLabel('截图编辑画布').evaluate((c, [x, y]) => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data], [x, y]);
}
async function cleanup(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await app.close(); await rm(root, { recursive: true, force: true });
}

test('circle and freehand render real curves, loops and dots, undo as strokes and survive versioned project reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-drawing-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await input(app, page, root);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.getByRole('button', { name: '圆形', exact: true })).toBeEnabled();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    for (const name of ['箭头', '矩形', '圆形', '自由画笔', '文字', '打码', '裁剪', '撤销', '重做']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport();
    }
    await page.keyboard.press('e');
    await expect(page.getByRole('button', { name: '圆形', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await setAnnotationColor(page, '标注颜色', '#3478d4');
    await draw(page, [[80, 60], [320, 240]]);
    await expect.poll(() => pixel(page, 80, 150)).toEqual([52, 120, 212, 255]);
    expect(await pixel(page, 200, 150)).toEqual([255, 255, 255, 255]);
    await page.keyboard.press('p');
    await expect(page.getByRole('button', { name: '自由画笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await draw(page, [[110, 120], [280, 120], [280, 210], [110, 120]]);
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await expect.poll(() => pixel(page, 200, 120)).toEqual([52, 120, 212, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 200, 120)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await draw(page, [[40, 40]]);
    await expect.poll(() => pixel(page, 40, 40)).toEqual([52, 120, 212, 255]);
    const box = await page.getByLabel('截图编辑画布').boundingBox(); if (!box) throw new Error('Missing canvas');
    await page.mouse.move(box.x + 50, box.y + 260); await page.mouse.down(); await page.mouse.move(box.x + 100, box.y + 260);
    await page.getByLabel('截图编辑画布').dispatchEvent('pointercancel'); await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    const project = join(root, 'drawing.easyshot'), output = join(root, 'drawing-output.png');
    await app.evaluate(({ dialog }, { project, output }) => { dialog.showSaveDialog = async (_owner, options) => ({ canceled: false, filePath: String(options.defaultPath).endsWith('.easyshot') ? project : output }); }, { project, output });
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(project, 'utf8'));
    expect(saved.version).toBe(2);
    expect(saved.document.annotations.map((a: { type: string }) => a.type)).toEqual(['ellipse', 'freehand', 'freehand']);
    const points = saved.document.annotations[1].points;
    expect(points.length).toBeGreaterThan(4);
    expect(points[0]).toEqual(points.at(-1));
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, project);
    await openProject(page);
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    expect(await app.evaluate(({ nativeImage }, output) => [...nativeImage.createFromPath(output).crop({ x: 200, y: 120, width: 1, height: 1 }).toBitmap().subarray(0, 4)], output)).toEqual([212, 120, 52, 255]);
  } finally { await cleanup(app, root); }
});

test('circular constraint, cropped coordinates and opaque redaction also apply to new drawing tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-drawing-crop-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await input(app, page, root);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await page.getByRole('button', { name: '圆形', exact: true }).click();
    await draw(page, [[50, 50], [250, 150]], true);
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await draw(page, [[160, 100], [240, 180]]);
    await page.getByRole('button', { name: '自由画笔', exact: true }).click();
    await setAnnotationColor(page, '标注颜色', '#3478d4');
    await draw(page, [[120, 140], [280, 140]]);
    await expect.poll(() => pixel(page, 200, 140)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    for (const [label, value] of [['裁剪横向位置', '100'], ['裁剪纵向位置', '80'], ['裁剪宽度', '200'], ['裁剪高度', '120']]) await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('200 × 120 px');
    await expect.poll(() => pixel(page, 100, 60)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制图片');
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const item = (await clipboard.read())[0], blob = await item.getType('image/png');
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      return { ...image.getSize(), center: [...image.crop({ x: 100, y: 60, width: 1, height: 1 }).toBitmap().subarray(0, 4)] };
    })).toEqual({ width: 200, height: 120, center: [23, 23, 23, 255] });
    const project = join(root, 'circle.easyshot');
    await app.evaluate(({ dialog }, project) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: project }); }, project);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const circle = JSON.parse(await readFile(project, 'utf8')).document.annotations[0];
    expect(circle.width).toBe(circle.height); expect(circle.width).toBeCloseTo(100);
  } finally { await cleanup(app, root); }
});

test('a stroke at exactly 4096 samples reports its limit instead of silently dropping the release position', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-drawing-limit-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await input(app, page, root);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await page.getByRole('button', { name: '自由画笔', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
    if (!box) throw new Error('Missing canvas');
    await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down();
    await canvas.evaluate(c => {
      const box = c.getBoundingClientRect();
      for (let i = 0; i < 4095; i++) c.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: 1,
        clientX: box.x + (40 + i % 2) * box.width / 400,
        clientY: box.y + (40 + i % 2) * box.height / 300,
      }));
    });
    await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await expect(page.getByRole('alert')).toContainText('4096');
    const project = join(root, 'limit.easyshot');
    await app.evaluate(({ dialog }, project) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: project }); }, project);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    expect(JSON.parse(await readFile(project, 'utf8')).document.annotations[0].points).toHaveLength(4096);
  } finally { await cleanup(app, root); }
});

test('desktop masking is opt-in and encloses actual frame acquisition, never selection or failure recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mask-ui-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    // Quick Access ships enabled; this scenario counts windows, so opt out before capturing.
    const quick = await page.evaluate(() => window.easyshot.setQuickAccessEnabled(false));
    if (!quick.ok) throw new Error(quick.error);
    const { png } = await input(app, page, root);
    // This scenario follows each capture into the editor, which only happens when Open the editor after capturing is on.
    await openEditorAfterCapture(page);
    await app.evaluate(({ app, desktopCapturer, nativeImage, systemPreferences, screen }, png) => {
      const require = process.getBuiltinModule('module').createRequire(process.getBuiltinModule('path').join(app.getAppPath(), 'package.json'));
      const { DesktopMask } = require(process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/electron/desktop-mask.js'));
      const state = { active: false, calls: 0, fail: false, frames: 0, maskedFrames: 0 };
      Reflect.set(globalThis, '__mask', state);
      DesktopMask.prototype.capture = async function<T>(take: () => Promise<T>) {
        state.calls++; state.active = true;
        try { if (state.fail) throw new Error('wallpaper unavailable'); return await take(); }
        finally { state.active = false; }
      };
      systemPreferences.getMediaAccessStatus = () => 'granted';
      desktopCapturer.getSources = async options => {
        if (options.thumbnailSize?.width !== 320) { state.frames++; if (state.active) state.maskedFrames++; }
        const displays = screen.getAllDisplays(), targets = options.thumbnailSize?.width === 320 ? displays.slice(0, 1) : displays;
        return targets.map((display, i) => ({ id: `screen:mask:${i}`, name: 'Mask fixture', display_id: String(display.id), appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }));
      };
    }, png);
    const settings = await openSettings(page);
    const toggle = settings.getByRole('checkbox', { name: '截图时隐藏桌面图标' });
    await expect(toggle).not.toBeChecked(); await toggle.check();
    await closeSettings(settings);
    await startCapture(page, '新建截图');
    await page.getByTestId('capture-source').click();
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    expect(await app.evaluate(() => Reflect.get(globalThis, '__mask'))).toEqual({ active: false, calls: 1, fail: false, frames: 1, maskedFrames: 1 });
    const opened = app.waitForEvent('window');
    await startCapture(page, '框选截图');
    const region = await opened;
    await expect(region.locator('.region-window')).toBeVisible();
    expect(await app.evaluate(() => Reflect.get(globalThis, '__mask').active)).toBe(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 框选截图')!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
    await expect(page.getByRole('button', { name: '框选截图', exact: true })).toBeEnabled();
    await app.evaluate(() => { Reflect.get(globalThis, '__mask').fail = true; });
    await startCapture(page, '新建截图'); await page.getByTestId('capture-source').click();
    await expect(page.getByRole('dialog')).toContainText('wallpaper unavailable');
    await page.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    expect(await app.evaluate(() => Reflect.get(globalThis, '__mask').active)).toBe(false);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(1);
    await openSettings(page);
    await expect(toggle).toBeChecked(); await toggle.uncheck();
    await closeSettings(settings);
    await startCapture(page, '新建截图'); await page.getByTestId('capture-source').click();
    // The capture now lands in the editor, so the proof that the pipeline released its lock is the editor's
    // own remaining save action, which is enabled only once the capture is a live document.
    await expect(page.getByRole('button', { name: '保存项目', exact: true })).toBeEnabled();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(2);
  } finally { await cleanup(app, root); }
});
