import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation, EditorDocument, ProjectFile } from '../../src/shared/model';
import { openProject, backToLibrary, setup, finish, drag, pixel, commitField, saveImageFile, openHomeDrawer } from './annotation-fixture';

const mask: Annotation = { id: 'mean', type: 'redact', x: 40, y: 30, width: 180, height: 140,
  color: '#171717', stroke: 4, redaction: 'box-blur', strength: 2 };
const png = (page: Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());

async function scene(annotations: Annotation[] = [], alpha = false, composed = false, tiny = false) {
  const fixture = await setup(false, false, []), { page, path } = fixture, before = await png(page);
  const source = await page.evaluate(alpha => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const ctx = c.getContext('2d', { willReadFrequently: true })!, image = ctx.createImageData(400, 300);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) image.data.set([
      (x * 37 + y * 17) % 256, (x * 13 + y * 53) % 256, (x * 73 + y * 11) % 256,
      alpha ? [0, 127, 255][(x + y) % 3] : 255,
    ], (y * 400 + x) * 4);
    ctx.putImageData(image, 0, 0); return c.toDataURL();
  }, alpha);
  const document: EditorDocument = { source, width: 400, height: 300, annotations,
    crop: tiny ? { x: 0, y: 0, width: 3, height: 2 } : composed ? { x: 30, y: 20, width: 320, height: 240 } : { x: 0, y: 0, width: 400, height: 300 },
    ...(composed ? { frame: { background: 'transparent', color: '#334455', colorEnd: '#334455', padding: 20, radius: 0, shadow: 'none' },
      flip: { horizontal: true, vertical: true } } : {}) };
  await writeFile(path, JSON.stringify({ format: 'easyshot', version: annotations.some(a => a.redaction === 'box-blur') ? 14 : 4, name: 'Mean blur', document }));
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

async function reference(page: Page, doc: EditorDocument) {
  return page.evaluate(async doc => {
    const image = new Image(); image.src = doc.source; await image.decode();
    const content = document.createElement('canvas'); content.width = doc.crop.width; content.height = doc.crop.height;
    const c = content.getContext('2d', { willReadFrequently: true })!;
    c.drawImage(image, doc.crop.x, doc.crop.y, doc.crop.width, doc.crop.height, 0, 0, content.width, content.height);
    c.translate(-doc.crop.x, -doc.crop.y);
    const ordered = [...doc.annotations.filter(a => a.redaction === 'box-blur' || a.redaction === 'blur'),
      ...doc.annotations.filter(a => !a.redaction || a.redaction === 'opaque')];
    for (const a of ordered) {
      c.save();
      if (a.rotation) {
        const cx = a.x + a.width / 2, cy = a.y + a.height / 2;
        c.translate(cx, cy); c.rotate(a.rotation * Math.PI / 180); c.translate(-cx, -cy);
      }
      const x = Math.floor(a.x), y = Math.floor(a.y), w = Math.ceil(a.width + 1), h = Math.ceil(a.height + 1);
      if (!a.redaction || a.redaction === 'opaque') { c.fillStyle = '#171717'; c.fillRect(x, y, w, h); c.restore(); continue; }
      const radius = a.strength ?? 12, padding = a.redaction === 'blur' ? radius * 3 : radius, matrix = c.getTransform();
      const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([x, y]) => matrix.transformPoint({ x, y }));
      const left = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))) - padding);
      const top = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))) - padding);
      const right = Math.min(content.width, Math.ceil(Math.max(...corners.map(p => p.x))) + padding);
      const bottom = Math.min(content.height, Math.ceil(Math.max(...corners.map(p => p.y))) + padding);
      if (right <= left || bottom <= top) { c.restore(); continue; }
      const sample = document.createElement('canvas'); sample.width = right - left; sample.height = bottom - top;
      const sc = sample.getContext('2d', { willReadFrequently: true })!;
      if (a.redaction === 'blur') sc.drawImage(content, left, top, sample.width, sample.height, 0, 0, sample.width, sample.height);
      else {
        const old = c.getImageData(left, top, sample.width, sample.height), next = sc.createImageData(sample.width, sample.height);
        const count = (2 * radius + 1) ** 2;
        for (let y = 0; y < sample.height; y++) for (let x = 0; x < sample.width; x++) {
          const sum = [0, 0, 0, 0];
          for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
            const sx = Math.max(0, Math.min(sample.width - 1, x + dx)), sy = Math.max(0, Math.min(sample.height - 1, y + dy));
            const offset = (sy * sample.width + sx) * 4, alpha = old.data[offset + 3];
            for (let channel = 0; channel < 3; channel++) sum[channel] += old.data[offset + channel] * alpha;
            sum[3] += alpha;
          }
          const offset = (y * sample.width + x) * 4;
          next.data[offset + 3] = Math.round(sum[3] / count);
          if (next.data[offset + 3]) for (let channel = 0; channel < 3; channel++) next.data[offset + channel] = Math.round(sum[channel] / sum[3]);
        }
        sc.putImageData(next, 0, 0);
      }
      c.beginPath(); c.rect(x, y, w, h); c.clip(); c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, content.width, content.height);
      if (a.redaction === 'blur') c.filter = `blur(${radius}px)`;
      c.drawImage(sample, left, top); c.restore();
    }
    const inset = doc.frame?.padding ?? 0, result = document.createElement('canvas');
    result.width = content.width + inset * 2; result.height = content.height + inset * 2;
    const out = result.getContext('2d', { willReadFrequently: true })!; out.drawImage(content, inset, inset);
    if (doc.flip?.horizontal || doc.flip?.vertical) {
      const old = out.getImageData(0, 0, result.width, result.height), next = out.createImageData(result.width, result.height);
      for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
        const dx = doc.flip.horizontal ? result.width - 1 - x : x, dy = doc.flip.vertical ? result.height - 1 - y : y;
        next.data.set(old.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4), (dy * result.width + dx) * 4);
      }
      out.putImageData(next, 0, 0);
    }
    return result.toDataURL();
  }, doc);
}

