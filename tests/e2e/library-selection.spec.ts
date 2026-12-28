import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setup, finish, backToLibrary } from './annotation-fixture';

// The library used to show "chosen" as a faint tint on whatever held focus, so a selection was easy
// to lose track of and only one item could ever be dragged out. These specs pin the replacement: a
// checkbox on every card, a sweep that picks up a run, and the bar that acts on the ticks.

const feed = (page: Page) => page.getByLabel('本地历史列表', { exact: true });
const picks = (page: Page) => feed(page).locator('.library-pick');
const bar = (page: Page) => page.locator('.library-selection');
const picked = (page: Page) => feed(page).locator('.library-card[data-checked="true"]');

async function retain(page: Page, name: string, color = '#3366aa') {
  return page.evaluate(async ({ name, color }) => {
    const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 160;
    const context = canvas.getContext('2d')!;
    context.fillStyle = color; context.fillRect(0, 0, canvas.width, canvas.height);
    const result = await window.easyshot.retainImage(canvas.toDataURL(), name);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }, { name, color });
}

test('a tick on every card drives the selection and the action bar', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    for (const name of ['选中甲', '选中乙', '选中丙']) await retain(page, name);
    await expect(feed(page).locator('.history-item')).toHaveCount(3);
    // Every card carries its own box, so "which one is chosen" never depends on remembering a tint.
    await expect(picks(page)).toHaveCount(3);
    await expect(bar(page)).toHaveCount(0);

    await picks(page).nth(2).click();
    await expect(picks(page).nth(2)).toBeChecked();
    await expect(picked(page)).toHaveCount(1);
    await expect(bar(page)).toBeVisible();
    await expect(bar(page).locator('.library-selection-count')).toHaveText('已选 1 项');

    // Shift extends the run from the tick that was clicked last, in either direction.
    await picks(page).nth(0).click({ modifiers: ['Shift'] });
    await expect(picked(page)).toHaveCount(3);
    await expect(bar(page).locator('.library-selection-count')).toHaveText('已选 3 项');

    // A plain tick on a ticked card clears just that one.
    await picks(page).nth(1).click();
    await expect(picked(page)).toHaveCount(2);
    // Park the pointer away from the run: the resting state has to show the ticks alone, with no
    // hover or focus ring left on an unticked card.
    await page.mouse.move(4, 4);
    await page.screenshot({ path: info.outputPath('library-selection.png'), animations: 'disabled' });
    // The list view carries the same ticks, with the box moved into the row's leading gutter.
    await page.getByRole('button', { name: '列表视图', exact: true }).click();
    await expect(picked(page)).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('library-selection-list.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '图标视图', exact: true }).click();

    // ⌘/Ctrl A fills the list and Escape empties it again.
    await picks(page).first().focus();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(picked(page)).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(picked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('sweeping the empty space picks up every card it touches', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    for (const name of ['框选甲', '框选乙', '框选丙', '框选丁']) await retain(page, name);
    await expect(feed(page).locator('.history-item')).toHaveCount(4);
    const cards = feed(page).locator('.library-card');
    const grid = (await feed(page).locator('.library-grid').boundingBox())!;
    const third = (await cards.nth(2).boundingBox())!;
    const fourth = (await cards.nth(3).boundingBox())!;
    // The sweep starts on the empty grid to the right of the run, never on a card: a press on a card
    // drags that capture out, which is the other half of this feature.
    const start = { x: grid.x + grid.width - 12, y: fourth.y + 10 };
    const end = { x: third.x + 40, y: fourth.y + 40 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 60, start.y + 20, { steps: 6 });
    await expect(page.locator('.library-marquee')).toBeVisible();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.screenshot({ path: info.outputPath('library-sweep.png'), animations: 'disabled' });
    await page.mouse.up();
    await expect(picked(page)).toHaveCount(2);
    await expect(page.locator('.library-marquee')).toHaveCount(0);
    await expect(picked(page).nth(0)).toHaveAttribute('data-entry-key', /^image:/);

    // Holding ⌘ adds the sweep to what is already ticked instead of replacing it.
    await page.keyboard.down('Control');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(picked(page)).toHaveCount(2, { message: 'a repeated sweep leaves the same two cards ticked' });
  } finally { await finish(app, root); }
});

test('the bar deletes the whole run after one confirmation', async ({}, info) => {  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    for (const name of ['删除甲', '删除乙', '删除丙']) await retain(page, name);
    await expect(feed(page).locator('.history-item')).toHaveCount(3);
    page.once('dialog', dialog => void dialog.accept());
    await picks(page).nth(0).click();
    await picks(page).nth(1).click({ modifiers: ['Shift'] });
    await expect(picked(page)).toHaveCount(2);
    await bar(page).getByRole('button', { name: '删除选中项', exact: true }).click();
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '已删除 2 项' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('library-selection-deleted.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('dragging a ticked run hands the OS every file under the names the library shows', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await retain(page, '拖拽甲'); await retain(page, '拖拽乙');
    await expect(feed(page).locator('.history-item')).toHaveCount(2);
    // The native drag loop blocks until a drop target answers, which no test can provide, so the main
    // process keeps the item it was asked to drag and the assertions read that instead.
    await app.evaluate(({ BrowserWindow }) => {
      (globalThis as unknown as { dragged?: unknown }).dragged = undefined;
      BrowserWindow.getAllWindows()[0]!.webContents.startDrag = item => {
        (globalThis as unknown as { dragged?: unknown }).dragged = item;
      };
    });
    const items = await page.evaluate(async () => {
      const result = await window.easyshot.history();
      if (!result.ok) throw new Error(result.error);
      return result.value.map(item => ({ id: item.id, name: item.name }));
    });
    await page.evaluate(entries => window.easyshot.startHistoryDrag(entries), items);
    const dragged = await app.evaluate(() => {
      const item = (globalThis as unknown as { dragged?: { file: string; files: string[]; icon: unknown } }).dragged;
      return item ? { file: item.file, files: item.files, hasIcon: Boolean(item.icon) } : undefined;
    });
    expect(dragged?.hasIcon).toBe(true);
    expect(dragged?.files).toHaveLength(2);
    expect(dragged?.file).toBe(dragged?.files[0]);
    for (const file of dragged!.files) {
      expect(basename(file)).toMatch(/^拖拽[甲乙]\.png$/);
      expect(existsSync(file)).toBe(true);
      expect(dirname(file)).toContain(join('quick-access', 'drag', 'batch'));
    }
  } finally { await finish(app, root); }
});

test('a library drag cancels Chromium\'s drag before handing the gesture to Electron', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await retain(page, '拖拽甲');
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    // Stub the native call: this spec only checks which drag loop owns the gesture.
    await app.evaluate(({ BrowserWindow }) => {
      (globalThis as unknown as { dragged?: unknown }).dragged = undefined;
      BrowserWindow.getAllWindows()[0]!.webContents.startDrag = item => {
        (globalThis as unknown as { dragged?: unknown }).dragged = item;
      };
    });
    const prevented = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>('.library-card[data-entry-key]')!;
      const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      card.dispatchEvent(event);
      return event.defaultPrevented;
    });
    // Without preventDefault, macOS runs Electron's AppKit session and Chromium's own (empty) drag
    // session at once; the renderer stays inside its nested drag loop and the app looks frozen.
    expect(prevented).toBe(true);
    expect(await app.evaluate(() => Boolean((globalThis as unknown as { dragged?: unknown }).dragged))).toBe(true);
  } finally { await finish(app, root); }
});
