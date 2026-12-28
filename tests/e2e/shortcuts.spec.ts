import { test, expect, _electron as electron } from '@playwright/test';
import {
  mkdtemp, readFile, writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setup, finish, openSettings, closeSettings } from './annotation-fixture';

const primary = process.platform === 'darwin' ? 'Meta' : 'Control';
// formatShortcut() renders CommandOrControl/Alt as ⌘/⌥ on macOS and Ctrl/Alt elsewhere.
const defaultOcrKeys = process.platform === 'darwin' ? ['⌘', '⌥', 'T'] : ['Ctrl', 'Alt', 'T'];

for (const input of ['callback', 'native'] as const) test(`default shortcuts execute their corresponding features through ${input} input`, async () => {
  test.skip(input === 'native' && (process.platform !== 'darwin' || process.env.EASYSHOT_NATIVE_SHORTCUTS !== '1'), 'Native input requires an interactive macOS session with Automation access');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcut-actions-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.home')).toBeVisible();
    const preferences = await page.evaluate(async () => {
      const current = await window.easyshot.shortcutPreferences();
      if (!current.ok) throw new Error(current.error);
      const cleared = await window.easyshot.setShortcutPreferences({ shortcuts: Object.fromEntries(Object.keys(current.value.shortcuts).map(action => [action, ''])) } as typeof current.value);
      if (!cleared.ok) throw new Error(cleared.error);
      return current.value;
    });
    await app.evaluate(({ globalShortcut, ipcMain, desktopCapturer, nativeImage, screen, systemPreferences }) => {
      const state = globalThis as typeof globalThis & { shortcutCallbacks: Map<string, () => void>; shortcutCalls: string[] };
      state.shortcutCallbacks = new Map(); state.shortcutCalls = [];
      const register = globalShortcut.register.bind(globalShortcut);
      globalShortcut.register = (key, callback) => {
        const registered = register(key, callback);
        if (registered) state.shortcutCallbacks.set(key, callback);
        return registered;
      };
      for (const [channel, name] of [
        ['easyshot:region-start', 'region'], ['easyshot:region-repeat', 'repeat'],
        ['easyshot:capture-fullscreen', 'fullscreen'], ['easyshot:capture-active-window', 'activeWindow'],
      ]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, recognition, _options, kind) => {
          state.shortcutCalls.push(name === 'region' && recognition === true ? kind : name);
          return { ok: true, value: null };
        });
      }
      ipcMain.removeHandler('easyshot:scroll-target');
      ipcMain.handle('easyshot:scroll-target', () => ({ ok: true, value: null }));
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const image = nativeImage.createFromBitmap(Buffer.alloc(320 * 240 * 4, 255), { width: 320, height: 240 });
      desktopCapturer.getSources = async () => [{ id: `screen:${display.id}:0`, name: 'Shortcut fixture', display_id: String(display.id), thumbnail: image, appIcon: null }];
      systemPreferences.getMediaAccessStatus = () => 'granted';
    });
    const saved = await page.evaluate(value => window.easyshot.setShortcutPreferences(value), preferences);
    expect(saved.ok).toBe(true);
    const trigger = async (action: keyof typeof preferences.shortcuts, code: number) => {
      const accelerator = preferences.shortcuts[action];
      if (input === 'native') {
        execFileSync('/usr/bin/osascript', ['-e', `tell application "System Events" to key code ${code} using {command down, ${accelerator.includes('+Shift+') ? 'shift' : 'option'} down}`], { timeout: 10000 });
      } else {
        await app.evaluate((_electron, key) => {
          const callbacks = (globalThis as typeof globalThis & { shortcutCallbacks: Map<string, () => void> }).shortcutCallbacks;
          const callback = callbacks.get(key);
          if (!callback) throw new Error(`Shortcut was not registered: ${key}`);
          callback();
        }, accelerator);
      }
    };
    const expected: string[] = [];
    for (const [action, code] of [['region', 19], ['fullscreen', 3], ['activeWindow', 1], ['repeat', 15], ['ocr', 17], ['qr', 11]] as const) {
      await trigger(action, code); expected.push(action);
      await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { shortcutCalls: string[] }).shortcutCalls)).toEqual(expected);
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await trigger('show', 18);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await trigger('recordBar', 6);
    await expect.poll(() => app.windows().some(window => window.url().includes('tool=record-bar'))).toBe(true);
    await app.windows().find(window => window.url().includes('tool=record-bar'))!.getByRole('button', { name: '关闭录制工具栏', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await trigger('pickColor', 8);
    await expect.poll(() => app.windows().some(window => window.url().includes('tool=color'))).toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=color'))!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
    await expect.poll(() => app.windows().length).toBe(1);
    await trigger('scroll', 7);
    await expect(page.getByRole('dialog', { name: '滚动截图', exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('shortcuts record pressed keys, reject duplicates, open from the menu and survive a restart', async ({}, testInfo) => {
  let { app, page, root } = await setup();
  try {
    const dialog = await openSettings(page, 'shortcuts');
    const ocr = dialog.getByRole('button', { name: '设置框选识别文字快捷键', exact: true });
    await expect(ocr.locator('kbd')).toHaveText(defaultOcrKeys);
    await expect(dialog.getByRole('button', { name: '设置录制屏幕快捷键', exact: true })).toContainText('未启用');

    await dialog.getByRole('button', { name: '设置打开 EasyShot快捷键', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '设置打开 EasyShot快捷键', exact: true })).toContainText('请按下新的组合键…');
    await page.keyboard.press(`${primary}+Shift+2`);
    await expect(dialog.getByRole('alert')).toContainText('已被「框选截图」使用');
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: '保存快捷键', exact: true })).toBeDisabled();

    await ocr.click();
    await page.keyboard.press('Shift+F9');
    await expect(ocr).toContainText('F9');
    await expect(dialog.getByRole('button', { name: '保存快捷键', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('shortcuts-draft.png') });
    await dialog.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('已保存快捷键');
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Shift+F9'))).toBe(true);
    await dialog.locator('.settings-content').evaluate(node => { node.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath('shortcuts.png') });
    await dialog.locator('.settings-content').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await page.screenshot({ path: testInfo.outputPath('shortcuts-bottom.png') });
    await closeSettings(dialog);

    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('shortcut-settings')!;
      item.click(item, menu, { triggeredByAccelerator: false });
    });
    const reopened = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole('tab', { name: '快捷键', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(reopened.getByRole('button', { name: '设置框选识别文字快捷键', exact: true })).toContainText('F9');
    await closeSettings(reopened);

    const general = await openSettings(page);
    await expect(general.getByRole('button', { name: '管理快捷键', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('shortcuts-general.png') });
    await closeSettings(general);

    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    const restarted = await openSettings(page, 'shortcuts');
    await expect(restarted.getByRole('button', { name: '设置框选识别文字快捷键', exact: true })).toContainText('F9');
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Shift+F9'))).toBe(true);
    await expect(restarted.getByRole('button', { name: '恢复默认', exact: true })).toBeEnabled();
    await restarted.getByRole('button', { name: '恢复默认', exact: true }).click();
    await expect(restarted.getByRole('button', { name: '设置框选识别文字快捷键', exact: true }).locator('kbd')).toHaveText(defaultOcrKeys);
    await restarted.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(restarted.getByRole('status')).toContainText('已保存快捷键');
    expect(await app.evaluate(({ globalShortcut }) => ({
      custom: globalShortcut.isRegistered('Shift+F9'), restored: globalShortcut.isRegistered('CommandOrControl+Alt+T'),
    }))).toEqual({ custom: false, restored: true });
    await closeSettings(restarted);
  } finally { await finish(app, root); }
});

test('a combination held by another app rejects the whole save, keeps saved bytes and recovers once released', async () => {
  const { app, page, root } = await setup();
  try {
    const path = join(root, 'shortcut-preferences.json');
    const before = await readFile(path);
    await app.evaluate(({ globalShortcut }) => {
      if (!globalShortcut.register('CommandOrControl+Shift+9', () => {})) throw new Error('Cannot reserve the fixture conflict');
    });
    const dialog = await openSettings(page, 'shortcuts');
    await dialog.getByRole('button', { name: '设置框选识别文字快捷键', exact: true }).click();
    await page.keyboard.press(`${primary}+Shift+9`);
    await expect(dialog.getByRole('button', { name: '设置框选识别文字快捷键', exact: true })).toContainText('9');
    await dialog.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('无法注册');
    expect(await readFile(path)).toEqual(before);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+2'))).toBe(true);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Alt+Z'))).toBe(true);

    await app.evaluate(({ globalShortcut }) => globalShortcut.unregister('CommandOrControl+Shift+9'));
    await dialog.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('已保存快捷键');
    expect(await readFile(path)).not.toEqual(before);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+9'))).toBe(true);
  } finally { await finish(app, root); }
});

