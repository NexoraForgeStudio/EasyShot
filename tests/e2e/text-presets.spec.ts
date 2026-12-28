import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation, ProjectFile } from '../../src/shared/model';
import { openProject, setup, finish, drag, commitField, saveImageFile } from './annotation-fixture';

const layers: Annotation[] = [
  { id: 'one', type: 'text', x: 40, y: 40, width: 0, height: 0, color: '#3478d4', stroke: 6.4, text: 'Private heading' },
  { id: 'two', type: 'text', x: 60, y: 140, width: 0, height: 0, color: '#ed5b45', stroke: 4, text: 'Keep\nbody', rotation: 15 },
  { id: 'mask', type: 'redact', x: 60, y: 160, width: 80, height: 40, color: '#171717', stroke: 4 },
];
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

test('named styles save committed properties only, apply as their own undo step and never touch the text', async ({}, info) => {
  const { app, page, root } = await setup(true, false, layers);
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await commitField(page, '对象文字大小（数字）', '40');
    const presets = page.getByRole('region', { name: '文字样式预设', exact: true });
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Heading');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Heading', exact: true })).toBeVisible();
    const disk = JSON.parse(await readFile(join(root, 'text-presets.json'), 'utf8'));
    expect(disk.presets[0]).toMatchObject({ name: 'Heading', style: { color: '#3478d4', fontSize: 40 } });
    expect(JSON.stringify(disk)).not.toContain('Private heading');
    // Saving a preset touches the catalog only; annotation 1's size commit above is the document's one change.
    expect((await save(app, page, root, 'before')).document.annotations).toEqual([{ ...layers[0], stroke: 8 }, layers[1], layers[2]]);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    const before = await rendered(page);
    // Leaving the text field commits the draft, so the preset stays a separate undo step.
    await page.getByLabel('对象文字', { exact: true }).fill('Unsaved user draft');
    await page.getByLabel('对象文字', { exact: true }).blur();
    await expect.poll(async () => equalPixels(app, before, await rendered(page))).toBe(false);
    const drafted = await rendered(page);
    await presets.getByRole('button', { name: '使用文字预设 Heading', exact: true }).click();
    await expect(page.getByLabel('对象文字大小（数字）', { exact: true })).toHaveValue('40');
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#3478d4');
    await expect(page.getByLabel('对象文字', { exact: true })).toHaveValue('Unsaved user draft');
    expect(await equalPixels(app, drafted, await rendered(page))).toBe(false);
    const applied = await save(app, page, root, 'applied');
    expect(applied.document.annotations).toEqual([{ ...layers[0], stroke: 8 },
      { ...layers[1], color: '#3478d4', stroke: 8, text: 'Unsaved user draft' }, layers[2]]);
    const after = await rendered(page);
    expect(await equalPixels(app, before, after)).toBe(false);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(async () => equalPixels(app, drafted, await rendered(page))).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(async () => equalPixels(app, before, await rendered(page))).toBe(true);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(async () => equalPixels(app, drafted, await rendered(page))).toBe(true);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(async () => equalPixels(app, after, await rendered(page))).toBe(true);
    const png = join(root, 'applied.png');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status').filter({ hasText: png })).toBeVisible();
    expect(await app.evaluate(({ nativeImage }, { png, after }) =>
      nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(after).toBitmap()), { png, after })).toBe(true);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'applied.easyshot'));
    await openProject(page);
    await expect.poll(async () => equalPixels(app, after, await rendered(page))).toBe(true);
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    await expect(page.getByLabel('对象文字', { exact: true })).toHaveValue('Unsaved user draft');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 720));
    await presets.scrollIntoViewIfNeeded();
    await expect(presets.getByRole('button', { name: '保存文字预设', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('text-style-presets.png') });
  } finally { await finish(app, root); }
});

test('new-text defaults support the full size range without leaking to other tools and presets survive process restart', async () => {
  const initial = await setup(false, false, []);
  const { root } = initial;
  let { app, page } = initial;
  try {
    const seed = await page.evaluate(() => window.easyshot.saveTextPreset('Caption', { color: '#3478d4', fontSize: 32 }));
    expect(seed.ok).toBe(true);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    const presets = page.getByRole('region', { name: '文字样式预设', exact: true });
    await page.getByLabel('文字大小', { exact: true }).fill('320');
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Maximum');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Maximum', exact: true })).toBeVisible();
    await presets.getByRole('button', { name: '使用文字预设 Caption', exact: true }).click();
    await expect(page.getByLabel('文字大小', { exact: true })).toHaveValue('32');
    await drag(page, [40, 50], [40, 50]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.fill('New\ntext');
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await expect(page.getByLabel('标注颜色', { exact: true })).toHaveValue('#ed5b45');
    await expect(page.getByLabel('线条粗细', { exact: true })).toHaveValue('6');
    const created = await save(app, page, root, 'created');
    expect(created.document.annotations[0]).toMatchObject({ type: 'text', color: '#3478d4', stroke: 6.4, text: 'New\ntext', x: 40, y: 50 });
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'created.easyshot'));
    await openProject(page);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    const restored = page.getByRole('region', { name: '文字样式预设', exact: true });
    // A fresh process inherits the redesign's new-text default: 36 px, not the last preset.
    await expect(page.getByLabel('文字大小', { exact: true })).toHaveValue('36');
    await expect(restored.getByRole('button', { name: '使用文字预设 Caption', exact: true })).toBeVisible();
    await expect(restored.getByRole('button', { name: '使用文字预设 Maximum', exact: true })).toBeVisible();
    await restored.getByRole('button', { name: '删除文字预设 Caption', exact: true }).click();
    await expect(restored.getByRole('button', { name: '使用文字预设 Caption', exact: true })).toHaveCount(0);
    expect((await save(app, page, root, 'after-delete')).document.annotations).toEqual(created.document.annotations);
    expect(JSON.parse(await readFile(join(root, 'text-presets.json'), 'utf8')).presets.map((p: { name: string }) => p.name)).toEqual(['Maximum']);
  } finally { await finish(app, root); }
});

