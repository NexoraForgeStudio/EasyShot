import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EditorDocument, FrameStyle, ImageFrameLayout, ProjectFile } from '../../src/shared/model';
import { openProject, backToLibrary, setup, finish, drag, openBackgroundPanel, closeBackgroundPanel, saveImageFile, openRecorder, openHomeDrawer } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

const png = (page: Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
const baseFrame: FrameStyle = { background: 'transparent', color: '#123456', colorEnd: '#efab45', padding: 7, radius: 0, shadow: 'none' };
const centered: ImageFrameLayout = { aspect: '16:9', horizontal: 'center', vertical: 'center' };

async function scene(layout?: ImageFrameLayout) {
  const fixture = await setup(false, false, []), { page, path } = fixture, before = await png(page);
  const source = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const context = c.getContext('2d', { willReadFrequently: true })!, pixels = context.createImageData(400, 300);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      pixels.data.set([(x * 13 + y * 7) % 256, (x * 3 + y * 29) % 256, (x * 31 + y * 17) % 256,
        [0, 127, 255][(x + y) % 3]], (y * 400 + x) * 4);
    }
    context.putImageData(pixels, 0, 0); return c.toDataURL();
  });
  const document: EditorDocument = { source, width: 400, height: 300,
    crop: { x: 20, y: 30, width: 201, height: 100 }, annotations: [],
    frame: { ...baseFrame, ...(layout ? { layout } : {}) } };
  await writeFile(path, JSON.stringify({ format: 'easyshot', version: layout ? 15 : 1, name: 'Image composition', document }));
  await openProject(page);
  await expect.poll(() => png(page)).not.toBe(before);
  await openBackgroundPanel(page);
  return { ...fixture, document };
}

