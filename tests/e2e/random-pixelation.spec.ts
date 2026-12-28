import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation, EditorDocument, ProjectFile } from '../../src/shared/model';
import { backToLibrary, openProject, setup, finish, drag, pixel, commitField, saveImageFile, openHomeDrawer } from './annotation-fixture';

const randomMask: Annotation = { id: 'random', type: 'redact', x: 40, y: 30, width: 180, height: 140,
  stroke: 4, color: '#171717', redaction: 'random-pixelate', strength: 12, pixelSeed: 0 };
const png = (page: Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());

async function scene(annotations: Annotation[] = [], alpha = false, composed = false) {
  const fixture = await setup(false, false, []);
  const { app, page, path } = fixture, before = await png(page);
  const source = await page.evaluate(alpha => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const ctx = c.getContext('2d', { willReadFrequently: true })!, image = ctx.createImageData(400, 300);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      image.data.set([(x * 37 + y * 17) % 256, (x * 13 + y * 53) % 256, (x * 73 + y * 11) % 256,
        alpha ? x < 60 ? 0 : y % 3 ? 128 : 255 : 255], (y * 400 + x) * 4);
    }
    ctx.putImageData(image, 0, 0); return c.toDataURL();
  }, alpha);
  const document: EditorDocument = { source, width: 400, height: 300, annotations,
    crop: composed ? { x: 30, y: 20, width: 320, height: 240 } : { x: 0, y: 0, width: 400, height: 300 },
    ...(composed ? { frame: { background: 'transparent', color: '#334455', colorEnd: '#334455', padding: 20, radius: 0, shadow: 'none' },
      flip: { horizontal: true, vertical: true } } : {}) };
  const project = { format: 'easyshot', version: annotations.length ? 13 : 4, name: 'Random pixelation', document };
  await writeFile(path, JSON.stringify(project));
  await openProject(page);
  await expect.poll(() => png(page)).not.toBe(before);
  return { ...fixture, document };
}

async function save(app: ElectronApplication, page: Page, root: string, name: string): Promise<ProjectFile> {
  const path = join(root, `${name}.easyshot`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存项目');
  return JSON.parse(await readFile(path, 'utf8'));
}

async function samePixels(app: ElectronApplication, actual: string, expected: string) {
  return app.evaluate(({ nativeImage }, { actual, expected }) => {
    const a = nativeImage.createFromDataURL(actual), b = nativeImage.createFromDataURL(expected);
    return a.getSize().width === b.getSize().width && a.getSize().height === b.getSize().height && a.toBitmap().equals(b.toBitmap());
  }, { actual, expected });
}

async function reference(page: Page, document: EditorDocument) {
  return page.evaluate(async doc => {
    const image = new Image(); image.src = doc.source; await image.decode();
    const content = document.createElement('canvas'); content.width = doc.crop.width; content.height = doc.crop.height;
    const c = content.getContext('2d', { willReadFrequently: true })!;
    c.drawImage(image, doc.crop.x, doc.crop.y, doc.crop.width, doc.crop.height, 0, 0, content.width, content.height);
    c.translate(-doc.crop.x, -doc.crop.y);
    const ordered = [...doc.annotations.filter(a => a.redaction === 'random-pixelate'), ...doc.annotations.filter(a => !a.redaction || a.redaction === 'opaque')];
    for (const a of ordered) {
      c.save();
      if (a.rotation) {
        const cx = a.x + a.width / 2, cy = a.y + a.height / 2;
        c.translate(cx, cy); c.rotate(a.rotation * Math.PI / 180); c.translate(-cx, -cy);
      }
      const x = Math.floor(a.x), y = Math.floor(a.y), w = Math.ceil(a.width + 1), h = Math.ceil(a.height + 1);
      if (!a.redaction || a.redaction === 'opaque') {
        c.fillStyle = '#171717'; c.fillRect(x, y, w, h); c.restore(); continue;
      }
      if (a.strength === 1) { c.restore(); continue; }
      const matrix = c.getTransform();
      const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([x, y]) => matrix.transformPoint({ x, y }));
      const left = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))));
      const top = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))));
      const right = Math.min(content.width, Math.ceil(Math.max(...corners.map(p => p.x))));
      const bottom = Math.min(content.height, Math.ceil(Math.max(...corners.map(p => p.y))));
      if (right <= left || bottom <= top) { c.restore(); continue; }
      const width = right - left, height = bottom - top, strength = a.strength ?? 12;
      const old = c.getImageData(left, top, width, height);
      const sample = document.createElement('canvas'); sample.width = Math.ceil(width / strength); sample.height = Math.ceil(height / strength);
      const sc = sample.getContext('2d', { willReadFrequently: true })!, cells = sc.createImageData(sample.width, sample.height);
      let state = a.pixelSeed!;
      function next() {
        state = (state + 1831565813) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      }
      for (let row = 0; row < sample.height; row++) for (let col = 0; col < sample.width; col++) {
        const x0 = Math.ceil(col * width / sample.width - 0.5), x1 = Math.ceil((col + 1) * width / sample.width - 0.5);
        const y0 = Math.ceil(row * height / sample.height - 0.5), y1 = Math.ceil((row + 1) * height / sample.height - 0.5);
        const sx = x0 + Math.floor(next() * (x1 - x0)), sy = y0 + Math.floor(next() * (y1 - y0));
        for (let channel = 0; channel < 4; channel++) cells.data[(row * sample.width + col) * 4 + channel] = old.data[(sy * width + sx) * 4 + channel];
      }
      sc.putImageData(cells, 0, 0);
      c.beginPath(); c.rect(x, y, w, h); c.clip(); c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, content.width, content.height); c.imageSmoothingEnabled = false;
      c.drawImage(sample, left, top, width, height); c.restore();
    }
    const inset = doc.frame?.padding ?? 0, result = document.createElement('canvas');
    result.width = content.width + inset * 2; result.height = content.height + inset * 2;
    const out = result.getContext('2d', { willReadFrequently: true })!;
    out.drawImage(content, inset, inset);
    if (doc.flip?.horizontal || doc.flip?.vertical) {
      const old = out.getImageData(0, 0, result.width, result.height), flipped = out.createImageData(result.width, result.height);
      for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
        const dx = doc.flip.horizontal ? result.width - 1 - x : x, dy = doc.flip.vertical ? result.height - 1 - y : y;
        flipped.data.set(old.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4), (dy * result.width + dx) * 4);
      }
      out.putImageData(flipped, 0, 0);
    }
    return result.toDataURL();
  }, document);
}

