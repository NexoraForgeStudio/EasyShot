import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish, drag, pixel, commitField, saveImageFile } from './annotation-fixture';

const visuals = ['plain', 'bold', 'italic', 'underline', 'outline', 'shadow', 'label'];
const positions = [[20, 20], [210, 20], [20, 90], [210, 90], [20, 160], [210, 160], [20, 240]];
const png = (page: Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
async function reference(page: Page, count: number) {
  return page.evaluate(({ count, positions, visuals }) => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
    // Match document language/font synthesis rather than detached-canvas defaults.
    canvas.hidden = true; document.body.append(canvas);
    const c = canvas.getContext('2d', { willReadFrequently: true })!;
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, 400, 300);
    for (let i = 0; i < count; i++) {
      const style = visuals[i], [x, y] = positions[i], size = 20;
      const inset = style === 'italic' || style === 'label' ? 5 : style === 'outline' ? 2 : 0;
      c.save(); c.font = `${style === 'italic' ? 'italic ' : ''}${style === 'bold' ? 800 : 600} 20px system-ui, sans-serif`;
      c.textBaseline = 'top'; c.lineCap = c.lineJoin = 'round';
      const widths = ['Text', 'Aa'].map(line => c.measureText(line).width);
      if (style === 'label') { c.fillStyle = '#000000'; c.fillRect(x, y, Math.max(...widths) + 10, 56); }
      for (const [index, line] of ['Text', 'Aa'].entries()) {
        const left = x + inset, top = y + inset + index * 26;
        if (style === 'shadow') { c.fillStyle = '#000000'; c.fillText(line, left + 2.4, top + 2.4); }
        if (style === 'outline') { c.strokeStyle = '#000000'; c.lineWidth = 2.4; c.strokeText(line, left, top); }
        c.fillStyle = '#ed5b45'; c.fillText(line, left, top);
        if (style === 'underline') {
          c.strokeStyle = '#ed5b45'; c.lineWidth = size * 0.06;
          c.lineCap = 'butt';
          c.beginPath(); c.moveTo(left, top + 22); c.lineTo(left + widths[index], top + 22); c.stroke();
        }
      }
      c.restore();
    }
    const result = canvas.toDataURL(); canvas.remove(); return result;
  }, { count, positions, visuals });
}

test('all seven multiline visuals match independent complete pixels during live input, PNG, clipboard and v12 reopen', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 1100));
    await expect.poll(async () => (await page.getByLabel('截图编辑画布').boundingBox())!.width).toBe(400);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    // The seven-visual reference composes at a fixed 20 px, so pin it rather than inherit the 36 px default.
    await page.getByLabel('文字大小', { exact: true }).fill('20');
    await expect(page.getByLabel('新文字视觉样式', { exact: true })).toHaveValue('plain');
    for (const [index, visual] of visuals.entries()) {
      await page.getByRole('button', { name: '文字', exact: true }).click();
      await page.getByLabel('新文字视觉样式', { exact: true }).selectOption(visual);
      await drag(page, positions[index], positions[index]);
      const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
      await expect(input, `Live text editor for ${visual}`).toBeVisible();
      await input.fill('Text\nAa');
      await expect(input).toHaveCSS('font-weight', visual === 'bold' ? '800' : '600');
      await expect(input).toHaveCSS('font-style', visual === 'italic' ? 'italic' : 'normal');
      if (visual === 'underline') expect(await pixel(page, 209, 112)).toEqual([255, 255, 255, 255]);
      const expected = await reference(page, index + 1);
      await expect.poll(async () => app.evaluate(({ nativeImage }, { actual, expected }) => {
        const image = nativeImage.createFromDataURL(actual);
        const left = image.toBitmap(), right = nativeImage.createFromDataURL(expected).toBitmap();
        let differences = 0; const first: { x: number; y: number; actual: number[]; expected: number[] }[] = [];
        for (let offset = 0; offset < left.length; offset += 4) if (!left.subarray(offset, offset + 4).equals(right.subarray(offset, offset + 4))) {
          differences++;
          if (first.length < 3) first.push({ x: offset / 4 % 400, y: Math.floor(offset / 4 / 400),
            actual: [...left.subarray(offset, offset + 4)], expected: [...right.subarray(offset, offset + 4)] });
        }
        return { size: image.getSize(), differences, first };
      }, { actual: await png(page), expected }), { message: `Exact live pixels for ${visual}` })
        .toEqual({ size: { width: 400, height: 300 }, differences: 0, first: [] });
      await input.press('Control+Enter');
      await expect(page.getByTestId('annotation-count')).toHaveText(`${index + 1} 个标注`);
    }
    const expected = await reference(page, 7), output = join(root, 'visuals.png');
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
    const saved = join(root, 'visuals.easyshot');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.version).toBe(12); expect(stored.document.source).toBe(project.document.source);
    expect(stored.document.annotations.map((a: { textVisual?: string }) => a.textVisual)).toEqual([undefined, ...visuals.slice(1)]);
    await app.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] }); }, saved);
    await openProject(page);
    await expect.poll(() => png(page)).toBe(expected);
  } finally { await finish(app, root); }
});

