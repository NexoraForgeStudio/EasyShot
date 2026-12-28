import { test, expect } from '@playwright/test';
import type { Dialog } from '@playwright/test';
import { setup, finish } from './annotation-fixture';

async function stubCaptures(app: Awaited<ReturnType<typeof setup>>['app']) {
  await app.evaluate(({ ipcMain }) => {
    Reflect.set(globalThis, '__draftCaptureCalls', []);
    for (const channel of ['region-start', 'region-repeat', 'capture-fullscreen', 'capture-active-window']) {
      ipcMain.removeHandler(`easyshot:${channel}`);
      ipcMain.handle(`easyshot:${channel}`, () => {
        Reflect.get(globalThis, '__draftCaptureCalls').push(channel);
        return { ok: true, value: null };
      });
    }
  });
}

test('accepting discard clears the old editor even when capture is cancelled and does not prompt again', async () => {
  const { app, page, root } = await setup();
  try {
    await stubCaptures(app);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await expect(page.locator('.editor-unsaved-chip')).toBeVisible();
    await page.evaluate(async () => {
      const result = await window.easyshot.appPreferences();
      if (!result.ok) throw new Error(result.error);
      const saved = await window.easyshot.setAppPreferences({
        ...result.value, afterCapture: { ...result.value.afterCapture, openEditor: false },
      });
      if (!saved.ok) throw new Error(saved.error);
    });
    let confirmations = 0;
    const acceptDiscard = (dialog: Dialog) => { confirmations++; void dialog.accept().catch(() => {}); };
    page.on('dialog', acceptDiscard);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('capture-region')!.click());
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, '__draftCaptureCalls'))).toEqual(['region-start']);
    await expect(page.locator('.editor')).toHaveCount(0);
    await expect(page.locator('.home')).toBeVisible();
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('capture-region')!.click());
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, '__draftCaptureCalls'))).toEqual(['region-start', 'region-start']);
    expect(confirmations).toBe(1);
    page.off('dialog', acceptDiscard);
  } finally { await finish(app, root); }
});

test('declining discard keeps the draft and never starts capture', async () => {
  const { app, page, root } = await setup();
  try {
    await stubCaptures(app);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await expect(page.locator('.editor-unsaved-chip')).toBeVisible();
    const before = await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    const confirmation = page.waitForEvent('dialog');
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('capture-region')!.click());
    await (await confirmation).dismiss();
    await expect(page.locator('.editor-unsaved-chip')).toBeVisible();
    expect(await page.getByLabel('截图编辑画布').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
    expect(await app.evaluate(() => Reflect.get(globalThis, '__draftCaptureCalls'))).toEqual([]);
  } finally { await finish(app, root); }
});

test('a hidden window opens the new screenshot only after successful capture when openEditor is enabled', async () => {
  const { app, page, root, project } = await setup();
  try {
    await page.evaluate(async () => {
      const result = await window.easyshot.appPreferences();
      if (!result.ok) throw new Error(result.error);
      const saved = await window.easyshot.setAppPreferences({
        ...result.value, afterCapture: { ...result.value.afterCapture, openEditor: true },
      });
      if (!saved.ok) throw new Error(saved.error);
    });
    await app.evaluate(({ ipcMain, BrowserWindow }, source) => {
      ipcMain.removeHandler('easyshot:region-start');
      ipcMain.handle('easyshot:region-start', () => ({ ok: true, value: {
        id: 'b72af0e7-7a27-40ee-bec8-aa6576767f3a', name: 'New capture',
        dataUrl: source, width: 400, height: 300,
      } }));
      const main = BrowserWindow.getAllWindows()[0];
      main.hide();
      // Dispatch directly to isolate presentation from the shell's pre-capture reveal bug.
      main.webContents.send('easyshot:desktop-action', { type: 'region' });
    }, project.document.source);
    await expect(page.locator('.editor-name h1')).toHaveText('New capture');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await expect(page.locator('.editor-unsaved-chip')).toHaveCount(0);
  } finally { await finish(app, root); }
});

for (const [menuId, channel] of [
  ['capture-region', 'region-start'], ['capture-fullscreen', 'capture-fullscreen'],
  ['capture-active-window', 'capture-active-window'], ['capture-repeat', 'region-repeat'],
] as const) {
  test(`${menuId} does not reveal or focus a hidden editor before capture`, async () => {
    const { app, page, root } = await setup();
    try {
      await stubCaptures(app);
      await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows()[0];
        main.hide();
        Reflect.set(globalThis, '__draftWindowReveals', []);
        for (const method of ['show', 'focus', 'restore'] as const) {
          const original = main[method].bind(main);
          main[method] = () => {
            Reflect.get(globalThis, '__draftWindowReveals').push(method);
            original();
          };
        }
      });
      await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), menuId);
      await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, '__draftCaptureCalls'))).toEqual([channel]);
      expect(await app.evaluate(() => Reflect.get(globalThis, '__draftWindowReveals'))).toEqual([]);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(false);
    } finally { await finish(app, root); }
  });
}
