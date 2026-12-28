import { test, expect } from '@playwright/test';
import { openProject, setup, finish, pixel, marks } from './annotation-fixture';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type { ProjectFile } from '../../src/shared/model';
async function savedProject(app: ElectronApplication, page: Page, root: string): Promise<ProjectFile> {
  const path = join(root, 'geometry.easyshot');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存项目' })).toBeVisible();
  return JSON.parse(await readFile(path, 'utf8'));
}

test('group rotation and scale save exact layers, preserve pixels and undo as one edit', async () => {
  const { app, page, root } = await setup(false, false, marks.map((a, i) => i < 2 ? { ...a, y: 120 } : a));
  try {
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await page.getByLabel('多选标注 1', { exact: true }).check();await page.getByLabel('多选标注 2', { exact: true }).check();
    await page.getByLabel('整体旋转角度', { exact: true }).fill('90');await page.getByRole('button', { name: '应用整体变换', exact: true }).click();
    const rotated = await savedProject(app, page, root);
    expect(rotated.document.annotations.slice(0, 2).map(a => a.rotation)).toEqual([90, 90]);
    expect(rotated.document.annotations[2].points).toEqual([{ x: 40, y: 160 }, { x: 140, y: 160 }, { x: 140, y: 210 }]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();expect((await savedProject(app, page, root)).document.annotations[0].rotation).toBeUndefined();
    await page.getByLabel('整体旋转角度', { exact: true }).fill('0');await page.getByLabel('整体缩放比例（%）', { exact: true }).fill('120');
    await page.getByRole('button', { name: '应用整体变换', exact: true }).click();
    const scaled = await savedProject(app, page, root);expect(scaled.document.annotations[0].width).toBeCloseTo(120);
    await page.getByRole('button', { name: '撤销', exact: true }).click();expect((await savedProject(app, page, root)).document.annotations[0].width).toBe(100);
  } finally { await finish(app, root); }
});

test('path nodes have numeric and keyboard controls, insertion/deletion, atomic undo and actual rendered pixels', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click();
    await page.getByLabel('节点序号', { exact: true }).fill('2');
    await page.getByLabel('节点 X', { exact: true }).fill('180');await page.getByLabel('节点 Y', { exact: true }).fill('180');
    await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    const edited = await savedProject(app, page, root);expect(edited.document.annotations[2].points![1]).toEqual({ x: 180, y: 180 });
    const p = await pixel(page, 180, 180);expect(p[2]).toBeGreaterThan(p[0]);
    await page.getByRole('button', { name: '在节点后插入中点', exact: true }).click();expect((await savedProject(app, page, root)).document.annotations[2].points).toHaveLength(4);
    await page.getByRole('button', { name: '删除当前节点', exact: true }).click();expect((await savedProject(app, page, root)).document.annotations[2].points).toHaveLength(3);
    await page.getByLabel('节点 X', { exact: true }).fill('-1');await page.getByRole('button', { name: '应用节点坐标', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('范围');
  } finally { await finish(app, root); }
});

test('node handles take pointer priority, follow live geometry, cancel cleanly and commit one undoable edit', async () => {
  const { app, page, root } = await setup();
  try {
    await page.getByRole('button', { name: '选择标注 3', exact: true }).click();
    const handle = page.getByRole('button', { name: '路径节点控制点', exact: true });
    expect(await handle.evaluate(el => { const b = el.getBoundingClientRect();return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.getAttribute('aria-label'); })).toBe('路径节点控制点');
    const canvas = await page.getByLabel('截图编辑画布').boundingBox();if (!canvas) throw new Error('Missing canvas');
    const initial = await handle.boundingBox();if (!initial) throw new Error('Missing node handle');
    const dx = canvas.width / 400 * 30, dy = canvas.height / 300 * 20;
    async function start() {
      await page.mouse.move(initial!.x + initial!.width / 2, initial!.y + initial!.height / 2);await page.mouse.down();
      await page.mouse.move(initial!.x + initial!.width / 2 + dx, initial!.y + initial!.height / 2 + dy, { steps: 4 });
      await expect.poll(async () => (await handle.boundingBox())!.x).toBeCloseTo(initial!.x + dx, 1);
    }
    await start();await page.keyboard.press('Escape');await page.mouse.up();
    expect((await savedProject(app, page, root)).document.annotations[2].points![0]).toEqual({ x: 40, y: 160 });
    await start();await handle.dispatchEvent('pointercancel');await page.mouse.up();
    expect((await savedProject(app, page, root)).document.annotations[2].points![0]).toEqual({ x: 40, y: 160 });
    await start();await page.mouse.up();
    const changed = (await savedProject(app, page, root)).document.annotations[2].points!;
    expect(changed[0].x).toBeCloseTo(70);expect(changed[0].y).toBeCloseTo(180);expect(changed.slice(1)).toEqual(marks[2].points!.slice(1));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect((await savedProject(app, page, root)).document.annotations[2].points).toEqual(marks[2].points);
    await handle.focus();await page.keyboard.press('Shift+ArrowRight');
    expect((await savedProject(app, page, root)).document.annotations[2].points![0]).toEqual({ x: 50, y: 160 });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect((await savedProject(app, page, root)).document.annotations[2].points).toEqual(marks[2].points);
  } finally { await finish(app, root); }
});

test('arbitrary group transforms preserve privacy compositing and editable geometry after project reopen; rejected transforms are atomic', async () => {
  const layers = [
    { id: 'mask', type: 'redact' as const, x: 60, y: 100, width: 100, height: 80, color: '#171717', stroke: 4 },
    { ...marks[2], x: 40, y: 140, width: 140, height: 0, points: [{ x: 40, y: 140 }, { x: 180, y: 140 }] },
  ];
  const { app, page, root } = await setup(false, false, layers);
  try {
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await page.getByLabel('多选标注 1', { exact: true }).check();await page.getByLabel('多选标注 2', { exact: true }).check();
    await page.getByLabel('整体旋转角度', { exact: true }).fill('35');await page.getByLabel('整体缩放比例（%）', { exact: true }).fill('120');
    await page.getByRole('button', { name: '应用整体变换', exact: true }).click();
    expect(await pixel(page, 110, 140)).toEqual([23, 23, 23, 255]);
    const saved = await savedProject(app, page, root);expect(saved.document.annotations.map(a => a.id)).toEqual(['mask', 'path']);
    await page.getByLabel('整体缩放比例（%）', { exact: true }).fill('1000');await page.getByRole('button', { name: '应用整体变换', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('范围');
    expect((await savedProject(app, page, root)).document.annotations).toEqual(saved.document.annotations);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, join(root, 'geometry.easyshot'));
    await openProject(page);
    expect(await pixel(page, 110, 140)).toEqual([23, 23, 23, 255]);
    expect((await savedProject(app, page, root)).document.annotations).toEqual(saved.document.annotations);
  } finally { await finish(app, root); }
});