test('new random masks retain one seed throughout a real pointer gesture, cancel cleanly and match independent pixels', async () => {
  const { app, page, root, document } = await scene();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 1100));
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await expect(page.getByLabel('打码类型', { exact: true })).toHaveValue('opaque');
    await page.getByLabel('打码类型', { exact: true }).selectOption('random-pixelate');
    await expect(page.getByRole('button', { name: '实心遮盖', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByLabel('模糊大小滑块')).toBeVisible();
    await page.getByLabel('打码强度', { exact: true }).fill('16');
    const original = await png(page);
    for (const cancel of [true, 'pointer'] as const) {
      await drag(page, [20, 30], [180, 140], cancel);
      await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
      await expect.poll(() => png(page)).toBe(original);
    }
    const canvas = page.getByLabel('截图编辑画布');
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(400);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 30); await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 140);
    await expect.poll(() => png(page)).not.toBe(original);
    const live = await png(page);
    await page.mouse.move(box.x + 150, box.y + 120);
    await page.mouse.move(box.x + 180, box.y + 140);
    await expect.poll(() => png(page)).toBe(live);
    await page.mouse.up();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await expect.poll(() => png(page)).toBe(live);
    const stored = await save(app, page, root, 'new-random');
    expect(stored.version).toBe(13); expect(stored.document.source).toBe(document.source);
    const mark = stored.document.annotations[0];
    expect(mark).toMatchObject({ redaction: 'random-pixelate', strength: 16, x: 20, y: 30, width: 160, height: 110 });
    expect(Number.isInteger(mark.pixelSeed) && mark.pixelSeed! >= 0 && mark.pixelSeed! <= 4294967295).toBe(true);
    const expected = await reference(page, { ...document, annotations: [{ ...randomMask, x: 20, y: 30, width: 160, height: 110, strength: 16, pixelSeed: mark.pixelSeed }] });
    expect(await samePixels(app, live, expected)).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => png(page)).toBe(live);
  } finally { await finish(app, root); }
});

