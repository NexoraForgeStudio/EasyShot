import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation, ProjectFile } from '../../src/shared/model';
import { backToLibrary, openProject, setup, finish, drag, pixel, commitField, saveImageFile, openHomeDrawer } from './annotation-fixture';

async function save(app: ElectronApplication, page: Page, root: string, name: string): Promise<ProjectFile> {
  const path = join(root, `${name}.easyshot`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: path })).toBeVisible();
  return JSON.parse(await readFile(path, 'utf8'));
}
async function rendered(page: Page) {
  return page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
}
async function equalPixels(app: ElectronApplication, a: string, b: string) {
  return app.evaluate(({ nativeImage }, { a, b }) => nativeImage.createFromDataURL(a).toBitmap().equals(nativeImage.createFromDataURL(b).toBitmap()), { a, b });
}
async function reference(page: Page, annotations: Annotation[], framed = false) {
  return page.evaluate(({ annotations, framed }) => {
    const canvas = document.createElement('canvas'); canvas.width = framed ? 368 : 400; canvas.height = framed ? 288 : 300;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (framed) { ctx.beginPath(); ctx.rect(24, 24, 320, 240); ctx.clip(); ctx.translate(4, 4); }
    for (const a of [...annotations.filter(a => a.type !== 'redact'), ...annotations.filter(a => a.type === 'redact')]) {
      ctx.save();
      const center = a.type === 'line' ? { x: (a.x + a.end!.x) / 2, y: (a.y + a.end!.y) / 2 }
        : { x: a.x + a.width / 2, y: a.y + a.height / 2 };
      if (a.rotation) { ctx.translate(center.x, center.y); ctx.rotate(a.rotation * Math.PI / 180); ctx.translate(-center.x, -center.y); }
      ctx.fillStyle = a.type === 'redact' ? '#171717' : a.color; ctx.strokeStyle = a.color;
      ctx.lineWidth = a.stroke; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (a.type === 'rectangle') {
        if (a.filled) ctx.fillRect(a.x, a.y, a.width, a.height);
        ctx.strokeRect(a.x, a.y, a.width, a.height);
      } else if (a.type === 'ellipse') {
        ctx.beginPath(); ctx.ellipse(center.x, center.y, a.width / 2, a.height / 2, 0, 0, Math.PI * 2);
        if (a.filled) ctx.fill(); ctx.stroke();
      } else if (a.type === 'line') {
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.end!.x, a.end!.y); ctx.stroke();
      } else if (a.type === 'redact') ctx.fillRect(Math.floor(a.x), Math.floor(a.y), Math.ceil(a.width + 1), Math.ceil(a.height + 1));
      else throw new Error(`Unexpected reference shape: ${a.type}`);
      ctx.restore();
    }
    return canvas.toDataURL();
  }, { annotations, framed });
}
async function expectReference(app: ElectronApplication, page: Page, annotations: Annotation[], framed = false) {
  const expected = await reference(page, annotations, framed);
  await expect.poll(async () => equalPixels(app, expected, await rendered(page))).toBe(true);
  return expected;
}
async function reopen(app: ElectronApplication, page: Page, path: string) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
  await openProject(page);
}
async function exportAndReopen(app: ElectronApplication, page: Page, root: string, name: string, expected: string) {
  await save(app, page, root, name);
  const png = join(root, `${name}.png`);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, png);
  await saveImageFile(page);
  await expect(page.getByRole('status').filter({ hasText: png })).toBeVisible();
  expect(await app.evaluate(({ nativeImage }, { png, expected }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { png, expected })).toBe(true);
  await reopen(app, page, join(root, `${name}.easyshot`));
  await expect.poll(async () => equalPixels(app, expected, await rendered(page))).toBe(true);
}

