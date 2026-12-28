import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { writeFile, readFile, readdir, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FrameStyle } from '../../src/shared/model';
import { closeBackgroundPanel, finish, openBackgroundPanel, openProject, pixel, saveImageFile, setMinimumSize, setup } from './annotation-fixture';

// The redesign removed the Preset name field and its Save button: the panel applies a background and lists stored
// presets, but a preset is written through framePresets.save, whose payload is the frame the document now
// carries. Saving the project is how a spec reads that frame back.
async function saveProject(app: ElectronApplication, page: Page, root: string, name: string) {
  const file = join(root, `${name}.easyshot`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存项目');
  return JSON.parse(await readFile(file, 'utf8')) as { document: { frame: FrameStyle } };
}

async function storePreset(page: Page, name: string, frame: FrameStyle) {
  const stored = await page.evaluate(([name, frame]) => window.easyshot.saveFramePreset(name, frame), [name, frame] as const);
  if (!stored.ok) throw new Error(stored.error);
  await closeBackgroundPanel(page);
  await openBackgroundPanel(page);
}

test('JPEG and WebP normalize to portable PNG and truncated PNG cannot be saved as a preset', async () => {
  const { app, page, root } = await setup(true, false, []);
  try {
    await openBackgroundPanel(page);
    for (const mode of [{ mime: 'image/jpeg', alpha: false }, { mime: 'image/webp', alpha: false }, { mime: 'image/webp', alpha: true }]) {
      const name = mode.alpha ? `${mode.mime} alpha` : mode.mime;
      const source = await page.evaluate(({ mime, alpha }) => {
        const c = document.createElement('canvas'); c.width = 32; c.height = 24;
        const ctx = c.getContext('2d')!; ctx.fillStyle = '#276481'; ctx.fillRect(0, 0, 32, 24);
        if (alpha) ctx.clearRect(0, 0, 8, 24);
        return c.toDataURL(mime);
      }, mode);
      expect(source.startsWith(`data:${mode.mime};base64,`)).toBe(true);
      const input = join(root, mode.mime.endsWith('jpeg') ? 'source.jpg' : 'source.webp');
      await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
      await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
      await expect(page.getByRole('alert')).toHaveCount(0);
      // The redesign removed the Preset name field and its Save button, so the import commits the background to the
      // document and the saved project carries the normalised PNG the old preset used to store.
      const saved = await saveProject(app, page, root, `background-${name.replace(/\W+/g, '-')}`);
      const image = saved.document.frame.image!;
      expect(image.source.startsWith('data:image/png;base64,')).toBe(true);
      expect([image.width, image.height]).toEqual([32, 24]);
      const reference = await page.evaluate(async source => {
        const image = new Image(); image.src = source; await image.decode();
        const c = document.createElement('canvas'); c.width = 32; c.height = 24;
        c.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0);
        return c.toDataURL();
      }, source);
      expect(await app.evaluate(({ nativeImage }, { reference, after }) =>
        nativeImage.createFromDataURL(reference).toBitmap().equals(nativeImage.createFromDataURL(after).toBitmap()),
      { reference, after: image.source })).toBe(true);
    }
    const invalid = await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 32; c.height = 24;
      const bytes = atob(c.toDataURL().split(',')[1]), source = `data:image/png;base64,${btoa(bytes.slice(0, 33) + bytes.slice(-12))}`;
      return window.easyshot.saveFramePreset('Truncated', { background: 'image', image: { source, width: 32, height: 24 },
        color: '#ffffff', colorEnd: '#087f72', padding: 24, radius: 0, shadow: 'none' });
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error).toContain('背景');
    await expect(page.getByRole('button', { name: '使用预设 Truncated', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('embedded image cover, alpha/crop, PNG, clipboard and editable restart preserve exact pixels offline', async ({}, info) => {
  const fixture = await setup(true, false, []);
  let { app, page } = fixture;
  const { root, project } = fixture;
  try {
    await openBackgroundPanel(page);
    project.document.source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 300;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 400, 300);
      ctx.fillStyle = '#00a070'; ctx.fillRect(0, 0, 400, 20); ctx.fillRect(0, 0, 20, 300);
      ctx.fillStyle = '#e94552'; ctx.fillRect(100, 100, 40, 40);
      ctx.clearRect(160, 160, 40, 40);
      return c.toDataURL();
    });
    await writeFile(fixture.path, JSON.stringify(project));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, fixture.path);
    await openProject(page);
    // Reopening the project returns the inspector to its default panel, so the wallpaper control
    // the test is about has to be re-opened before it can be clicked.
    await openBackgroundPanel(page);
    const source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 160; c.height = 80;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#123456'; ctx.fillRect(0, 0, 80, 80);
      ctx.fillStyle = '#efab45'; ctx.fillRect(80, 0, 80, 80);
      ctx.clearRect(40, 0, 20, 80);
      return c.toDataURL();
    });
    const input = join(root, 'wallpaper.png'), path = join(root, 'portable.easyshot'), output = join(root, 'export.png');
    await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
    await page.getByLabel('画面圆角', { exact: true }).fill('0');
    await page.getByLabel('阴影强度', { exact: true }).fill('0');
    await expect.poll(() => pixel(page, 360, 5)).toEqual([239, 171, 69, 255]);
    await expect.poll(() => pixel(page, 80, 5)).toEqual([0, 0, 0, 0]);
    await expect.poll(() => pixel(page, 30, 30)).toEqual([255, 255, 255, 255]);
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    const equal = await app.evaluate(({ nativeImage }, { output, expected }) => nativeImage.createFromPath(output).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { output, expected });
    expect(equal).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const items = await clipboard.read(), bytes = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await bytes.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.version).toBe(5);
    expect(saved.document.crop).toEqual(project.document.crop);
    expect(saved.document.frame.image).toMatchObject({ width: 160, height: 80 });
    expect(await app.evaluate(({ nativeImage }, { original, embedded }) =>
      nativeImage.createFromDataURL(original).toBitmap().equals(nativeImage.createFromDataURL(embedded).toBitmap()),
    { original: source, embedded: saved.document.frame.image.source })).toBe(true);
    const reference = await page.evaluate(async ({ source, foreground }) => {
      const c = document.createElement('canvas'); c.width = 368; c.height = 288;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      const back = new Image(); back.src = source; await back.decode();
      ctx.drawImage(back, -104, 0, 576, 288);
      const front = new Image(); front.src = foreground; await front.decode();
      ctx.drawImage(front, 20, 20, 320, 240, 24, 24, 320, 240);
      return c.toDataURL();
    }, { source, foreground: project.document.source });
    expect(expected).toBe(reference);
    await rm(input);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'fresh') } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await page.screenshot({ path: info.outputPath('image-background.png') });
  } finally { await finish(app, root); }
});

