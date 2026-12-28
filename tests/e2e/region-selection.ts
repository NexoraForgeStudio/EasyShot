import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export async function regionToolData(overlay: Page) {
  const result = await overlay.evaluate(() => window.easyshot.toolWindowData());
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** The capture HUD keeps only the width and height in the pill; X, Y and the aspect preset sit behind Precise. */
export async function openPrecision(overlay: Page) {
  const cell = overlay.getByRole('button', { name: '精确', exact: true });
  if (await cell.getAttribute('aria-expanded') !== 'true') await cell.click();
  await expect(overlay.locator('.region-precision-panel')).toBeVisible();
}

/** Screenshot selection is a bare macOS-style drag: no card, no precision aids. */
export async function expectScreenshotOverlay(overlay: Page) {
  await expect(overlay.locator('.region-window')).toBeVisible();
  await expect(overlay.locator('.region-bar')).toHaveCount(0);
  await expect(overlay.getByLabel('显示像素放大镜', { exact: true })).toHaveCount(0);
  await expect(overlay.getByLabel('显示辅助十字线', { exact: true })).toHaveCount(0);
}

export async function dragRegion(
  overlay: Page,
  rect: { x: number; y: number; width: number; height: number },
  data?: { width: number; height: number },
) {
  const target = data ?? await regionToolData(overlay);
  const region = overlay.locator('.region-window');
  await expect(region).toBeVisible();
  const bounds = await region.boundingBox();
  if (!bounds) throw new Error('Missing region selection window');
  const x = (value: number) => bounds.x + value / target.width * bounds.width;
  const y = (value: number) => bounds.y + value / target.height * bounds.height;
  // The captured rectangle floors its origin and ceils its far edge, so dragging a
  // quarter pixel inside each edge yields the exact requested pixels without float noise.
  await overlay.mouse.move(x(rect.x + 0.25), y(rect.y + 0.25));
  await overlay.mouse.down();
  await overlay.mouse.move(x(rect.x + rect.width - 0.25), y(rect.y + rect.height - 0.25), { steps: 4 });
  await overlay.mouse.up();
}

export async function dragRegionFraction(overlay: Page, x: number, y: number, width: number, height: number) {
  const data = await regionToolData(overlay);
  await dragRegion(overlay, { x: data.width * x, y: data.height * y, width: data.width * width, height: data.height * height }, data);
}