test('corrupt reads and failed writes stay visible with retry, while invalid names and styles never enter the catalog', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const path = join(root, 'text-presets.json');
    await writeFile(path, '{broken');
    await page.getByRole('button', { name: '文字', exact: true }).click();
    const presets = page.getByRole('region', { name: '文字样式预设', exact: true });
    await expect(presets.getByRole('alert')).toContainText('损坏');
    await expect(presets.getByRole('button', { name: '保存文字预设', exact: true })).toBeDisabled();
    await writeFile(path, '{"version":1,"presets":[]}');
    await presets.getByRole('button', { name: '重试读取文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '保存文字预设', exact: true })).toBeEnabled();
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('alert')).toContainText('名称');
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Keep');
    await page.getByLabel('文字大小', { exact: true }).fill('15');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('alert')).toContainText('16');
    await page.getByLabel('文字大小', { exact: true }).fill('32');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Keep', exact: true })).toBeVisible();
    const before = await readFile(path);
    await rm(path); await mkdir(path);
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Retry');
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('alert')).toBeVisible();
    await expect(presets.getByLabel('文字预设名称', { exact: true })).toHaveValue('Retry');
    await expect(presets.getByRole('button', { name: '使用文字预设 Retry', exact: true })).toHaveCount(0);
    await rm(path, { recursive: true }); await writeFile(path, before);
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Retry', exact: true })).toBeVisible();
    await expect(presets.getByRole('alert')).toHaveCount(0);
    const repaired = await readFile(path);
    await rm(path); await mkdir(path);
    await presets.getByRole('button', { name: '删除文字预设 Keep', exact: true }).click();
    await expect(presets.getByRole('alert')).toBeVisible();
    await expect(presets.getByRole('button', { name: '使用文字预设 Keep', exact: true })).toBeVisible();
    await rm(path, { recursive: true }); await writeFile(path, repaired);
    await presets.getByRole('button', { name: '删除文字预设 Keep', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Keep', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('the actual IPC and UI enforce the twenty-preset bound and refuse unsupported metadata or invalid text creation', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await page.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        const result = await window.easyshot.saveTextPreset(`Preset ${i}`, { color: '#3478d4', fontSize: 16 + i });
        if (!result.ok) throw new Error(result.error);
      }
    });
    await page.getByRole('button', { name: '文字', exact: true }).click();
    const presets = page.getByRole('region', { name: '文字样式预设', exact: true });
    await expect(presets.getByRole('button', { name: /^使用文字预设 / })).toHaveCount(20);
    await expect(presets.getByText('已达 20 个文字预设上限，请先删除部分预设。', { exact: true })).toBeVisible();
    await presets.getByLabel('文字预设名称', { exact: true }).fill('Replacement');
    await expect(presets.getByRole('button', { name: '保存文字预设', exact: true })).toBeDisabled();
    const refused = await page.evaluate(() => {
      const style = { color: '#3478d4', fontSize: 32, text: 'Private metadata must never persist' };
      return window.easyshot.saveTextPreset('Unsupported', style);
    });
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('仅支持') });
    await presets.getByRole('button', { name: '删除文字预设 Preset 0', exact: true }).click();
    await expect(presets.getByRole('button', { name: '保存文字预设', exact: true })).toBeEnabled();
    await presets.getByRole('button', { name: '保存文字预设', exact: true }).click();
    await expect(presets.getByRole('button', { name: '使用文字预设 Replacement', exact: true })).toBeVisible();
    const disk = await readFile(join(root, 'text-presets.json'), 'utf8');
    expect(JSON.parse(disk).presets).toHaveLength(20);
    expect(disk).not.toContain('Private metadata');
    await page.getByLabel('文字大小', { exact: true }).fill('15');
    await drag(page, [40, 50], [40, 50]);
    await expect(page.getByRole('alert')).toContainText('16');
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect(page.getByRole('textbox', { name: '画布文字输入', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});
