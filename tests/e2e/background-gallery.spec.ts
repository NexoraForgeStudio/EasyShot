import { test, expect } from '@playwright/test';
import { setup, finish } from './annotation-fixture';

test('the background gallery carries the richer wallpaper, gradient and colour sets', async ({}, info) => {
  const { app, page, root } = await setup(true, false, []);
  try {
    await page.getByRole('button', { name: '背景与留白', exact: true }).click();
    await expect(page.getByText('壁纸', { exact: true })).toBeVisible();

    const wallpapers = ['极光流线', '暖日沙丘', '蓝图网格', '星云紫夜', '落日熔金', '碧波粼粼', '森野晨雾', '午夜霓虹', '樱粉流光'];
    for (const name of wallpapers) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(page.locator('.inspector .frame-swatch-grid').first().locator('button')).toHaveCount(12);
    await expect(page.locator('.inspector .frame-plain-dot')).toHaveCount(14);

    // Each wallpaper swatch paints its own art rather than a flat colour, and no two are the same picture.
    // The second swatch grid is the wallpaper set; the first holds the gradients and the third the blur previews.
    const previews = await page.locator('.inspector .frame-swatch-grid').nth(1).locator('.frame-swatch canvas').evaluateAll(canvases => canvases.map(canvas => {
      const context = (canvas as HTMLCanvasElement).getContext('2d')!;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const tones = new Set<string>();
      for (let index = 0; index < pixels.length; index += 4 * 97) tones.add(`${pixels[index]},${pixels[index + 1]},${pixels[index + 2]}`);
      return [canvas.toDataURL(), tones.size] as const;
    }));
    expect(previews).toHaveLength(wallpapers.length);
    expect(previews.every(([, tones]) => tones > 12)).toBe(true);
    expect(new Set(previews.map(([source]) => source)).size).toBe(wallpapers.length);

    const rendered: string[] = [];
    for (const name of ['星云紫夜', '落日熔金', '碧波粼粼', '森野晨雾', '午夜霓虹', '樱粉流光']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
      rendered.push(await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL()));
    }
    expect(new Set(rendered).size).toBe(rendered.length);
    await page.screenshot({ path: info.outputPath('background-gallery.png') });
  } finally { await finish(app, root); }
});
