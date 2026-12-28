import { test, expect, _electron as electron } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation } from '../../src/shared/model';
import { openProject, setup, finish, drag, pixel, commitField, saveImageFile } from './annotation-fixture';

async function scene(layers: Annotation[] = [], framed = false) {
  const fixture = await setup(framed, false, []);
  const { app, page, path, project } = fixture;
  const source = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const ctx = c.getContext('2d')!;
    for (let y = 0; y < 300; y += 4) for (let x = 0; x < 400; x += 4) {
      ctx.fillStyle = (x / 4 + y / 4) % 2 ? '#fff' : '#000'; ctx.fillRect(x, y, 4, 4);
    }
    return c.toDataURL();
  });
  const loaded = { ...project, version: 4, document: { ...project.document, source, annotations: layers } };
  await writeFile(path, JSON.stringify(loaded));
  await openProject(page);
  await expect.poll(() => pixel(page, framed ? 104 : 100, framed ? 104 : 100)).not.toEqual([255, 255, 255, 255]);
  return { ...fixture, loaded };
}

test('counter clicks create successive editable circles, validate numbers and keep undo and minimum-window keyboard access', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '计数', exact: true }).click();
    const canvas = page.getByLabel('截图编辑画布');
    await drag(page, [100, 100], [100, 100]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(1);
    await drag(page, [200, 100], [200, 100]);
    await expect(page.getByRole('button', { name: '选择标注 2', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByLabel('对象计数编号', { exact: true })).toHaveValue('1');
    await page.getByLabel('对象计数编号', { exact: true }).fill('0');
    await page.getByLabel('对象计数编号', { exact: true }).press('Enter');
    await expect(page.getByRole('alert')).toContainText('计数');
    await commitField(page, '对象计数编号', '9');
    await canvas.press('n');
    await expect(page.getByRole('button', { name: '计数', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await drag(page, [200, 180], [200, 180]);
    await expect(page.getByRole('button', { name: '选择标注 3', exact: true })).toHaveCount(1);
    const path = join(root, 'counters.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.version).toBe(4);
    expect(saved.document.annotations.map((a: Annotation) => a.counter)).toEqual([9, 2, 10]);
    // Counter circles are born square at the creation panel's default Counter diameter (40 px).
    expect(saved.document.annotations.every((a: Annotation) => a.type === 'counter' && a.width === 40 && a.height === 40)).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择标注 3', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '计数', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: '荧光笔', exact: true })).toBeInViewport();
  } finally { await finish(app, root); }
});

test('highlighter uses actual translucent compositing, filled hit selection and property edits without obscuring opaque masks', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByLabel('截图编辑画布').press('h');
    await expect(page.getByRole('button', { name: '荧光笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    await drag(page, [40, 40], [140, 100]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(1);
    // Start outside existing marks, which intentionally remain draggable in drawing tools.
    await drag(page, [180, 100], [80, 40]);
    await expect(page.getByRole('button', { name: '选择标注 2', exact: true })).toHaveCount(1);
    const expected = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 200; c.height = 120;
      const ctx = c.getContext('2d', { willReadFrequently: true })!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 200, 120);
      ctx.fillStyle = '#ffe066'; ctx.globalAlpha = 0.35; ctx.fillRect(40, 40, 100, 60); ctx.fillRect(80, 40, 100, 60);
      return { one: [...ctx.getImageData(60, 60, 1, 1).data], two: [...ctx.getImageData(100, 60, 1, 1).data] };
    });
    await expect.poll(() => pixel(page, 60, 60)).toEqual(expected.one);
    expect(await pixel(page, 100, 60)).toEqual(expected.two);
    await page.getByLabel('截图编辑画布').press('v'); await drag(page, [100, 60], [100, 60]);
    await expect(page.getByLabel('对象不透明度', { exact: true })).toHaveValue('35');
    // The opacity slider applies on a short timer, so the pixel check is the gate that it landed.
    await page.getByLabel('对象不透明度', { exact: true }).fill('50');
    await expect.poll(() => pixel(page, 100, 60)).not.toEqual(expected.two);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 100, 60)).toEqual(expected.two);
    await page.getByLabel('截图编辑画布').press('b');
    await expect(page.getByLabel('打码类型', { exact: true })).toHaveValue('opaque');
    await drag(page, [90, 140], [120, 50]);
    await expect(page.getByRole('button', { name: '选择标注 3', exact: true })).toHaveCount(1);
    await expect.poll(() => pixel(page, 100, 60)).toEqual([23, 23, 23, 255]);
    await page.getByLabel('截图编辑画布').press('h'); await drag(page, [200, 180], [90, 50]);
    await expect(page.getByRole('button', { name: '选择标注 4', exact: true })).toHaveCount(1);
    await expect.poll(() => pixel(page, 100, 60)).toEqual([23, 23, 23, 255]);
  } finally { await finish(app, root); }
});