test('the wallpaper gallery applies as it is chosen, undoes exactly and fits the minimum window', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await setMinimumSize(app, page);
    await openBackgroundPanel(page);
    const canvas = page.getByLabel('截图编辑画布'), images: string[] = [];
    for (const name of ['极光流线', '暖日沙丘', '蓝图网格']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('image-dimensions')).toHaveText('496 × 396 px');
      images.push(await canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL()));
      expect(await pixel(page, 0, 0)).not.toEqual([0, 0, 0, 0]);
    }
    expect(new Set(images).size).toBe(3);
    // The redesign deleted Balance the padding automatically together with the apply button, so the panel's own padding slider is now
    // the one-step change the gallery has to undo; 48 is the padding every wallpaper preset ships with.
    const padding = page.getByLabel('画面留白', { exact: true });
    await expect(padding).toHaveValue('48');
    await padding.fill('24');
    await expect(page.getByTestId('image-dimensions')).toHaveText('448 × 348 px');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(padding).toHaveValue('48');
    await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(images[2]);
    // With no apply button the panel's own controls are the interaction, so they stay reachable at minimum height.
    const height = await page.evaluate(() => window.innerHeight);
    for (const control of [page.locator('.frame-preset-trigger'), padding, page.getByLabel('阴影强度', { exact: true })]) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box).not.toBeNull(); expect(box!.y).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    }
    await page.getByRole('button', { name: '蓝图网格', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('preset-gallery.png') });
  } finally { await finish(app, root); }
});