test('arrowless line tool draws exact live and completed pixels, preserves endpoint direction and exports a v9 project', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const button = page.getByRole('button', { name: '直线', exact: true });
    await expect(button).toBeVisible();
    await page.getByLabel('截图编辑画布').focus(); await page.keyboard.press('l');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    const segments = [
      { x: 280, y: 80, end: { x: 80, y: 40 } },
      { x: 40, y: 140, end: { x: 180, y: 140 } },
      { x: 260, y: 260, end: { x: 260, y: 160 } },
    ];
    const annotations: Annotation[] = [];
    for (const [index, segment] of segments.entries()) {
      const canvas = page.getByLabel('截图编辑画布'), box = await canvas.boundingBox();
      if (!box) throw new Error('Missing canvas');
      await page.mouse.move(box.x + segment.x * box.width / 400, box.y + segment.y * box.height / 300); await page.mouse.down();
      await page.mouse.move(box.x + segment.end.x * box.width / 400, box.y + segment.end.y * box.height / 300);
      const shape: Annotation = { id: '', type: 'line', ...segment, width: Math.abs(segment.end.x - segment.x), height: Math.abs(segment.end.y - segment.y), color: '#ed5b45', stroke: 6 };
      await expectReference(app, page, [...annotations, shape]);
      await expect(page.getByTestId('annotation-count')).toHaveText(`${index} 个标注`);
      await page.mouse.up();
      const saved = await save(app, page, root, `line-${index}`);
      expect(saved.version).toBe(9);
      expect(saved.document.annotations[index]).toEqual({ ...shape, id: expect.any(String) });
      annotations.push(saved.document.annotations[index]);
      await expectReference(app, page, annotations);
    }
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expectReference(app, page, annotations.slice(0, -1));
    await page.getByRole('button', { name: '重做', exact: true }).click();
    const expected = await expectReference(app, page, annotations);
    await exportAndReopen(app, page, root, 'lines', expected);
    await page.getByRole('button', { name: '直线', exact: true }).click();
    await drag(page, [320, 200], [350, 240], true);
    await drag(page, [320, 200], [350, 240], 'pointer');
    await drag(page, [320, 200], [320, 200]);
    expect((await save(app, page, root, 'cancelled')).document.annotations).toEqual(annotations);
  } finally { await finish(app, root); }
});

test('rectangle and ellipse fill defaults remain off, keyboard toggle affects only new marks, and Shift keeps filled circles round', async ({}, info) => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    const toggle = page.getByRole('checkbox', { name: '实心填充', exact: true });
    await expect(toggle).not.toBeChecked();
    await drag(page, [40, 40], [140, 100]);
    expect(await pixel(page, 90, 70)).toEqual([255, 255, 255, 255]);
    await toggle.focus(); await page.keyboard.press('Space'); await expect(toggle).toBeChecked();
    await drag(page, [180, 40], [280, 100]);
    const saved = await save(app, page, root, 'rectangles');
    expect(saved.document.annotations[0].filled).toBeUndefined(); expect(saved.document.annotations[1].filled).toBe(true);
    await expectReference(app, page, saved.document.annotations);
    await page.getByRole('button', { name: '圆形', exact: true }).click();
    await expect(toggle).toBeChecked();
    await page.keyboard.down('Shift'); await drag(page, [40, 160], [160, 240]); await page.keyboard.up('Shift');
    const circles = await save(app, page, root, 'circle');
    expect(circles.document.annotations[2]).toMatchObject({ type: 'ellipse', filled: true, x: 40, y: 160, width: 80, height: 80 });
    const expected = await expectReference(app, page, circles.document.annotations);
    expect(await pixel(page, 45, 165)).toEqual([255, 255, 255, 255]);
    await exportAndReopen(app, page, root, 'filled', expected);
    await page.getByRole('button', { name: '圆形', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await toggle.scrollIntoViewIfNeeded(); await toggle.focus();
    await expect(toggle).toBeInViewport();
    for (const name of ['选择', '裁剪', '箭头', '直线', '矩形', '圆形', '自由画笔', '文字', '计数', '荧光笔', '聚光', '打码', '撤销', '重做']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport();
    }
    await page.screenshot({ path: info.outputPath('basic-shape-controls.png') });
  } finally { await finish(app, root); }
});

test('selected fill changes apply on the spot, undo exactly and leave geometry and other tool properties untouched', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [40, 40], [140, 100]);
    const initial = await save(app, page, root, 'outline'), before = await rendered(page);
    expect(initial.version).toBe(1);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const toggle = page.getByRole('checkbox', { name: '对象实心填充', exact: true });
    await expect(toggle).not.toBeChecked(); await toggle.check();
    // The fill toggle has no apply step: it repaints and enters history the moment it changes.
    await expect.poll(async () => equalPixels(app, before, await rendered(page))).toBe(false);
    const after = await save(app, page, root, 'applied');
    expect(after.document.annotations).toEqual([{ ...initial.document.annotations[0], filled: true }]);
    const expected = await expectReference(app, page, after.document.annotations);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(async () => equalPixels(app, before, await rendered(page))).toBe(true);
    await expect(toggle).not.toBeChecked();
    await page.getByRole('button', { name: '重做', exact: true }).click(); await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect.poll(async () => equalPixels(app, before, await rendered(page))).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(async () => equalPixels(app, expected, await rendered(page))).toBe(true);
    for (const tool of ['直线', '箭头', '荧光笔', '打码', '文字']) {
      await page.getByRole('button', { name: tool, exact: true }).click();
      await expect(page.getByRole('checkbox', { name: '实心填充', exact: true })).toHaveCount(0);
    }
  } finally { await finish(app, root); }
});

