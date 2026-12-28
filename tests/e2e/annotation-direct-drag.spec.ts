import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, marks, setup, finish, pixel, drag, revealInfoTip, setMinimumSize } from './annotation-fixture';
import type { Annotation } from '../../src/shared/model';

const layers: Annotation[] = [
  ...marks,
  { id: 'counter', type: 'counter', x: 180, y: 250, width: 32, height: 32, counter: 1, color: '#ed5b45', stroke: 4 },
  { id: 'highlight', type: 'highlight', x: 320, y: 40, width: 40, height: 30, color: '#ffe066', opacity: 0.35, stroke: 4 },
  { id: 'mask', type: 'redact', x: 320, y: 110, width: 40, height: 30, color: '#171717', stroke: 4 },
];

test('every annotation can be dragged directly from drawing tools, with one undo and persistent coordinates', async () => {
  const { app, page, root } = await setup(false, false, layers);
  try {
    const cases = [
      { tool: '箭头', point: [40, 70] },
      { tool: '矩形', point: [260, 40] },
      { tool: '圆形', point: [90, 160] },
      { tool: '自由画笔', point: [260, 200] },
      { tool: '文字', point: [60, 250] },
      { tool: '计数', point: [196, 266] },
      { tool: '荧光笔', point: [340, 55] },
      { tool: '打码', point: [340, 125] },
    ];
    for (const [index, { tool, point }] of cases.entries()) {
      await page.getByRole('button', { name: tool, exact: true }).click();
      await drag(page, point, [point[0] + 10, point[1] + 10]);
      await expect(page.getByRole('button', { name: `选择标注 ${index + 1}`, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: tool, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('annotation-count')).toHaveText('8 个标注');
      await expect(page.getByTestId('annotation-selection')).toBeVisible();
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: '重做', exact: true }).click();
      const output = join(root, 'direct.easyshot');
      await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
      await page.getByRole('button', { name: '保存项目', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
      const saved = JSON.parse(await readFile(output, 'utf8')).document.annotations;
      expect(saved).toEqual(layers.map((item, i) => i !== index ? item : {
        ...item, x: expect.closeTo(item.x + 10, 6), y: expect.closeTo(item.y + 10, 6),
        ...(item.end ? { end: { x: expect.closeTo(item.end.x + 10, 6), y: expect.closeTo(item.end.y + 10, 6) } } : {}),
        ...(item.points ? { points: item.points.map(p => ({ x: expect.closeTo(p.x + 10, 6), y: expect.closeTo(p.y + 10, 6) })) } : {}),
      }));
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      if (index === cases.length - 1) {
        await app.evaluate(({ dialog }, output) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] }); }, output);
        await openProject(page);
        await expect.poll(() => pixel(page, 365, 130)).toEqual([23, 23, 23, 255]);
        await expect.poll(() => pixel(page, 320, 120)).toEqual([255, 255, 255, 255]);
      }
    }
  } finally { await finish(app, root); }
});

test('Shift selection and rigid group dragging also work without leaving the drawing tool', async () => {
  const { app, page, root } = await setup();
  try {
    await drag(page, [40, 70], [40, 70]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    await page.keyboard.down('Shift');
    await drag(page, [260, 40], [260, 40]);
    await page.keyboard.up('Shift');
    await expect(page.getByText('已选择 2 个标注', { exact: true })).toBeVisible();
    await drag(page, [40, 70], [50, 80]);
    await expect.poll(() => pixel(page, 50, 80)).toEqual([237, 91, 69, 255]);
    await expect.poll(() => pixel(page, 270, 50)).toEqual([52, 120, 212, 255]);
    await expect(page.getByRole('button', { name: '箭头', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});

test('direct movement preserves the drawing tool, allows empty-interior drawing and keeps crop independent', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(page, [40, 70], [50, 80]);
    await expect.poll(() => pixel(page, 50, 80)).toEqual([237, 91, 69, 255]);
    await drag(page, [70, 65], [110, 85]);
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await expect(page.getByTestId('annotation-selection')).toHaveCount(0);
    await expect.poll(() => pixel(page, 70, 75)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await drag(page, [50, 80], [180, 140]);
    await expect(page.getByTestId('annotation-count')).toHaveText('6 个标注');
    await expect.poll(() => pixel(page, 50, 80)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
  } finally { await finish(app, root); }
});

test('direct drag respects crop/padding, cancels cleanly and supports keyboard movement without switching tools', async () => {
  const { app, page, root } = await setup(true);
  try {
    await setMinimumSize(app, page);
    for (const cancel of [true, 'pointer'] as const) {
      await drag(page, [44, 74], [74, 94], cancel);
      await expect.poll(() => pixel(page, 44, 74)).toEqual([237, 91, 69, 255]);
      await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    }
    await drag(page, [44, 74], [74, 94]);
    await expect.poll(() => pixel(page, 74, 94)).toEqual([237, 91, 69, 255]);
    await page.getByLabel('截图编辑画布').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => pixel(page, 84, 94)).toEqual([237, 91, 69, 255]);
    await expect(page.getByRole('button', { name: '箭头', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '左移标注', exact: true }).click();
    await expect.poll(() => pixel(page, 83, 94)).toEqual([237, 91, 69, 255]);
  } finally { await finish(app, root); }
});

test('drawing tools move the visible privacy layer rather than a covered stroke', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    await drag(page, [80, 70], [100, 80]);
    await expect(page.getByRole('button', { name: '选择标注 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(await revealInfoTip(page, '打码隐私说明')).toContainText('移动');
    await expect(page.getByTestId('annotation-count')).toHaveText('2 个标注');
    await expect.poll(() => pixel(page, 150, 80)).toEqual([23, 23, 23, 255]);
    await expect.poll(() => pixel(page, 50, 50)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => pixel(page, 50, 50)).toEqual([23, 23, 23, 255]);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  } finally { await finish(app, root); }
});