test('new mean blur has stable exact live pixels, cancellation, immutable source and undoable v14 creation', async () => {
  const { app, page, root, document } = await scene();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 1100));
    await page.getByRole('button', { name: '打码', exact: true }).click();
    const solid = page.getByRole('button', { name: '实心遮盖', exact: true });
    await expect(page.getByLabel('打码类型', { exact: true })).toHaveValue('opaque');
    // Solid cover sits outside the blur group, so it reports no settings instead of a size slider.
    await expect(solid).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('实心 · 无参数')).toBeVisible();
    await page.getByLabel('打码类型', { exact: true }).selectOption('box-blur');
    await expect(solid).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByLabel('模糊大小滑块')).toBeVisible();
    await page.getByLabel('打码强度', { exact: true }).fill('2');
    const original = await png(page);
    const created = { ...mask, width: 160 };
    // Exact endpoints avoid legacy floating-point ceil expansion of inclusive mask bounds.
    for (const cancel of [true, 'pointer'] as const) {
      await drag(page, [40, 30], [200, 170], cancel);
      await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
      await expect.poll(() => png(page)).toBe(original);
    }
    const canvas = page.getByLabel('截图编辑画布');
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(400);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 30); await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 170);
    const expected = await reference(page, { ...document, annotations: [created] });
    await expect.poll(async () => app.evaluate(({ nativeImage }, { actual, expected }) => {
      const image = nativeImage.createFromDataURL(actual), left = image.toBitmap(), right = nativeImage.createFromDataURL(expected).toBitmap();
      let differences = 0; const first: { x: number; y: number; actual: number[]; expected: number[] }[] = [];
      for (let offset = 0; offset < left.length; offset += 4) if (!left.subarray(offset, offset + 4).equals(right.subarray(offset, offset + 4))) {
        differences++;
        if (first.length < 3) first.push({ x: offset / 4 % 400, y: Math.floor(offset / 4 / 400),
          actual: [...left.subarray(offset, offset + 4)], expected: [...right.subarray(offset, offset + 4)] });
      }
      return { size: image.getSize(), differences, first };
    }, { actual: await png(page), expected })).toEqual({ size: { width: 400, height: 300 }, differences: 0, first: [] });
    await page.mouse.up();
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
    const stored = await save(app, page, root, 'new-mean');
    expect(stored.version).toBe(14); expect(stored.document.source).toBe(document.source);
    expect(stored.document.annotations[0]).toMatchObject({ x: 40, y: 30, width: 160, height: 140, redaction: 'box-blur', strength: 2 });
    expect(stored.document.annotations[0]).not.toHaveProperty('pixelSeed');
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => png(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
  } finally { await finish(app, root); }
});

