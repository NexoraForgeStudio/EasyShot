import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openProject, setup, finish } from './annotation-fixture';

const png = (page: import('@playwright/test').Page) => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());

test('blurred backgrounds blur the picture behind itself and save as project v18', async ({}, info) => {
  const { app, page, root, path } = await setup(false, false, []);
  try {
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#1d4ed8'; context.fillRect(0, 0, 200, 300);
      context.fillStyle = '#f59e0b'; context.fillRect(200, 0, 200, 300);
      context.fillStyle = '#ffffff'; context.fillRect(60, 90, 120, 60);
      return canvas.toDataURL();
    });
    const document = { source, width: 400, height: 300, crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [] };
    await writeFile(path, JSON.stringify({ format: 'easyshot', version: 1, name: 'Blurred', document }));
    await openProject(page);
    // The shared openBackgroundPanel helper still waits for the retired auto-balance button.
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();

    const effects = [['轻柔模糊', 'soft'], ['磨砂玻璃', 'frosted'], ['鲜艳提亮', 'vivid'], ['暗调压暗', 'dim']] as const;
    for (const [name] of effects) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();

    // Each swatch blurs the current picture with its own effect, so no two previews may match.
    const previews = await page.locator('.inspector .frame-swatch-grid').nth(2).locator('canvas')
      .evaluateAll(canvases => canvases.map(canvas => (canvas as HTMLCanvasElement).toDataURL()));
    expect(previews).toHaveLength(effects.length);
    expect(new Set(previews).size).toBe(effects.length);

    const rendered: string[] = [];
    for (const [name] of effects) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
      rendered.push(await png(page));
    }
    expect(new Set(rendered).size).toBe(effects.length);

    // Dim is the strongest effect: the padded margin darkens while the inset picture keeps its colours.
    await page.getByRole('button', { name: '暗调压暗', exact: true }).click();
    const pixels = await page.getByLabel('截图编辑画布').evaluate(canvas => {
      const context = (canvas as HTMLCanvasElement).getContext('2d')!;
      const sample = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data];
      return { margin: sample(4, 4), content: sample(34, 34), size: [canvas.width, canvas.height] };
    });
    expect(pixels.size).toEqual([448, 348]);
    expect(pixels.margin[3]).toBe(255);
    expect(pixels.margin[0]).toBeLessThan(40);
    expect(pixels.margin[1]).toBeLessThan(70);
    expect(pixels.content.slice(0, 3)).toEqual([29, 78, 216]);

    // Selecting a plain colour drops the blur instead of leaving an unusable frame behind.
    await page.getByRole('button', { name: '#30d158', exact: true }).click();
    await expect(page.getByRole('button', { name: '暗调压暗', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: '磨砂玻璃', exact: true }).click();

    const output = join(root, 'blurred.easyshot');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存项目');
    const saved = JSON.parse(await readFile(output, 'utf8'));
    expect(saved.version).toBe(18);
    expect(saved.document.frame).toMatchObject({ background: 'blurred', blur: 'frosted', padding: 24 });
    await page.screenshot({ path: info.outputPath('background-blur.png') });
  } finally { await finish(app, root); }
});
