import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Annotation } from '../../src/shared/model';
import { openProject, setup, finish, pixel, drag, setAnnotationColor, saveImageFile, setMinimumSize } from './annotation-fixture';

const layers: Annotation[] = [
  { id: 'red', type: 'rectangle', x: 40, y: 40, width: 100, height: 60, color: '#ed5b45', stroke: 12 },
  { id: 'blue', type: 'rectangle', x: 40, y: 40, width: 100, height: 60, color: '#3478d4', stroke: 12 },
  { id: 'green', type: 'rectangle', x: 40, y: 40, width: 100, height: 60, color: '#087f72', stroke: 12 },
];
const actionNames = ['上移一层', '下移一层', '置顶标注', '置底标注'];
async function selected(page: Page, index: number) {
  await expect(page.getByRole('button', { name: `选择标注 ${index}`, exact: true })).toHaveAttribute('aria-pressed', 'true');
}

test('four ordering actions update overlap pixels, selected identity, one-step undo and keep committed field edits', async () => {
  const { app, page, root } = await setup(false, false, layers);
  try {
    await expect.poll(() => pixel(page, 40, 70)).toEqual([8, 127, 114, 255]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByRole('button', { name: '下移一层', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '置底标注', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await setAnnotationColor(page, '对象颜色', '#8556c8');
    await page.getByLabel('对象宽度', { exact: true }).fill('130');
    await page.getByRole('button', { name: '上移一层', exact: true }).click();
    await selected(page, 2);
    await expect(page.getByText('普通标注层级：2 / 3（后 → 前）', { exact: true })).toBeVisible();
    expect(await pixel(page, 40, 70)).toEqual([8, 127, 114, 255]);
    await page.getByRole('button', { name: '上移一层', exact: true }).click();
    await selected(page, 3);
    // The colour field applied as soon as the width field took focus, so the raised layer is now purple.
    await expect.poll(() => pixel(page, 40, 70)).toEqual([133, 86, 200, 255]);
    for (const name of ['上移一层', '置顶标注']) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await selected(page, 2);
    await expect.poll(() => pixel(page, 40, 70)).toEqual([8, 127, 114, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await selected(page, 3);
    await page.getByRole('button', { name: '置底标注', exact: true }).click();
    await selected(page, 1);
    await page.getByRole('button', { name: '置顶标注', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([133, 86, 200, 255]);
    await page.getByRole('button', { name: '下移一层', exact: true }).click();
    await selected(page, 2);
    await expect.poll(() => pixel(page, 40, 70)).toEqual([8, 127, 114, 255]);
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#8556c8');
    await expect(page.getByLabel('对象宽度', { exact: true })).toHaveValue('130');
    await expect(page.getByTestId('annotation-count')).toHaveText('3 个标注');
    await drag(page, [40, 70], [40, 70]);
    await selected(page, 3);
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#087f72');
  } finally { await finish(app, root); }
});

test('interleaved privacy layers stay black, locked and fixed while ordinary layers reorder beneath them', async () => {
  const masks: Annotation[] = [
    { ...layers[0], id: 'mask-a', type: 'redact', x: 30, y: 30, width: 30, height: 60 },
    layers[0], { ...layers[0], id: 'mask-b', type: 'redact', x: 130, y: 50, width: 20, height: 40 },
    layers[1], layers[2],
  ];
  const { app, page, root } = await setup(false, false, masks);
  try {
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    for (const name of ['上移一层', '置顶标注', '下移一层', '置底标注']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect.poll(() => pixel(page, 40, 70)).toEqual([23, 23, 23, 255]);
      expect(await pixel(page, 140, 70)).toEqual([23, 23, 23, 255]);
    }
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await expect(page.getByText('打码固定在隐私层，不参与图层重排。', { exact: true })).toBeVisible();
    for (const name of actionNames) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    const path = join(root, 'privacy.easyshot');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.document.annotations).toEqual(masks);
  } finally { await finish(app, root); }
});

test('reordered source and geometry persist across fresh-process project reopening with identical PNG and clipboard pixels', async () => {
  const state = await setup(false, false, layers);
  let app = state.app, page = state.page;
  const { root, project } = state;
  try {
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '置顶标注', exact: true }).click();
    const path = join(root, 'order.easyshot'), png = join(root, 'order.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.document.annotations).toEqual([layers[1], layers[2], layers[0]]);
    expect(saved.document.source).toBe(project.document.source);
    const expected = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await page.getByRole('button', { name: '复制图片', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, expected) => {
      const data = (await clipboard.read())[0], blob = await data.getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap());
    }, expected)).toBe(true);
    await app.evaluate(({ dialog }, png) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: png }); }, png);
    await saveImageFile(page);
    await expect(page.getByRole('status')).toContainText('已保存 PNG');
    expect(await app.evaluate(({ nativeImage }, { png, expected }) => nativeImage.createFromPath(png).toBitmap().equals(nativeImage.createFromDataURL(expected).toBitmap()), { png, expected })).toBe(true);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(expected);
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click();
    await expect(page.getByLabel('对象颜色', { exact: true })).toHaveValue('#ed5b45');
    await expect(page.getByRole('button', { name: '上移一层', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('ordering controls remain keyboard-accessible in the minimum window with crop and padding', async () => {
  const { app, page, root } = await setup(true, false, layers);
  try {
    await setMinimumSize(app, page);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const group = page.getByRole('group', { name: '图层顺序', exact: true });
    await group.scrollIntoViewIfNeeded();
    for (const name of actionNames) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport();
    await page.getByRole('button', { name: '置顶标注', exact: true }).focus();
    await page.keyboard.press('Space');
    await selected(page, 3);
    await expect.poll(() => pixel(page, 44, 74)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '下移一层', exact: true }).focus();
    await page.keyboard.press('Enter');
    await selected(page, 2);
    await expect.poll(() => pixel(page, 44, 74)).toEqual([8, 127, 114, 255]);
  } finally { await finish(app, root); }
});

test('a lone ordinary annotation cannot move into or through the fixed privacy layer', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    await page.getByRole('button', { name: '选择标注 2', exact: true }).click();
    for (const name of actionNames) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    await expect(page.getByText('普通标注层级：1 / 1（后 → 前）', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});