test('blur and pixelation alter real captured detail only within their masks and cannot weaken earlier opaque redactions', async () => {
  const { app, page, root } = await scene();
  try {
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await page.getByLabel('打码类型', { exact: true }).selectOption('blur');
    await expect(page.getByLabel('模糊大小滑块')).toBeVisible();
    await page.getByLabel('打码强度', { exact: true }).fill('8');
    await drag(page, [40, 40], [140, 120]);
    const blurred = await pixel(page, 80, 80);
    expect(blurred[0]).toBeGreaterThan(100); expect(blurred[0]).toBeLessThan(155); expect(blurred[3]).toBe(255);
    expect(await pixel(page, 20, 20)).toEqual([0, 0, 0, 255]);
    await page.getByLabel('打码类型', { exact: true }).selectOption('pixelate');
    await page.getByLabel('打码强度', { exact: true }).fill('16');
    await drag(page, [160, 40], [280, 120]);
    const block = await pixel(page, 170, 50);
    expect(block).not.toEqual([0, 0, 0, 255]); expect(block).not.toEqual([255, 255, 255, 255]);
    expect(await pixel(page, 171, 51)).toEqual(block);
    await page.getByLabel('打码类型', { exact: true }).selectOption('opaque');
    await drag(page, [100, 180], [220, 60]);
    await expect(page.getByRole('button', { name: '选择标注 3', exact: true })).toHaveCount(1);
    await page.getByLabel('打码类型', { exact: true }).selectOption('blur');
    await drag(page, [350, 220], [90, 50]);
    await expect(page.getByRole('button', { name: '选择标注 4', exact: true })).toHaveCount(1);
    await expect.poll(() => pixel(page, 160, 80)).toEqual([23, 23, 23, 255]);
    await page.getByLabel('截图编辑画布').press('v'); await drag(page, [160, 80], [160, 80]);
    await expect(page.getByRole('button', { name: '选择标注 3', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '置顶标注', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('all new tools and rotated raster effects preserve exact exported, clipboard and reopened pixels with crop and padding', async ({}, testInfo) => {
  const common = { x: 60, y: 60, width: 100, height: 60, color: '#ed5b45', stroke: 4 };
  const layers: Annotation[] = [
    { ...common, id: 'highlight', type: 'highlight', opacity: 0.4, rotation: 23 },
    { ...common, id: 'counter', type: 'counter', x: 220, width: 40, height: 40, counter: 128, rotation: 37 },
    { ...common, id: 'blur', type: 'redact', y: 140, redaction: 'blur', strength: 10, rotation: 37 },
    { ...common, id: 'pixel', type: 'redact', x: 220, y: 140, redaction: 'pixelate', strength: 16, rotation: 37 },
    { ...common, id: 'opaque', type: 'redact', x: 100, y: 160, width: 30, height: 30 },
  ];
  const fixture = await scene(layers, true), { root, loaded } = fixture;
  let { app, page } = fixture;
  try {
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click();
    await expect(page.getByLabel('对象打码类型', { exact: true })).toHaveValue('blur');
    await page.getByLabel('对象打码类型', { exact: true }).selectOption('pixelate');
    await page.getByLabel('对象打码强度', { exact: true }).fill('12');
    // The mode applies immediately while the strength commits on a 300 ms timer, so two undos restore it.
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByLabel('对象打码类型', { exact: true })).toHaveValue('blur');
    await expect(page.getByLabel('对象打码强度', { exact: true })).toHaveValue('10');
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const path = join(root, 'tools.easyshot'), png = join(root, 'tools.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved).toEqual(loaded);
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { data, expected }) =>
      nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()),
    { data: (await readFile(png)).toString('base64'), expected })).toBe(true);
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const blob = await (await clipboard.read())[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('annotation-tools.png') });
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});

for (const mode of ['blur', 'pixelate'] as const) test(`rotated ${mode} changes detail inside its actual polygon and preserves every outside crop/padding pixel`, async () => {
  const mask: Annotation = { id: 'mask', type: 'redact', x: 80, y: 60, width: 120, height: 80, color: '#171717', stroke: 4, redaction: mode, strength: 12, rotation: 37 };
  const { app, page, root } = await scene([mask], true);
  try {
    const result = await page.getByLabel('截图编辑画布').evaluate(c => {
      const canvas = c as HTMLCanvasElement, data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let outsideErrors = 0, changedInside = 0;
      const cos = Math.cos(-37 * Math.PI / 180), sin = Math.sin(-37 * Math.PI / 180);
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        const sx = x - 4, sy = y - 4, onImage = x >= 24 && x < 344 && y >= 24 && y < 264;
        const expected = onImage && (Math.floor(sx / 4) + Math.floor(sy / 4)) % 2 === 0 ? 0 : 255;
        const lx = 140 + (sx + 0.5 - 140) * cos - (sy + 0.5 - 100) * sin;
        const ly = 100 + (sx + 0.5 - 140) * sin + (sy + 0.5 - 100) * cos;
        const i = (y * canvas.width + x) * 4;
        if (lx < 78 || lx > 203 || ly < 58 || ly > 143) {
          if (data[i] !== expected || data[i + 1] !== expected || data[i + 2] !== expected || data[i + 3] !== 255) outsideErrors++;
        } else if (lx > 82 && lx < 199 && ly > 62 && ly < 139 && data[i] !== expected) changedInside++;
      }
      return { outsideErrors, changedInside };
    });
    expect(result.outsideErrors).toBe(0);
    expect(result.changedInside).toBeGreaterThan(1200);
  } finally { await finish(app, root); }
});

test('invalid creation properties announce errors without adding layers and mask controls fit the minimum window', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await expect.poll(() => pixel(page, 0, 0)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByLabel('文字大小', { exact: true }).fill('0');
    await drag(page, [40, 40], [140, 100]);
    await expect(page.getByRole('alert')).toContainText('字号');
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await page.getByLabel('打码类型', { exact: true }).selectOption('blur');
    await page.getByLabel('打码强度', { exact: true }).fill('65');
    await drag(page, [40, 40], [140, 100]);
    await expect(page.getByRole('alert')).toContainText('强度');
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveCount(0);
    // The mask controls moved out of the right inspector and into the always-visible style strip,
    // so "fits the minimum window" is now a viewport assertion rather than a panel-boundary one.
    await expect(page.getByRole('group', { name: '模糊类型', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('打码强度', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: '计数', exact: true }).click();
    await page.getByLabel('计数直径', { exact: true }).fill('0');
    await drag(page, [100, 100], [100, 100]);
    await expect(page.getByRole('alert')).toContainText('计数');
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('counter glyphs use contrast-aware ink and fit three digits inside the actual filled circle', async () => {
  const layers: Annotation[] = [
    { id: 'white', type: 'counter', counter: 999, x: 40, y: 40, width: 40, height: 40, color: '#ffffff', stroke: 4 },
    { id: 'black', type: 'counter', counter: 1, x: 160, y: 40, width: 40, height: 40, color: '#171717', stroke: 4 },
  ];
  const { app, page, root } = await scene(layers);
  try {
    const expected = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      canvas.hidden = true; document.body.append(canvas);
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        for (let y = 0; y < 300; y += 4) for (let x = 0; x < 400; x += 4) {
          ctx.fillStyle = (x / 4 + y / 4) % 2 ? '#fff' : '#000'; ctx.fillRect(x, y, 4, 4);
        }
        for (const mark of [{ x: 60, color: '#ffffff', ink: '#000000', label: '999' }, { x: 180, color: '#171717', ink: '#ffffff', label: '1' }]) {
          ctx.fillStyle = mark.color; ctx.beginPath(); ctx.arc(mark.x, 60, 20, 0, Math.PI * 2); ctx.fill();
          ctx.font = '600 20px system-ui, sans-serif';
          const size = 20 * Math.min(1, 30 / ctx.measureText(mark.label).width);
          ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.fillStyle = mark.ink;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(mark.label, mark.x, 60);
        }
        return canvas.toDataURL();
      } finally { canvas.remove(); }
    });
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await commitField(page, '对象宽度', '80');
    await expect(page.getByRole('alert')).toContainText('计数');
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await commitField(page, '对象高度', '80');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
  } finally { await finish(app, root); }
});