async function save(app: ElectronApplication, page: Page, root: string, name: string): Promise<ProjectFile> {
  const path = join(root, `${name}.easyshot`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存项目');
  return JSON.parse(await readFile(path, 'utf8'));
}

async function matches(app: ElectronApplication, page: Page, expected: string) {
  await expect.poll(async () => app.evaluate(({ nativeImage }, { actual, expected }) => {
    const a = nativeImage.createFromDataURL(actual), b = nativeImage.createFromDataURL(expected);
    return { size: a.getSize(), same: a.toBitmap().equals(b.toBitmap()) };
  }, { actual: await png(page), expected })).toEqual({
    size: await app.evaluate(({ nativeImage }, expected) => nativeImage.createFromDataURL(expected).getSize(), expected), same: true,
  });
}

// The editor redesign left Output ratio as the only layout control in the frame panel — the
// Horizontal content alignment/Vertical alignment pickers and their output-size hint are gone. Anchor layouts are still part of the
// product: a saved project or preset carries them and the renderer honours them, which is what these
// oracles compare. So the off-centre geometry is applied through the project file rather than a control
// that no longer exists, and the aspect a spec needs is still chosen in the UI.
async function setAspect(page: Page, aspect: ImageFrameLayout['aspect']) {
  await page.getByLabel('图片输出比例', { exact: true }).selectOption(aspect);
}
async function anchorLayout(app: ElectronApplication, page: Page, root: string, path: string, layout: ImageFrameLayout): Promise<EditorDocument> {
  // 16:9 is not a legal Windows file name, and the save dialog would answer with a bare EINVAL rename error.
  const slug = `${layout.aspect.replace(':', 'x')}-${layout.horizontal}-${layout.vertical}`;
  const project = await save(app, page, root, `anchor-${slug}`);
  project.document.frame = { ...(project.document.frame ?? baseFrame), layout };
  // An anchor layout is a version-15 document; the project the panel just wrote may carry a lower version.
  if (project.version < 15) project.version = 15;
  await writeFile(path, JSON.stringify(project));
  await openProject(page);
  await openBackgroundPanel(page);
  return project.document;
}

async function reference(page: Page, doc: EditorDocument, jpeg?: { width: number; height: number; matte: string; quality: number }) {
  return page.evaluate(async ({ doc, jpeg }) => {
    const f = doc.frame!, choice = f.layout;
    const baseWidth = doc.crop.width + f.padding * 2, baseHeight = doc.crop.height + f.padding * 2;
    let width = baseWidth, height = baseHeight;
    if (choice && choice.aspect !== 'native') {
      const [a, b] = choice.aspect.split(':').map(Number);
      let units = 1;
      while (units * a < baseWidth || units * b < baseHeight) units++;
      width = units * a; height = units * b;
    }
    const extraX = width - baseWidth, extraY = height - baseHeight;
    const x = f.padding + (choice?.horizontal === 'left' ? 0 : choice?.horizontal === 'right' ? extraX : Math.floor(extraX / 2));
    const y = f.padding + (choice?.vertical === 'top' ? 0 : choice?.vertical === 'bottom' ? extraY : Math.floor(extraY / 2));
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const c = canvas.getContext('2d', { willReadFrequently: true })!;
    if (f.background === 'solid') { c.fillStyle = f.color; c.fillRect(0, 0, width, height); }
    if (f.background === 'gradient') {
      const gradient = c.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, f.color); gradient.addColorStop(1, f.colorEnd);
      c.fillStyle = gradient; c.fillRect(0, 0, width, height);
    }
    if (f.background === 'image') {
      const image = new Image(); image.src = f.image!.source; await image.decode();
      const scale = Math.max(width / image.width, height / image.height), w = image.width * scale, h = image.height * scale;
      c.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
    }
    const content = document.createElement('canvas'); content.width = doc.crop.width; content.height = doc.crop.height;
    const cc = content.getContext('2d', { willReadFrequently: true })!;
    cc.save();
    if (f.radius) {
      cc.beginPath(); cc.roundRect(0, 0, content.width, content.height, Math.min(f.radius, content.width / 2, content.height / 2)); cc.clip();
    }
    if (doc.imageLayers) {
      cc.save(); cc.translate(-doc.crop.x, -doc.crop.y);
      for (const layer of doc.imageLayers) {
        const image = new Image(); image.src = layer.source; await image.decode();
        const width = layer.width * layer.scale, height = layer.height * layer.scale;
        cc.save(); cc.translate(layer.x + width / 2, layer.y + height / 2); cc.rotate(layer.rotation * Math.PI / 180);
        cc.drawImage(image, -width / 2, -height / 2, width, height); cc.restore();
      }
      cc.restore();
    } else {
      const image = new Image(); image.src = doc.source; await image.decode();
      cc.drawImage(image, doc.crop.x, doc.crop.y, content.width, content.height, 0, 0, content.width, content.height);
    }
    cc.translate(-doc.crop.x, -doc.crop.y);
    for (const a of doc.annotations) {
      if (a.type !== 'redact') throw new Error('Independent frame oracle only supports opaque masks');
      cc.save();
      if (a.rotation) {
        cc.translate(a.x + a.width / 2, a.y + a.height / 2); cc.rotate(a.rotation * Math.PI / 180);
        cc.translate(-a.x - a.width / 2, -a.y - a.height / 2);
      }
      cc.fillStyle = '#171717'; cc.fillRect(Math.floor(a.x), Math.floor(a.y), Math.ceil(a.width + 1), Math.ceil(a.height + 1));
      cc.restore();
    }
    cc.restore();
    if (f.shadow !== 'none') {
      c.shadowColor = f.shadow === 'soft' ? '#00000040' : '#00000070';
      c.shadowBlur = f.shadow === 'soft' ? 16 : 32; c.shadowOffsetY = f.shadow === 'soft' ? 6 : 12;
    }
    c.drawImage(content, x, y);
    if (doc.flip?.horizontal || doc.flip?.vertical) {
      const pixels = c.getImageData(0, 0, width, height), mirrored = c.createImageData(width, height);
      for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
        const input = ((doc.flip.vertical ? height - 1 - py : py) * width + (doc.flip.horizontal ? width - 1 - px : px)) * 4;
        mirrored.data.set(pixels.data.subarray(input, input + 4), (py * width + px) * 4);
      }
      c.putImageData(mirrored, 0, 0);
    }
    if (jpeg) {
      const target = document.createElement('canvas'); target.width = jpeg.width; target.height = jpeg.height;
      const context = target.getContext('2d', { willReadFrequently: true })!;
      context.fillStyle = jpeg.matte; context.fillRect(0, 0, target.width, target.height);
      context.imageSmoothingQuality = 'high'; context.drawImage(canvas, 0, 0, target.width, target.height);
      return target.toDataURL('image/jpeg', jpeg.quality / 100);
    }
    return canvas.toDataURL();
  }, { doc, jpeg });
}

