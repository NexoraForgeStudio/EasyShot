import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectFile } from '../../src/shared/model';
import { setup, finish, pixel, revealInfoTip, hideInfoTip } from './annotation-fixture';

async function mockOcr(app: ElectronApplication, text: string, lines: { x: number; y: number; width: number; height: number }[]) {
  await app.evaluate(({ ipcMain, nativeImage }, { text, lines }) => {
    const state = globalThis as { __autoRedactSizes?: { width: number; height: number }[] };
    state.__autoRedactSizes ??= [];
    ipcMain.removeHandler('easyshot:ocr');
    ipcMain.handle('easyshot:ocr', (_event, png: string) => {
      state.__autoRedactSizes!.push(nativeImage.createFromDataURL(png).getSize());
      return { ok: true, value: { text, confidence: 92, lines: lines.map(line => ({ ...line, confidence: 92, angle: 0 })) } };
    });
  }, { text, lines });
}

async function save(app: ElectronApplication, page: Page, path: string): Promise<ProjectFile> {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存项目');
  return JSON.parse(await readFile(path, 'utf8'));
}

test('auto-redact covers OCR-matched lines with opaque covers in one undo step and reads only the cropped image', async ({}, info) => {
  const { app, page, root } = await setup(true, false, []);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 1100));
    await mockOcr(app, 'admin@example.com\n2026-10-30 普通文字', [
      { x: 40, y: 60, width: 160, height: 20 },
      { x: 40, y: 100, width: 200, height: 20 },
    ]);
    await page.getByRole('button', { name: '打码', exact: true }).click();
    // The strip no longer carries an ⓘ trigger; the privacy copy lives in the inspector only.
    await expect(page.getByRole('button', { name: '打码隐私说明', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '自动打码敏感信息', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已自动打码 1 处敏感信息，可撤销。');
    // The frame and padding are stripped for OCR, so the 320 × 240 crop arrives at its own scale.
    expect(await app.evaluate(() => (globalThis as { __autoRedactSizes?: unknown }).__autoRedactSizes)).toEqual([{ width: 320, height: 240 }]);
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    // Document 57,77 maps to canvas 61,81: crop origin 20 leaves the content canvas, the 24 px frame adds inset.
    await expect.poll(() => pixel(page, 144, 94)).toEqual([23, 23, 23, 255]);
    expect(await pixel(page, 10, 10)).toEqual([255, 255, 255, 255]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('0 个标注');
    await expect.poll(() => pixel(page, 144, 94)).not.toEqual([23, 23, 23, 255]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    await mockOcr(app, '2026-10-30 没有敏感信息', [{ x: 10, y: 10, width: 100, height: 20 }]);
    await page.getByRole('button', { name: '自动打码敏感信息', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('未发现可自动打码的敏感信息。');
    await expect(page.getByTestId('annotation-count')).toHaveText('1 个标注');
    const stored = await save(app, page, join(root, 'auto-redact.easyshot'));
    expect(stored.document.annotations[0]).toMatchObject({ type: 'redact', redaction: 'opaque', x: 57, y: 77, width: 166, height: 26 });
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    const tip = await revealInfoTip(page, '打码隐私说明');
    await expect(tip).toContainText('实心遮盖固定最后绘制');
    await expect(tip).toContainText('敏感内容请使用实心遮盖');
    await hideInfoTip(page, '打码隐私说明');
    await page.screenshot({ path: info.outputPath('auto-redact.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});
