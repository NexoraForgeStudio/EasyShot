import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'node:path';
import { setup, finish } from './annotation-fixture';

async function createPin(app: ElectronApplication, page: Page, png?: string) {
  const source = png ?? await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
  const opened = app.waitForEvent('window');
  const result = await page.evaluate(png => window.easyshot.pinImage(png), source);
  if (!result.ok) throw new Error(result.error);
  const pin = await opened;
  await expect(pin.getByRole('img', { name: '置顶截图' })).toBeVisible();
  return { pin, source, window: await app.browserWindow(pin) };
}
async function state(app: ElectronApplication, pin: Page) {
  const window = await app.browserWindow(pin);
  return window.evaluate(w => ({ bounds: w.getBounds(), movable: w.isMovable(), resizable: w.isResizable(), topmost: w.isAlwaysOnTop(), opacity: w.getOpacity() }));
}

test('pin lock freezes native geometry capabilities and rejects zoom IPC until explicitly unlocked', async () => {
  const { app, page, root } = await setup();
  try {
    const { pin } = await createPin(app, page);
    const lock = pin.getByRole('button', { name: '锁定贴图', exact: true });
    await expect(lock).toBeVisible(); await expect(lock).toHaveAttribute('aria-pressed', 'false');
    const before = await state(app, pin);
    expect(before.movable).toBe(true); expect(before.resizable).toBe(true);
    await expect(pin.locator('.pin-drag')).toHaveCSS('-webkit-app-region', 'drag');
    await lock.click();
    const unlock = pin.getByRole('button', { name: '解锁贴图', exact: true });
    await expect(unlock).toHaveAttribute('aria-pressed', 'true');
    await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeDisabled();
    await expect(pin.locator('.pin-drag')).toHaveCSS('-webkit-app-region', 'no-drag');
    expect(await state(app, pin)).toEqual({ ...before, movable: false, resizable: false });
    for (const zoom of [0.5, 1, 1.5]) {
      const result = await pin.evaluate(value => window.easyshot.pinAction('zoom', value), zoom);
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('锁定') });
      expect(await state(app, pin)).toEqual({ ...before, movable: false, resizable: false });
    }
    expect(await pin.evaluate(() => window.easyshot.pinAction('set-lock', true))).toMatchObject({ ok: true, value: { locked: true } });
    await unlock.focus(); await pin.keyboard.press('Space');
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeEnabled();
    await expect(pin.locator('.pin-drag')).toHaveCSS('-webkit-app-region', 'drag');
    expect(await state(app, pin)).toEqual(before);
    await pin.getByLabel('贴图缩放', { exact: true }).selectOption('0.5');
    // Windows keeps a one-DIP hit-test frame around a frameless resizable window, so getBounds() reports
    // 221×195 for the size the product asked for. The content area is that computed size on both hosts,
    // and it is what macOS also reports as the window bounds.
    await expect.poll(async () => (await app.browserWindow(pin)).evaluate(w => w.getContentSize())).toEqual([220, 194]);
  } finally { await finish(app, root); }
});

test('locked pins still copy and save exact flattened pixels, report save failure with retry, and edit back without unlocking', async () => {
  const { app, page, root } = await setup(false, true);
  try {
    const { pin, source } = await createPin(app, page);
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toBeEnabled();
    await pin.getByRole('button', { name: '取消置顶', exact: true }).click();
    await expect(pin.getByRole('button', { name: '启用置顶', exact: true })).toBeVisible();
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.5');
    await expect.poll(async () => (await state(app, pin)).opacity).toBe(0.5);
    const locked = await state(app, pin);
    expect(locked.movable).toBe(false); expect(locked.resizable).toBe(false); expect(locked.topmost).toBe(false);
    await pin.getByRole('button', { name: '复制贴图', exact: true }).click();
    await expect(pin.getByRole('status')).toContainText('已复制');
    expect(await app.evaluate(async ({ clipboard, nativeImage }, source) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap().equals(nativeImage.createFromDataURL(source).toBitmap());
    }, source)).toBe(true);
    const badPath = join(root, 'missing-directory', 'pin.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, badPath);
    await pin.getByRole('button', { name: '保存贴图', exact: true }).click();
    await expect(pin.getByRole('alert')).toBeVisible();
    await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toBeEnabled();
    expect(await state(app, pin)).toEqual(locked);
    const path = join(root, 'locked.png');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, path);
    await pin.getByRole('button', { name: '保存贴图', exact: true }).click();
    await expect(pin.getByRole('status')).toContainText(path);
    expect(await app.evaluate(({ nativeImage }, { path, source }) => nativeImage.createFromPath(path).toBitmap().equals(nativeImage.createFromDataURL(source).toBitmap()), { path, source })).toBe(true);
    await pin.getByRole('button', { name: '编辑贴图', exact: true }).click();
    await expect(page.getByText(/^图层 · \d+$/)).toHaveCount(0);
    const edited = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    expect(await app.evaluate(({ nativeImage }, { source, edited }) => nativeImage.createFromDataURL(source).toBitmap().equals(nativeImage.createFromDataURL(edited).toBitmap()), { source, edited })).toBe(true);
    expect(await state(app, pin)).toEqual(locked);
    await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally { await finish(app, root); }
});