test('zero-seed rotated cropped alpha masks and opaque ordering retain exact padded flipped PNG, clipboard and v13 reopen', async () => {
  const opaque: Annotation = { id: 'opaque', type: 'redact', x: 100, y: 100, width: 50, height: 50, color: '#171717', stroke: 4 };
  const { app, page, root, document } = await scene([opaque, { ...randomMask, x: 20, y: 10, rotation: 17, strength: 13 }], true, true);
  try {
    const expected = await reference(page, document);
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
    await expect.poll(() => pixel(page, 260, 170)).toEqual([23, 23, 23, 255]);
    const output = join(root, 'random-alpha.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(output);
    expect(await app.evaluate(({ nativeImage }, { output, expected }) =>
      nativeImage.createFromPath(output).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { output, expected })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const item = (await clipboard.read())[0], blob = await item.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    const stored = await save(app, page, root, 'composed-random');
    expect(stored.document).toEqual(document);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'composed-random.easyshot'));
    await openProject(page);
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
  } finally { await finish(app, root); }
});

test('strength and reshuffle each commit as their own undo step, mode changes remove metadata and minimum controls remain usable', async ({}, info) => {
  const { app, page, root, document } = await scene([randomMask]);
  try {
    const original = await png(page);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByLabel('对象打码类型', { exact: true })).toHaveValue('random-pixelate');
    await page.getByLabel('对象打码强度', { exact: true }).fill('8');
    // Strength commits on a 300 ms timer while reshuffle is immediate, so let the timer land first.
    await page.waitForTimeout(350);
    const softened = await png(page); expect(softened).not.toBe(original);
    await page.getByRole('button', { name: '重新随机', exact: true }).click();
    await expect.poll(() => png(page)).not.toBe(softened);
    const changed = await png(page);
    const stored = await save(app, page, root, 'reshuffled');
    expect(stored.document.annotations[0].pixelSeed).not.toBe(0);
    expect(stored.document.annotations[0].strength).toBe(8);
    expect(await samePixels(app, changed, await reference(page, { ...document, annotations: [{ ...randomMask, strength: 8, pixelSeed: stored.document.annotations[0].pixelSeed }] }))).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(softened);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => png(page)).toBe(changed);
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('pixelate');
    const regular = await save(app, page, root, 'regular');
    expect(regular.version).toBe(4); expect(regular.document.annotations[0]).not.toHaveProperty('pixelSeed');
    const regularPixels = await png(page);
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('random-pixelate');
    const converted = await save(app, page, root, 'converted');
    expect(converted.version).toBe(13);
    expect(Number.isInteger(converted.document.annotations[0].pixelSeed)).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(regularPixels);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(changed);
    await page.getByLabel('对象打码强度', { exact: true }).fill('0');
    await expect(page.getByRole('alert')).toContainText('强度');
    expect(await png(page)).toBe(changed);
    await page.getByLabel('对象打码强度', { exact: true }).fill('8');
    await page.getByLabel('对象宽度', { exact: true }).fill('220');
    await commitField(page, '对象高度', '170');
    await page.getByLabel('截图编辑画布').press('ArrowRight');
    await commitField(page, '对象旋转角度', '17');
    const transformed = await save(app, page, root, 'transformed');
    const mark = { ...randomMask, x: 41, width: 220, height: 170, rotation: 17, strength: 8, pixelSeed: stored.document.annotations[0].pixelSeed };
    expect(transformed.document.annotations[0]).toEqual(mark);
    expect(await samePixels(app, await png(page), await reference(page, { ...document, annotations: [mark] }))).toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    const strength = page.getByLabel('对象打码强度', { exact: true });
    await strength.evaluate(field => field.scrollIntoView({ block: 'start' }));
    await expect(strength).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '重新随机', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('random-pixelation-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('strength endpoints preserve transparent RGBA and invalid project seeds fail without changing the current document', async () => {
  const { app, page, root, path, document } = await scene([{ ...randomMask, strength: 1 }], true);
  try {
    expect(await samePixels(app, await png(page), document.source)).toBe(true);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('对象打码强度', { exact: true }).fill('64');
    const expected = await reference(page, { ...document, annotations: [{ ...randomMask, strength: 64 }] });
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
    const before = await png(page);
    const saved = await save(app, page, root, 'valid-endpoint');
    await writeFile(path, JSON.stringify({ format: 'easyshot', version: 13, name: 'Bad seed',
      document: { ...document, annotations: [{ ...randomMask, pixelSeed: -1 }] } }));
    // Open project lives in the sidebar the editor hides, so a rejected file is attempted from the library;
    // the very same project must still open afterwards with the pixels the editor was showing.
    await backToLibrary(page);
    // The drawer keeps whatever state the last attempt left, so each attempt opens it by its own attribute.
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('种子');
    await writeFile(path, JSON.stringify(saved));
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect.poll(() => png(page)).toBe(before);
  } finally { await finish(app, root); }
});