test('line editing reuses zero-axis sizing, rotation and two endpoint controls with atomic undo and cancellation', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.getByRole('button', { name: '直线', exact: true }).click(); await drag(page, [240, 100], [80, 100]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByLabel('对象高度', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('对象高度', { exact: true })).toHaveValue('0');
    await commitField(page, '对象宽度', '200');
    let annotations = (await save(app, page, root, 'sized')).document.annotations;
    expect(annotations[0]).toMatchObject({ x: 280, y: 100, width: 200, height: 0, end: { x: 80, y: 100 } });
    await commitField(page, '对象旋转角度', '90');
    annotations = (await save(app, page, root, 'rotated')).document.annotations;
    await expectReference(app, page, annotations);
    await page.getByLabel('节点序号', { exact: true }).fill('2');
    await expect(page.getByLabel('节点 X', { exact: true })).toHaveValue('180');
    await expect(page.getByLabel('节点 Y', { exact: true })).toHaveValue('0');
    await page.getByLabel('节点 X', { exact: true }).fill('160');
    await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    const edited = (await save(app, page, root, 'endpoint')).document.annotations;
    expect(edited[0]).toMatchObject({ type: 'line', x: 180, y: 200, end: { x: 160, y: 0 }, width: 20, height: 200 });
    expect(edited[0].rotation).toBeUndefined(); expect(edited[0].points).toBeUndefined();
    await expectReference(app, page, edited);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await expectReference(app, page, annotations);
    await page.getByRole('button', { name: '重做', exact: true }).click(); await expectReference(app, page, edited);
    await expect(page.getByRole('button', { name: '删除当前节点', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '在节点后插入中点', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('cropped rotated filled shapes stay editable by their interiors, preserve privacy order and reject malformed projects without replacement', async () => {
  const fixture = await setup(true, false, []);
  const { app, page, root, project } = fixture;
  try {
    const annotations: Annotation[] = [
      { id: 'mask', type: 'redact', x: 80, y: 60, width: 40, height: 40, color: '#171717', stroke: 4 },
      { id: 'filled', type: 'rectangle', filled: true, x: 40, y: 40, width: 100, height: 80, color: '#ff0000', stroke: 4, rotation: 20 },
      { id: 'ellipse', type: 'ellipse', filled: true, x: 210, y: 140, width: 80, height: 60, color: '#0000ff', stroke: 4, rotation: 30 },
    ];
    const path = join(root, 'v9.easyshot');
    await writeFile(path, JSON.stringify({ ...project, version: 9, document: { ...project.document, annotations } }));
    await reopen(app, page, path);
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    await expectReference(app, page, annotations, true);
    expect(await pixel(page, 104, 84)).toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await drag(page, [254, 174], [264, 184]);
    let saved = await save(app, page, root, 'moved');
    expect(saved.document.annotations[2]).toEqual({ ...annotations[2], x: 220, y: 150 });
    expect(saved.document.annotations.slice(0, 2)).toEqual(annotations.slice(0, 2));
    await page.getByLabel('对象宽度', { exact: true }).fill('100');
    await commitField(page, '对象高度', '70');
    saved = await save(app, page, root, 'resized');
    expect(saved.document.annotations[2]).toMatchObject({ filled: true, rotation: 30, width: 100, height: 70 });
    const expected = await expectReference(app, page, saved.document.annotations, true);
    await exportAndReopen(app, page, root, 'private-shapes', expected);
    // Open project lives in the sidebar the editor hides, so each malformed file is attempted from the library,
    // where it is refused with an alert. The refusals must leave the stored project readable: the same file
    // opens afterwards with all three annotations and the pixels the editor was showing before them.
    await backToLibrary(page);
    const invalid = join(root, 'invalid.easyshot');
    for (const bad of [
      { ...saved, version: 8 },
      { ...saved, document: { ...saved.document, annotations: [{ ...annotations[1], filled: 'invalid' }] } },
      { ...saved, document: { ...saved.document, annotations: [{ ...annotations[1], type: 'line', end: { x: 20, y: 20 }, filled: undefined }] } },
    ]) {
      await writeFile(invalid, JSON.stringify(bad));
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, invalid);
      // The drawer keeps whatever state the last attempt left, so each attempt opens it by its own attribute.
      await openHomeDrawer(page);
      await page.getByRole('button', { name: '打开项目', exact: true }).click();
      await expect(page.getByRole('alert')).toBeVisible();
    }
    const good = join(root, 'private-shapes.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, good);
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    expect(await equalPixels(app, expected, await rendered(page))).toBe(true);
  } finally { await finish(app, root); }
});