test('lock belongs to one pin, survives renderer reload and tray visibility changes, but not closing and creating a new pin', async () => {
  const { app, page, root } = await setup();
  try {
    const first = await createPin(app, page);
    await first.pin.getByRole('button', { name: '取消置顶', exact: true }).click();
    await first.pin.getByLabel('贴图透明度', { exact: true }).fill('0.5');
    await first.pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    const locked = await state(app, first.pin);
    const second = await createPin(app, page, first.source);
    await expect(second.pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect((await state(app, second.pin)).movable).toBe(true);
    await first.pin.reload();
    await expect(first.pin.getByRole('button', { name: '解锁贴图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(first.pin.getByRole('button', { name: '启用置顶', exact: true })).toBeVisible();
    await expect(first.pin.getByLabel('贴图透明度', { exact: true })).toHaveValue('0.5');
    await expect(first.pin.getByLabel('贴图缩放', { exact: true })).toBeDisabled();
    for (let i = 0; i < 2; i++) {
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('pins-toggle')!.click());
      expect(await first.window.evaluate(w => w.isVisible())).toBe(i === 1);
      expect(await state(app, first.pin)).toEqual(locked);
    }
    await second.pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('pins-close')!.click());
    await expect.poll(() => app.windows().length).toBe(1);
    const fresh = await createPin(app, page, first.source);
    await expect(fresh.pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect((await state(app, fresh.pin)).resizable).toBe(true);
  } finally { await finish(app, root); }
});

test('invalid lock IPC and native-setter failure preserve lock state and bounds, display an error and permit retry', async () => {
  const { app, page, root } = await setup();
  try {
    const { pin, window } = await createPin(app, page), before = await state(app, pin);
    const denied = await page.evaluate(() => window.easyshot.pinAction('set-lock', true));
    expect(denied).toMatchObject({ ok: false, error: expect.stringContaining('拒绝') });
    const invalid = await pin.evaluate(async () => {
      const values: unknown[] = [undefined, null, 0, 1, 'true', [], {}];
      return Promise.all(values.map(value => Reflect.apply(window.easyshot.pinAction, window.easyshot, ['set-lock', value])));
    });
    expect(invalid.every(result => !result.ok && result.error.includes('布尔'))).toBe(true);
    expect(await state(app, pin)).toEqual(before);
    const restore = await window.evaluateHandle(w => {
      const original = w.setMovable;
      w.setMovable = function(value) {
        if (!value) throw new Error('Injected native movement failure');
        original.call(this, value);
      };
      return () => { w.setMovable = original; };
    });
    try {
      await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
      await expect(pin.getByRole('alert')).toContainText('Injected native movement failure');
      expect(await state(app, pin)).toEqual(before);
      await expect(pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
      await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeEnabled();
    } finally { await restore.evaluate(restore => restore()); await restore.dispose(); }
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect((await state(app, pin)).resizable).toBe(false);
    const locked = await state(app, pin);
    const restoreUnlock = await window.evaluateHandle(w => {
      const original = w.setMovable;
      w.setMovable = function(value) {
        if (value) throw new Error('Injected native unlock failure');
        original.call(this, value);
      };
      return () => { w.setMovable = original; };
    });
    try {
      await pin.getByRole('button', { name: '解锁贴图', exact: true }).click();
      await expect(pin.getByRole('alert')).toContainText('Injected native unlock failure');
      expect(await state(app, pin)).toEqual(locked);
      await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toBeEnabled();
      await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeDisabled();
    } finally { await restoreUnlock.evaluate(restore => restore()); await restoreUnlock.dispose(); }
    await pin.getByRole('button', { name: '解锁贴图', exact: true }).click();
    await expect(pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect(await state(app, pin)).toEqual(before);
  } finally { await finish(app, root); }
});

test('locked pin at minimum opacity becomes click-through and the tray unlock restores control', async () => {
  const { app, page, root } = await setup();
  try {
    const { pin, window } = await createPin(app, page);
    await window.evaluate(w => {
      const calls: { ignore: boolean; forward: boolean }[] = [];
      Reflect.set(globalThis, '__pinIgnore', calls);
      const original = w.setIgnoreMouseEvents.bind(w);
      w.setIgnoreMouseEvents = (ignore: boolean, options?: { forward?: boolean }) => {
        calls.push({ ignore, forward: options?.forward === true });
        return original(ignore, options);
      };
    });
    const last = () => app.evaluate(() => Reflect.get(globalThis, '__pinIgnore').at(-1));
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await expect(pin.getByRole('button', { name: '解锁贴图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.3');
    await expect.poll(last).toEqual({ ignore: false, forward: false });
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.25');
    await expect.poll(last).toEqual({ ignore: true, forward: true });
    await expect(pin.getByRole('status')).toContainText('鼠标已可穿透贴图');
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.getMenuItemById('pins-unlock')!;
      if (!item.enabled) throw new Error('Unlock menu item is disabled');
      item.click();
    });
    await expect(pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(last).toEqual({ ignore: false, forward: false });
    await expect(pin.getByRole('status')).toHaveCount(0);
    expect(await state(app, pin)).toMatchObject({ movable: true, resizable: true, opacity: 0.25 });
    await pin.getByRole('button', { name: '复制贴图', exact: true }).click();
    await expect(pin.getByRole('status')).toContainText('已复制');
  } finally { await finish(app, root); }
});

test('minimum-opacity locked pin reveals from the toolbar on hover and returns to click-through when the pointer leaves', async () => {
  const { app, page, root } = await setup();
  try {
    const { pin, window } = await createPin(app, page);
    await window.evaluate(w => {
      const calls: { ignore: boolean; forward: boolean }[] = [];
      Reflect.set(globalThis, '__pinIgnore', calls);
      const original = w.setIgnoreMouseEvents.bind(w);
      w.setIgnoreMouseEvents = (ignore: boolean, options?: { forward?: boolean }) => {
        calls.push({ ignore, forward: options?.forward === true });
        return original(ignore, options);
      };
    });
    const last = () => app.evaluate(() => Reflect.get(globalThis, '__pinIgnore').at(-1));
    const opacity = async () => (await state(app, pin)).opacity;
    const copy = pin.getByRole('button', { name: '复制贴图', exact: true });
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.3');
    await expect.poll(last).toEqual({ ignore: false, forward: false });
    await copy.hover();
    await expect.poll(opacity).toBe(0.3);
    expect(await last()).toEqual({ ignore: false, forward: false });
    await pin.getByLabel('贴图透明度', { exact: true }).fill('0.25');
    await expect.poll(last).toEqual({ ignore: true, forward: true });
    await copy.hover();
    await expect.poll(opacity).toBe(1);
    await expect.poll(last).toEqual({ ignore: false, forward: false });
    await expect(pin.getByRole('status')).toContainText('移开鼠标后恢复穿透');
    await copy.click();
    await expect(pin.getByRole('status')).toContainText('已复制');
    await pin.locator('.pin-image').hover();
    await expect.poll(opacity).toBe(0.25);
    await expect.poll(last).toEqual({ ignore: true, forward: true });
    await expect(pin.getByRole('status')).toContainText('已复制');
    await copy.hover();
    await expect.poll(opacity).toBe(1);
    await pin.locator('.pin-image').hover();
    await expect.poll(opacity).toBe(0.25);
    await copy.hover();
    await expect.poll(opacity).toBe(1);
    const togglePins = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('pins-toggle')!.click());
    await togglePins();
    await expect.poll(opacity).toBe(0.25);
    await expect.poll(last).toEqual({ ignore: true, forward: true });
    await togglePins();
    expect(await pin.evaluate(() => Reflect.apply(window.easyshot.pinAction, window.easyshot, ['reveal', 'yes']))).toMatchObject({ ok: false, error: expect.stringContaining('布尔') });
  } finally { await finish(app, root); }
});

test('minimum-sized locked pin keeps every non-geometric control reachable, unlocks by keyboard and can always close', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const { pin, window, source } = await createPin(app, page);
    await window.evaluate(w => w.setSize(220, 130));
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    const unlock = pin.getByRole('button', { name: '解锁贴图', exact: true });
    await expect(unlock).toBeEnabled();
    for (const name of ['解锁贴图', '取消置顶', '复制贴图', '保存贴图', '编辑贴图', '关闭贴图']) {
      const button = pin.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 }); await expect(button).toBeEnabled();
    }
    await expect(pin.getByLabel('贴图透明度', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(pin.getByLabel('贴图透明度', { exact: true })).toBeEnabled();
    await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(pin.getByLabel('贴图缩放', { exact: true })).toBeDisabled();
    await pin.screenshot({ path: info.outputPath('locked-pin-minimum.png') });
    await unlock.focus(); await pin.keyboard.press('Space');
    await expect(pin.getByRole('button', { name: '锁定贴图', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await pin.getByRole('button', { name: '关闭贴图', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    const fresh = await createPin(app, page, source);
    await fresh.pin.getByRole('button', { name: '锁定贴图', exact: true }).click();
    await expect(fresh.pin.getByRole('button', { name: '解锁贴图', exact: true })).toBeEnabled();
    await fresh.pin.keyboard.down('Escape');
    await expect.poll(() => app.windows().length).toBe(1);
  } finally { await finish(app, root); }
});