test('the capture menu shows the live key beside each action and only commits after a successful save', async () => {
  const { app, page, root } = await setup();
  try {
    const menuKeys = () => app.evaluate(({ Menu }) => {
      const capture = Menu.getApplicationMenu()!.getMenuItemById('capture')!.submenu!;
      return Object.fromEntries(['desktop-show', 'capture-region', 'capture-fullscreen', 'capture-active-window', 'capture-scroll', 'capture-picker', 'capture-repeat',
        'recognize-ocr', 'recognize-qr', 'open-annotate', 'open-whiteboard', 'combine-images', 'pick-color', 'record-bar', 'edit-video', 'pins-toggle', 'pins-unlock', 'pins-close',
        'quick-restore', 'history', 'recording-pause', 'recording-stop']
        .map(id => [id, capture.getMenuItemById(id)!.accelerator]));
    });
    expect(await menuKeys()).toEqual({
      'desktop-show': 'CommandOrControl+Shift+1',
      'capture-region': 'CommandOrControl+Shift+2',
      'capture-fullscreen': 'CommandOrControl+Alt+F',
      'capture-active-window': 'CommandOrControl+Alt+S',
      'capture-scroll': 'CommandOrControl+Alt+X',
      'capture-picker': null,
      'capture-repeat': 'CommandOrControl+Alt+R',
      'recognize-ocr': 'CommandOrControl+Alt+T',
      'recognize-qr': 'CommandOrControl+Alt+B',
      'open-annotate': null,
      'open-whiteboard': 'CommandOrControl+Alt+W',
      'combine-images': null,
      'pick-color': 'CommandOrControl+Alt+C',
      'record-bar': 'CommandOrControl+Alt+Z',
      'edit-video': null,
      'pins-toggle': null,
      'pins-unlock': null,
      'pins-close': null,
      'quick-restore': null,
      'history': null,
      'recording-pause': null,
      'recording-stop': null,
    });

    const dialog = await openSettings(page, 'shortcuts');
    await expect(dialog.locator('.shortcut-row')).toHaveCount(25);
    await expect(dialog.locator('.shortcut-empty')).toHaveCount(12);
    const qr = dialog.getByRole('button', { name: '设置框选识别二维码快捷键', exact: true });
    await qr.click();
    await page.keyboard.press('Shift+F8');
    await dialog.getByRole('button', { name: '设置框选识别文字快捷键', exact: true }).click();
    await page.keyboard.press('Shift+F9');
    await dialog.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('已保存快捷键');
    expect((await menuKeys())['recognize-ocr']).toBe('Shift+F9');
    expect((await menuKeys())['recognize-qr']).toBe('Shift+F8');

    await app.evaluate(({ globalShortcut }) => {
      if (!globalShortcut.register('CommandOrControl+Shift+9', () => {})) throw new Error('Cannot reserve the fixture conflict');
    });
    await dialog.getByRole('button', { name: '设置滚动截图快捷键', exact: true }).click();
    await page.keyboard.press(`${primary}+Shift+9`);
    await dialog.getByRole('button', { name: '保存快捷键', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('无法注册');
    expect((await menuKeys())['capture-scroll']).toBe('CommandOrControl+Alt+X');
  } finally { await finish(app, root); }
});

test('legacy recognition shortcut choices seed the shortcut file once and leave recognition bytes untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-shortcut-migration-'));
  const recognitionPath = join(root, 'recognition-preferences.json');
  const legacy = JSON.stringify({ version: 1, preferences: { languages: ['eng', 'chi_sim'], ocrAction: 'review', qrAction: 'review', shortcuts: { ocr: 'Shift+F7', qr: 'Shift+F8' } } });
  await writeFile(recognitionPath, legacy);
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const prefs = await page.evaluate(async () => {
      const result = await window.easyshot.shortcutPreferences(); if (!result.ok) throw new Error(result.error); return result.value;
    });
    expect(prefs.shortcuts).toMatchObject({ ocr: 'Shift+F7', qr: 'Shift+F8', recordScreen: '', recordStop: 'CommandOrControl+Alt+2' });
    expect(JSON.parse(await readFile(join(root, 'shortcut-preferences.json'), 'utf8'))).toEqual({ version: 6, preferences: prefs });
    expect(await readFile(recognitionPath, 'utf8')).toBe(legacy);
    const recognition = await page.evaluate(async () => {
      const result = await window.easyshot.recognitionPreferences(); if (!result.ok) throw new Error(result.error); return result.value;
    });
    expect(recognition).toEqual({ languages: ['eng', 'chi_sim'], ocrAction: 'review', qrAction: 'review' });
    expect(await app.evaluate(({ globalShortcut }) => ['Shift+F7', 'Shift+F8'].every(key => globalShortcut.isRegistered(key)))).toBe(true);
    const dialog = await openSettings(page, 'shortcuts');
    await expect(dialog.getByRole('button', { name: '设置框选识别文字快捷键', exact: true })).toContainText('F7');
    await expect(dialog.getByRole('button', { name: '设置框选识别二维码快捷键', exact: true })).toContainText('F8');
  } finally { await finish(app, root); }
});