test('every image aspect commits as it is chosen, and an anchored layout from the project still renders exactly', async () => {
  test.setTimeout(180000);
  const { app, page, root, path, document } = await scene();
  try {
    await expect(page.getByLabel('图片输出比例', { exact: true })).toHaveValue('native');
    const original = await png(page);
    // Every choice is its own commit, so undo and redo step one control at a time.
    await setAspect(page, '16:9');
    await expect(page.getByTestId('image-dimensions')).toHaveText('224 × 126 px');
    const sixteenByNine = await reference(page, { ...document, frame: { ...baseFrame, layout: centered } });
    await matches(app, page, sixteenByNine);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await matches(app, page, original);
    await expect(page.getByLabel('图片输出比例', { exact: true })).toHaveValue('native');
    await page.getByRole('button', { name: '重做', exact: true }).click(); await matches(app, page, sixteenByNine);
    for (const aspect of ['native', '1:1', '4:3', '3:4', '16:9', '9:16'] as const) {
      await setAspect(page, aspect);
      await matches(app, page, await reference(page, { ...document, frame: { ...baseFrame, layout: { ...centered, aspect } } }));
    }
    // Zero-padding top-left composition still needs a separate unscaled content layer.
    await page.getByLabel('画面留白', { exact: true }).fill('0');
    const expected = await anchorLayout(app, page, root, path, { aspect: '1:1', horizontal: 'left', vertical: 'top' });
    expect(expected.frame!.layout).toEqual({ aspect: '1:1', horizontal: 'left', vertical: 'top' });
    expect(expected.frame!.padding).toBe(0);
    await matches(app, page, await reference(page, expected));
    expect((await save(app, page, root, 'unchanged-source')).document).toEqual(expected);
  } finally { await finish(app, root); }
});