test('saved wallpaper presets survive restart and roll back on atomic save/delete failure', async () => {
  const fixture = await setup(false, false, []);
  let { app, page } = fixture;
  const { root, path } = fixture;
  try {
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '极光流线', exact: true }).click();
    // The redesign removed the Preset name field and its Save button, so a spec can only write the preset store
    // through the IPC the panel reads back — and the frame it writes is the one the document carries.
    const frame = (await saveProject(app, page, root, 'wallpaper-source')).document.frame;
    await storePreset(page, '我的离线预设', frame);
    await expect(page.getByRole('button', { name: '使用预设 我的离线预设', exact: true })).toBeVisible();
    // Choosing a wallpaper now commits, so the window is dirty and the restart has to answer the native unsaved-changes guard.
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '使用预设 我的离线预设', exact: true }).click();
    await expect(page.getByRole('button', { name: '极光流线', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const storage = join(root, 'frame-presets.json'), bytes = await readFile(storage);
    expect(JSON.parse(bytes.toString('utf8')).presets.map((preset: { name: string }) => preset.name)).toEqual(['我的离线预设']);
    await rm(storage); await mkdir(storage);
    // The rename target is a directory, which is the failure the atomic writer has to survive: the store keeps
    // serving the previous list, and because the redesign removed the save button, the delete row is the surface
    // that still reports the rollback in the UI.
    const failed = await page.evaluate(([name, frame]) => window.easyshot.saveFramePreset(name, frame), ['失败预设', frame] as const);
    expect(failed.ok).toBe(false);
    expect(await page.evaluate(async () => {
      const result = await window.easyshot.framePresets();
      if (!result.ok) throw new Error(result.error);
      return result.value.map(preset => preset.name);
    })).toEqual(['我的离线预设']);
    expect((await readdir(root)).filter(entry => entry.startsWith('.frame-presets.json.'))).toEqual([]);
    await page.getByRole('button', { name: '删除预设 我的离线预设', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: '使用预设 我的离线预设', exact: true })).toBeVisible();
    await rm(storage, { recursive: true }); await writeFile(storage, bytes);
    await page.getByRole('button', { name: '删除预设 我的离线预设', exact: true }).click();
    await expect(page.getByRole('button', { name: '使用预设 我的离线预设', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('cancelled or corrupt background import is explicit, keeps the current background and never enters screenshot history', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '柔和青绿', exact: true }).click();
    const history = await page.evaluate(() => window.easyshot.history());
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
    await expect(page.getByRole('button', { name: '柔和青绿', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const input = join(root, 'invalid.png'); await writeFile(input, 'not a PNG');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('背景');
    await expect(page.getByRole('button', { name: '柔和青绿', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.easyshot.history())).toEqual(history);
    await expect(page.getByTestId('image-dimensions')).toHaveText('496 × 396 px');
  } finally { await finish(app, root); }
});

test('saved image preset retains normalized pixels after original file removal and process restart', async () => {
  const fixture = await setup(true, false, []);
  let { app, page } = fixture;
  const { root, path, project } = fixture;
  try {
    await openBackgroundPanel(page);
    const source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 32; c.height = 24;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#276481'; ctx.fillRect(0, 0, 32, 24);
      return c.toDataURL();
    });

    const input = join(root, 'preset-source.png');
    await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
    await page.getByLabel('画面圆角', { exact: true }).fill('12');
    await page.getByLabel('阴影强度', { exact: true }).fill('0');
    const reference = await page.evaluate(async ({ source, foreground }) => {
      const c = document.createElement('canvas'); c.width = 368; c.height = 288;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      const back = new Image(); back.src = source; await back.decode();
      ctx.drawImage(back, -8, 0, 384, 288);
      const content = document.createElement('canvas'); content.width = 320; content.height = 240;
      const mask = content.getContext('2d', { willReadFrequently: true })!;
      mask.beginPath(); mask.roundRect(0, 0, 320, 240, 12); mask.clip();
      const front = new Image(); front.src = foreground; await front.decode();
      mask.drawImage(front, 20, 20, 320, 240, 0, 0, 320, 240);
      ctx.drawImage(content, 24, 24);
      return c.toDataURL();
    }, { source, foreground: project.document.source });
    // The hand-built model pins the deterministic cover/crop/inset/radius composition. Skia's shadow blur then
    // rounds the soft-shadow fringe by one level between the app's long-lived composited canvas and a fresh
    // model canvas on Windows, so the shadowed frame is pinned instead by its own pre-restart pixels below.
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(reference);
    await page.getByLabel('阴影强度', { exact: true }).fill('1');
    await expect.poll(() => pixel(page, 100, 18)).not.toEqual([39, 100, 129, 255]);
    // The panel has no save button any more, so the document's own frame is what a preset stores — and the
    // saved project is how a spec reads that frame back to hand it to the store.
    const frame = (await saveProject(app, page, root, 'embedded-pixels')).document.frame;
    await storePreset(page, 'Embedded pixels', frame);
    await expect(page.getByRole('button', { name: '使用预设 Embedded pixels', exact: true })).toBeVisible();
    await expect.poll(() => pixel(page, 0, 0)).toEqual([39, 100, 129, 255]);
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await rm(input);
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: '使用预设 Embedded pixels', exact: true }).click();
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});