test('independent direct convolution verifies rotated cropped alpha, topmost opaque, padded flips, PNG, clipboard and v14 reopen', async () => {
  const opaque: Annotation = { id: 'opaque', type: 'redact', x: 100, y: 100, width: 50, height: 50, color: '#171717', stroke: 4 };
  const { app, page, root, document } = await scene([opaque, { ...mask, x: 20, y: 10, rotation: 17, strength: 3 }], true, true);
  try {
    const expected = await reference(page, document);
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
    await expect.poll(() => pixel(page, 260, 170)).toEqual([23, 23, 23, 255]);
    const output = join(root, 'mean-alpha.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText(output);
    expect(await app.evaluate(({ nativeImage }, { output, expected }) =>
      nativeImage.createFromPath(output).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { output, expected })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click(); await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const item = (await clipboard.read())[0], blob = await item.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    expect((await save(app, page, root, 'composed-mean')).document).toEqual(document);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'composed-mean.easyshot'));
    await openProject(page);
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
  } finally { await finish(app, root); }
});

test('legacy Gaussian pixels remain exact while variant commits, random seed cleanup, transforms and minimum controls work', async ({}, info) => {
  const gaussian: Annotation = { ...mask, redaction: 'blur' };
  const { app, page, root, document } = await scene([gaussian]);
  try {
    const original = await png(page);
    expect(await samePixels(app, original, await reference(page, document))).toBe(true);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('box-blur');
    const changed = await png(page); expect(changed).not.toBe(original);
    expect(await samePixels(app, changed, await reference(page, { ...document, annotations: [mask] }))).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => png(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click(); await expect.poll(() => png(page)).toBe(changed);
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('random-pixelate');
    const randomized = await save(app, page, root, 'random');
    expect(randomized.version).toBe(13); expect(Number.isInteger(randomized.document.annotations[0].pixelSeed)).toBe(true);
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('box-blur');
    const restored = await save(app, page, root, 'restored');
    expect(restored.version).toBe(14); expect(restored.document.annotations[0]).toEqual(mask);
    await page.getByLabel('对象打码强度', { exact: true }).fill('0');
    await expect(page.getByRole('alert')).toContainText('强度'); expect(await png(page)).toBe(changed);
    await page.getByLabel('对象打码强度', { exact: true }).fill('3');
    await page.getByLabel('对象宽度', { exact: true }).fill('220');
    await commitField(page, '对象高度', '170');
    await page.getByLabel('截图编辑画布').press('ArrowRight');
    await commitField(page, '对象旋转角度', '17');
    // The strength field commits on a 300 ms timer, so let it land before the save reads it;
    // it patches the live geometry, so the resize and rotation above survive it.
    await page.waitForTimeout(350);
    const transformed = { ...mask, x: 41, width: 220, height: 170, rotation: 17, strength: 3 };
    expect((await save(app, page, root, 'transformed')).document.annotations[0]).toEqual(transformed);
    expect(await samePixels(app, await png(page), await reference(page, { ...document, annotations: [transformed] }))).toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    const modes = page.getByRole('group', { name: '模糊类型', exact: true });
    await modes.evaluate(group => group.scrollIntoView({ block: 'start' }));
    await expect(modes).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('对象打码强度', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('mean-blur-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('strengths 1 and 64 handle image-edge clamping on tiny transparent crops; old-version and invalid-strength files are refused without damaging the project', async () => {
  const tiny = { ...mask, x: 0, y: 0, width: 3, height: 2, strength: 1 };
  const { app, page, root, path, document } = await scene([tiny], true, false, true);
  try {
    expect(await samePixels(app, await png(page), await reference(page, document))).toBe(true);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByLabel('对象打码强度', { exact: true }).fill('64');
    const expected = await reference(page, { ...document, annotations: [{ ...tiny, strength: 64 }] });
    await expect.poll(async () => samePixels(app, await png(page), expected)).toBe(true);
    const saved = await save(app, page, root, 'valid-endpoint');
    const before = await png(page);
    // Open project lives in the sidebar the editor hides, so an invalid project is attempted from the library;
    // it must be refused with an alert and the very same file must still open with its exact pixels.
    for (const [version, strength, error] of [[13, 1, '14'], [14, 65, '范围']] as const) {
      await writeFile(path, JSON.stringify({ format: 'easyshot', version, name: 'Invalid mean', document: { ...document, annotations: [{ ...tiny, strength }] } }));
      await backToLibrary(page);
      // The drawer keeps whatever state the last attempt left, so each attempt opens it by its own attribute.
      await openHomeDrawer(page);
      await page.getByRole('button', { name: '打开项目', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText(error);
    }
    await writeFile(path, JSON.stringify(saved));
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect.poll(() => png(page)).toBe(before);
  } finally { await finish(app, root); }
});