test('image-cover background, crop, rounded alpha, shadow, privacy, flips and portable preset/export pixels stay exact', async () => {
  const { app, page, root, document, path } = await scene();
  try {
    await anchorLayout(app, page, root, path, { ...centered, horizontal: 'right', vertical: 'bottom' });
    const source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 160; c.height = 80;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#123456'; ctx.fillRect(0, 0, 80, 80); ctx.fillStyle = '#efab45'; ctx.fillRect(80, 0, 80, 80);
      ctx.clearRect(30, 10, 20, 50); return c.toDataURL();
    });
    const input = join(root, 'background.png');
    await writeFile(input, Buffer.from(source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, input);
    await page.getByRole('button', { name: '导入背景图片', exact: true }).click();
    await expect(page.getByRole('button', { name: '当前背景图片', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('画面圆角', { exact: true }).fill('12');
    await page.getByLabel('阴影强度', { exact: true }).fill('1');
    await closeBackgroundPanel(page);
    const first = await save(app, page, root, 'base');
    first.document.annotations = [{ id: 'opaque', type: 'redact', x: 60, y: 60, width: 40, height: 20, rotation: 17, color: '#171717', stroke: 4 }];
    await writeFile(path, JSON.stringify(first));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    const expectedDoc = { ...first.document, flip: { horizontal: true, vertical: true } };
    const expected = await reference(page, expectedDoc); await matches(app, page, expected);
    const output = join(root, 'composition.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(output);
    expect(await app.evaluate(({ nativeImage }, { output, expected }) => {
      const actual = nativeImage.createFromPath(output), ref = nativeImage.createFromDataURL(expected);
      return actual.getSize().width === ref.getSize().width && actual.getSize().height === ref.getSize().height && actual.toBitmap().equals(ref.toBitmap());
    }, { output, expected })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const items = await clipboard.read(), bytes = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await bytes.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    // The redesign removed the Preset name field and its Save button, but a preset is still stored through the
    // same frame-preset file the panel reads, so the one this spec needs is saved through that API and
    // the panel is re-opened to pick it up.
    const presetSource = await save(app, page, root, 'preset-source');
    const storedPreset = await page.evaluate(frame => window.easyshot.saveFramePreset('Exact image layout', frame), presetSource.document.frame);
    if (!storedPreset.ok) throw new Error(storedPreset.error);
    await openBackgroundPanel(page);
    const preset = page.getByRole('button', { name: '使用预设 Exact image layout', exact: true });
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
    await anchorLayout(app, page, root, path, { ...centered, horizontal: 'left', vertical: 'top' });
    await expect(preset).toHaveAttribute('aria-pressed', 'false');
    await preset.click();
    // The alignment pickers that used to confirm the restored anchor are gone with the panel, so the
    // preset's effect is read where it still has to be visible: the rendered composition itself.
    expect(await png(page)).toBe(expected);
    const saved = await save(app, page, root, 'portable');
    expect(saved.version).toBe(15); expect(saved.document).toEqual(expectedDoc);
    expect(saved.document.source).toBe(document.source);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'portable.easyshot'));
    await openProject(page); await matches(app, page, expected);
    const persisted = JSON.parse(await readFile(join(root, 'frame-presets.json'), 'utf8'));
    expect(persisted.version).toBe(2); expect(persisted.presets[0].frame).toEqual(saved.document.frame);
  } finally { await finish(app, root); }
});

test('asymmetric mapping keeps annotation, path, inline text and crop overlays editable before and after flips', async () => {
  const { app, page, root, path } = await scene();
  try {
    await anchorLayout(app, page, root, path, { ...centered, horizontal: 'right', vertical: 'bottom' });
    await closeBackgroundPanel(page);
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [36, 39], [116, 79]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const selection = page.getByTestId('annotation-selection'), canvas = page.getByLabel('截图编辑画布');
    const box = await canvas.boundingBox(), selected = await selection.boundingBox();
    if (!box || !selected) throw new Error('Missing composition canvas or annotation overlay');
    const scale = box.width / 224;
    expect(selected.x).toBeCloseTo(box.x + 36 * scale - 4, 1);
    expect(selected.y).toBeCloseTo(box.y + 39 * scale - 4, 1);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '直线', exact: true }).click();
    await drag(page, [184, 109], [124, 99]);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    const node = page.getByRole('button', { name: '路径节点控制点', exact: true }), nodeBox = await node.boundingBox();
    const flippedBox = await canvas.boundingBox();
    if (!nodeBox || !flippedBox) throw new Error('Missing flipped path node');
    expect(nodeBox.x + nodeBox.width / 2).toBeCloseTo(flippedBox.x + 184 * flippedBox.width / 224, 1);
    expect(nodeBox.y + nodeBox.height / 2).toBeCloseTo(flippedBox.y + 109 * flippedBox.height / 126, 1);
    await node.press('ArrowRight');
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [74, 39], [74, 39]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await expect(input).toBeFocused(); await input.fill('ALIGN');
    const inline = await input.boundingBox();
    // The style strip takes another row for the text tool, which pushes the canvas down, so the surface
    // the inline editor is mapped onto is measured again instead of reusing the line tool's box.
    const textBox = await canvas.boundingBox();
    if (!inline || !textBox) throw new Error('Missing flipped inline editor');
    expect(inline.y).toBeCloseTo(textBox.y + 39 * textBox.height / 126, 1);
    await input.press('Control+Enter');
    const saved = await save(app, page, root, 'mapped');
    expect(saved.document.annotations[0]).toMatchObject({ x: 40, y: 50, width: 80, height: 40 });
    expect(saved.document.annotations[1]).toMatchObject({ x: 43, y: 120, end: { x: 104, y: 110 } });
    expect(saved.document.annotations[2]).toMatchObject({ x: 154, y: 50, text: 'ALIGN' });
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await drag(page, [194, 29], [114, 89]);
    const crop = await page.getByTestId('crop-selection').boundingBox(), cropCanvas = await canvas.boundingBox();
    if (!crop || !cropCanvas) throw new Error('Missing flipped crop overlay');
    expect(crop.x).toBeCloseTo(cropCanvas.x + 114 * cropCanvas.width / 224, 1);
    expect(crop.y).toBeCloseTo(cropCanvas.y + 29 * cropCanvas.height / 126, 1);
    await page.getByRole('button', { name: '应用裁剪', exact: true }).click();
    const cropped = await save(app, page, root, 'cropped');
    expect(cropped.document.crop).toEqual({ x: 34, y: 40, width: 80, height: 60 });
    expect(cropped.document.annotations).toEqual(saved.document.annotations);
    expect(cropped.document.frame).toEqual(saved.document.frame);
  } finally { await finish(app, root); }
});