test('selected visual changes commit as they are made; padded scaled rotated labels retain inline editing, mirror directions, privacy and minimum controls', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByLabel('新文字视觉样式', { exact: true }).selectOption('label');
    const presets = page.getByRole('region', { name: '文字样式预设', exact: true });
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Color only');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Color only', exact: true })).toBeVisible();
    const disk = JSON.parse(await readFile(join(root, 'text-presets.json'), 'utf8'));
    expect(disk.presets[0].style).toEqual({ color: '#ed5b45', fontSize: 36 });
    await page.getByLabel('文字大小', { exact: true }).fill('32');
    await presets.getByRole('button', { name: '使用文字预设 Color only', exact: true }).click();
    await expect(page.getByLabel('文字大小', { exact: true })).toHaveValue('36');
    await expect(page.getByLabel('新文字视觉样式', { exact: true })).toHaveValue('label');
    await drag(page, [100, 100], [100, 100]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.fill('Label'); await input.press('Control+Enter');
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const original = await png(page);
    await page.getByLabel('对象文字视觉样式', { exact: true }).selectOption('outline');
    await expect.poll(() => png(page)).not.toBe(original);
    const outlined = await png(page);
    await presets.getByRole('button', { name: '使用文字预设 Color only', exact: true }).click();
    await expect(page.getByLabel('对象文字视觉样式', { exact: true })).toHaveValue('outline');
    // The preset repeats the style this object already carries, so it must add no undo step.
    expect(await png(page)).toBe(outlined);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(original);
    await commitField(page, '对象文字大小（数字）', '40');
    await commitField(page, '对象旋转角度', '17');
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await drag(page, [100, 75], [220, 100]);
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    const unmirrored = await png(page);
    const mirrored = await page.evaluate(async original => {
      const image = new Image(); image.src = original; await image.decode();
      const c = document.createElement('canvas'); c.width = 400; c.height = 300;
      const ctx = c.getContext('2d', { willReadFrequently: true })!; ctx.drawImage(image, 0, 0);
      const old = ctx.getImageData(0, 0, 400, 300), next = ctx.createImageData(400, 300);
      for (let i = 0; i < 400 * 300; i++) next.data.set(old.data.subarray(i * 4, i * 4 + 4), (400 * 300 - 1 - i) * 4);
      ctx.putImageData(next, 0, 0); return c.toDataURL();
    }, unmirrored);
    await page.getByRole('button', { name: '水平翻转成图', exact: true }).click();
    await page.getByRole('button', { name: '垂直翻转成图', exact: true }).click();
    await expect.poll(() => png(page)).toBe(mirrored);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    async function doubleClickText() {
      const selection = await page.getByTestId('annotation-selection').boundingBox();
      if (!selection) throw new Error('Missing styled text selection');
      await page.mouse.dblclick(selection.x + selection.width / 2, selection.y + selection.height / 2);
    }
    await doubleClickText(); await input.fill('Canceled'); await input.press('Escape');
    await expect.poll(() => png(page)).toBe(mirrored);
    await doubleClickText(); await input.fill('Mirrored\nLabel'); await input.press('Control+Enter');
    const edited = await png(page);
    await expect.poll(() => pixel(page, 240, 210)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => png(page)).toBe(mirrored);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => png(page)).toBe(edited);
    const saved = join(root, 'edited-visual.easyshot');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saved);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const stored = JSON.parse(await readFile(saved, 'utf8'));
    expect(stored.document.annotations[0]).toMatchObject({ textVisual: 'label', text: 'Mirrored\nLabel', rotation: 17, stroke: 8, x: 100, y: 100 });
    await app.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] }); }, saved);
    await openProject(page);
    await expect.poll(() => png(page)).toBe(edited);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.getByLabel('对象文字视觉样式', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByLabel('对象文字视觉样式', { exact: true })).toBeInViewport({ ratio: 1 });
    // The object panel shares the strip's compact rendering, so this control carries its name on the select
    // alone and has no visible label left to rewrap; full width of the row is the whole minimum-size ask.
    await page.screenshot({ path: info.outputPath('text-visuals-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});