test('aspect changes reset export sizing, JPEG is independently encoded, and minimum controls and invalid inputs remain explicit', async ({}, info) => {
  // The right/bottom anchor is seeded through the project file because the panel no longer offers the
  // pickers; the aspect the test changes is still chosen in the UI.
  const { app, page, root, document, path } = await scene({ ...centered, aspect: 'native', horizontal: 'right', vertical: 'bottom' });
  try {
    await closeBackgroundPanel(page);
    await page.getByLabel('导出宽度', { exact: true }).fill('100');
    await openBackgroundPanel(page);
    await setAspect(page, '16:9');
    await closeBackgroundPanel(page);
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('224');
    await expect(page.getByLabel('导出高度', { exact: true })).toHaveValue('126');
    await page.getByLabel('导出格式', { exact: true }).selectOption('jpeg');
    await page.getByLabel('JPEG 透明底色', { exact: true }).fill('#2060a0');
    await page.getByLabel('JPEG 质量', { exact: true }).fill('87');
    await page.getByLabel('导出宽度', { exact: true }).fill('112');
    await expect(page.getByLabel('导出高度', { exact: true })).toHaveValue('63');
    const expectedDoc = { ...document, frame: { ...baseFrame, layout: { ...centered, horizontal: 'right', vertical: 'bottom' } } };
    const expectedPng = await reference(page, expectedDoc);
    const expectedJpeg = await reference(page, expectedDoc, { width: 112, height: 63, matte: '#2060a0', quality: 87 });
    const output = join(root, 'composition.jpg');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(output);
    expect((await readFile(output)).equals(Buffer.from(expectedJpeg.split(',')[1], 'base64'))).toBe(true);
    await matches(app, page, expectedPng);
    // One commit per layout control, and the aspect select is the only one the panel still has.
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('215');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(page.getByLabel('导出宽度', { exact: true })).toHaveValue('224');
    const saved = await save(app, page, root, 'valid');
    // The slider stops at 200 px, so an over-limit padding now reaches the editor from a project file.
    // Open project lives in the sidebar the editor hides, so a rejected file is read from the library: the bad
    // project is refused with an actionable alert, and the same file still loads once it is valid.
    const attempt = async (project: unknown) => {
      await writeFile(path, JSON.stringify(project));
      await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, path);
      await backToLibrary(page);
      // A rejected file leaves the drawer open and a picked one closes it, so each attempt opens it by state.
      await openHomeDrawer(page);
      await page.getByRole('button', { name: '打开项目', exact: true }).click();
    };
    await attempt({ ...saved, document: { ...saved.document, frame: { ...saved.document.frame, padding: 513 } } });
    await expect(page.getByRole('alert')).toContainText('留白');
    for (const invalid of [{ ...saved, version: 14 },
      { ...saved, document: { ...saved.document, frame: { ...saved.document.frame, layout: { ...centered, horizontal: 'invalid' } } } }]) {
      await attempt(invalid);
      await expect(page.getByRole('alert')).toContainText(invalid.version === 14 ? '版本 15' : '对齐');
    }
    await attempt(saved);
    await expect(page.getByRole('button', { name: '矩形', exact: true })).toBeEnabled();
    await matches(app, page, expectedPng);
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1000, 700); });
    await openBackgroundPanel(page);
    await page.getByLabel('图片输出比例', { exact: true }).evaluate(element => element.closest('label')!.scrollIntoView({ block: 'start' }));
    await expect(page.getByLabel('图片输出比例', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('image-composition-minimum.png') });
    // The redesign removed the Preset name field and its Save button, so the panel's foot is now the stored-preset
    // row that sits under the aspect select. The reachability claim moves to that row: a preset saved
    // through the same store the panel reads, then picked up by a fresh panel mount.
    const storedPreset = await page.evaluate(frame => window.easyshot.saveFramePreset('Panel foot preset', frame), saved.document.frame);
    if (!storedPreset.ok) throw new Error(storedPreset.error);
    await closeBackgroundPanel(page);
    await openBackgroundPanel(page);
    const presetRow = page.getByRole('button', { name: '使用预设 Panel foot preset', exact: true });
    await presetRow.scrollIntoViewIfNeeded();
    await expect(presetRow).toBeInViewport({ ratio: 1 });
  } finally { await finish(app, root); }
});

test('asymmetric flipped canvas drops and image-layer overlays retain exact original poses and pixels', async () => {
  const { app, page, root, path } = await setup(false, false, []);
  try {
    await openBackgroundPanel(page);
    await page.getByLabel('画面留白', { exact: true }).fill('7');
    await anchorLayout(app, page, root, path, { ...centered, horizontal: 'right', vertical: 'bottom' });
    await closeBackgroundPanel(page);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    const drop = await page.getByLabel('截图编辑画布').evaluate(element => {
      const canvas = element as HTMLCanvasElement, bounds = canvas.getBoundingClientRect();
      const c = document.createElement('canvas'); c.width = 80; c.height = 60;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#087f72'; ctx.fillRect(0, 0, 80, 60);
      const source = c.toDataURL(), bytes = Uint8Array.from(atob(source.split(',')[1]), char => char.charCodeAt(0));
      const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File([bytes], 'aligned.png', { type: 'image/png' }));
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer,
        clientX: bounds.left + 157 * bounds.width / 560, clientY: bounds.top + 157 * bounds.height / 315 });
      element.dispatchEvent(event);
      // DragEvent converts client coordinates to integers before the editor receives them.
      return { source, x: 560 - (event.clientX - bounds.left) * 560 / bounds.width - 153,
        y: 315 - (event.clientY - bounds.top) * 315 / bounds.height - 8 };
    });
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const first = await save(app, page, root, 'layer');
    const layer = first.document.imageLayers![1];
    expect(layer.x).toBeCloseTo(drop.x, 8); expect(layer.y).toBeCloseTo(drop.y, 8);
    expect(layer.source).toBe(drop.source); expect(layer.scale).toBe(1);
    await matches(app, page, await reference(page, first.document));
    const canvas = await page.getByLabel('截图编辑画布').boundingBox(), overlay = await page.getByTestId('image-layer-selection').boundingBox();
    if (!canvas || !overlay) throw new Error('Missing asymmetrically aligned image overlay');
    expect(overlay.x).toBeCloseTo(canvas.x + (560 - 153 - drop.x - 80) * canvas.width / 560, 1);
    expect(overlay.y).toBeCloseTo(canvas.y + (315 - 8 - drop.y - 60) * canvas.height / 315, 1);
    expect(overlay.width).toBeCloseTo(80 * canvas.width / 560, 1);
    await page.getByRole('button', { name: '图片右移', exact: true }).click();
    await page.getByLabel('截图编辑画布').press('ArrowDown');
    const changed = await save(app, page, root, 'moved-layer');
    expect(changed.document.imageLayers![1].x).toBeCloseTo(drop.x - 1, 8);
    expect(changed.document.imageLayers![1].y).toBeCloseTo(drop.y - 1, 8);
    await matches(app, page, await reference(page, changed.document));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await matches(app, page, await reference(page, first.document));
  } finally { await finish(app, root); }
});

test('shared image-layout presets apply only their appearance in video without exposing or persisting image geometry', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const frame = { ...baseFrame, background: 'solid' as const, layout: { ...centered, horizontal: 'right' as const, vertical: 'bottom' as const } };
    const result = await page.evaluate(frame => window.easyshot.saveFramePreset('Image composition only', frame), frame);
    expect(result.ok).toBe(true);
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    // The Screen recording rail lives in the sidebar the editor hides, so the recorder is reached from the library.
    await backToLibrary(page);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('启用视频背景与构图', { exact: true }).check();
    await page.getByLabel('视频输出画幅', { exact: true }).selectOption('1:1');
    const background = page.getByLabel('录屏背景设置', { exact: true });
    await expect(background.getByLabel('图片输出比例', { exact: true })).toHaveCount(0);
    await background.getByRole('button', { name: '使用预设 Image composition only', exact: true }).click();
    // The redesign removed the panel's ⓘ fine print along with the alignment pickers, and a control that no
    // longer exists anywhere cannot prove the video panel hides it. The claim it carried is still read
    // where it matters: the applied appearance, the untouched video framing, and the saved composition.
    await expect(background.getByLabel('背景颜色', { exact: true })).toHaveValue('#123456');
    await expect(page.getByLabel('视频输出画幅', { exact: true })).toHaveValue('1:1');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error(saved.error);
    const { layout: _layout, ...appearance } = frame;
    expect(saved.value!.edit.timeline!.composition!.frame).toEqual(appearance);
    expect(saved.value!.edit.timeline!.composition!.aspect).toBe('1:1');
    expect(JSON.parse(await readFile(join(root, 'frame-presets.json'), 'utf8')).presets[0].frame).toEqual(frame);
  } finally { await finish(app, root); }
});
