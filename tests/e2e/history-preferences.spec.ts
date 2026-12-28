import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, pixel, backToLibrary, openSettings, closeSettings, startCapture } from './annotation-fixture';

const defaults = { capture: { delaySeconds: 0, aspect: 'free', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 0 } } as const;
async function openCaptureTab(page: Page) {
  return (await openSettings(page, 'capture')).getByRole('tabpanel');
}
async function settings(page: Page) {
  const panel = await openCaptureTab(page);
  await expect(panel.getByRole('button', { name: '预览并保存偏好', exact: true })).toBeEnabled();
  return panel;
}
async function closeCaptureSettings(page: Page) {
  await closeSettings(page.getByRole('dialog', { name: '设置' }));
}
async function seed(page: Page, count: number) {
  return page.evaluate(async count => {
    const c = document.createElement('canvas'); c.width = 120; c.height = 80; c.getContext('2d')!.fillRect(0, 0, 120, 80);
    const records = [];
    for (let i = 1; i <= count; i++) {
      const r = await window.easyshot.retainImage(c.toDataURL(), `History ${i}`);
      if (!r.ok) throw new Error(r.error); records.push(r.value);
    }
    return records;
  }, count);
}

test('history preference preview confirms exact immediate cleanup, preserves dirty editor/clipboard and persists capture defaults', async ({}, info) => {
  let { app, page, root } = await setup();
  try {
    await seed(page, 4);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    const canvas = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ clipboard }) => clipboard.writeText('KEEP HISTORY SETTINGS'));
    let panel = await settings(page);
    await expect(panel.getByLabel('最多保留张数', { exact: true })).toHaveValue('30');
    await expect(panel.getByLabel('保留天数', { exact: true })).toHaveValue('0');
    await panel.getByLabel('最多保留张数', { exact: true }).fill('2');
    await panel.getByLabel('默认截图延迟', { exact: true }).selectOption('3');
    await panel.getByLabel('默认截图比例', { exact: true }).selectOption('1:1');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await expect(panel.getByLabel('清理预览', { exact: true })).toContainText('将清理 2 张');
    expect((await page.evaluate(() => window.easyshot.history())).value.length).toBe(4);
    const main = await app.browserWindow(page); await main.evaluate(w => w.setContentSize(1000, 700)); await main.dispose();
    await expect(panel.getByRole('button', { name: '确认保存并清理', exact: true })).toBeInViewport();
    await panel.getByRole('button', { name: '确认保存并清理', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('已保存截图与历史偏好');
    await expect(panel.getByRole('status')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('history-preferences.png') });
    await closeCaptureSettings(page);
    expect((await page.evaluate(() => window.easyshot.history())).value.map(item => item.name)).toEqual(['History 4', 'History 3']);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(canvas);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP HISTORY SETTINGS');
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }); await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await startCapture(page, '新建截图');
    await expect(page.getByLabel('截图延迟', { exact: true })).toHaveValue('3');
    await expect(page.getByLabel('截图比例', { exact: true })).toHaveValue('1:1');
  } finally { await finish(app, root); }
});

test('closing or invalidating a cleanup preview changes neither saved policy nor history', async () => {
  const { app, page, root } = await setup();
  try {
    await seed(page, 3);
    const before = await readFile(join(root, 'captures/index.json'));
    let panel = await settings(page);
    await panel.getByLabel('最多保留张数', { exact: true }).fill('1');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await closeCaptureSettings(page);
    expect(await readFile(join(root, 'captures/index.json'))).toEqual(before);
    panel = await settings(page);
    await panel.getByLabel('最多保留张数', { exact: true }).fill('1');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await seed(page, 1);
    await panel.getByRole('button', { name: '确认保存并清理', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('预览');
    await expect(panel.getByRole('alert')).toBeFocused();
    expect(await page.evaluate(() => window.easyshot.capturePreferences())).toEqual({ ok: true, value: defaults });
    expect((await page.evaluate(() => window.easyshot.history())).value.length).toBe(4);
  } finally { await finish(app, root); }
});

test('history preference atomic disk failure preserves all records and old settings, then retry succeeds', async () => {
  const { app, page, root } = await setup();
  const directory = join(root, 'captures');
  try {
    await seed(page, 3);
    const before = await readFile(join(directory, 'index.json'));
    const panel = await settings(page);
    await panel.getByLabel('最多保留张数', { exact: true }).fill('1');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    // POSIX atomic rename only needs a writable directory, while Windows refuses to replace a read-only
    // file, so each host fails writeAtomic() the way its filesystem actually enforces.
    if (process.platform === 'win32') await chmod(join(directory, 'index.json'), 0o444); else await chmod(directory, 0o500);
    await panel.getByRole('button', { name: '确认保存并清理', exact: true }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    expect(await readFile(join(directory, 'index.json'))).toEqual(before);
    expect((await page.evaluate(() => window.easyshot.history())).value.length).toBe(3);
    if (process.platform === 'win32') await chmod(join(directory, 'index.json'), 0o666); else await chmod(directory, 0o700);
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await panel.getByRole('button', { name: '确认保存并清理', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('已保存截图与历史偏好');
    expect((await page.evaluate(() => window.easyshot.history())).value.length).toBe(1);
  } finally {
    if (process.platform === 'win32') await chmod(join(directory, 'index.json'), 0o666).catch(() => undefined);
    else await chmod(directory, 0o700);
    await finish(app, root);
  }
});

test('invalid history drafts focus errors without changing files and capture-menu preferences remain accessible', async () => {
  const { app, page, root } = await setup();
  try {
    await seed(page, 2);
    const before = await readFile(join(root, 'captures/index.json'));
    await app.evaluate(({ Menu }) => { const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('history-settings')!; item.click(item, menu, { triggeredByAccelerator: false }); });
    const panel = page.getByRole('dialog', { name: '设置' }).getByRole('tabpanel');
    await panel.getByLabel('最多保留张数', { exact: true }).fill('0');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('1 至 500');
    await expect(panel.getByRole('alert')).toBeFocused();
    expect(await readFile(join(root, 'captures/index.json'))).toEqual(before);
    await panel.getByLabel('最多保留张数', { exact: true }).fill('30');
    await panel.getByLabel('保留天数', { exact: true }).fill('-1');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('保留天数');
    expect(await readFile(join(root, 'captures/index.json'))).toEqual(before);
  } finally { await finish(app, root); }
});

test('committed default delay affects ordinary API capture but not recognition selections or scrolling frame acquisition', async () => {
  const { app, page, root } = await setup();
  try {
    const next = { capture: { delaySeconds: 3, aspect: '16:9', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 0 } } as const;
    const saved = await page.evaluate(async value => {
      const preview = await window.easyshot.previewCapturePreferences(value); if (!preview.ok) throw new Error(preview.error);
      return window.easyshot.saveCapturePreferences(value, preview.value.token);
    }, next);
    expect(saved.ok).toBe(true);
    const png = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(({ systemPreferences, desktopCapturer, nativeImage, screen }, png) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const display = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...display, bounds: { x: 0, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 1 }];
      desktopCapturer.getSources = async () => [{ id: 'screen:history:0', display_id: String(display.id), name: 'History defaults fixture', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
    }, png);
    const pending = page.evaluate(() => window.easyshot.captureRegion());
    await expect.poll(() => app.windows().length).toBe(2);
    let overlay = app.windows().find(window => window !== page)!;
    await expect(overlay.getByRole('heading', { name: '延迟截图', exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: '取消截图（Esc）', exact: true }).click();
    expect(await pending).toEqual({ ok: true, value: null });
    const recognition = page.evaluate(() => window.easyshot.captureRecognitionRegion('ocr'));
    await expect.poll(() => app.windows().length).toBe(2);
    overlay = app.windows().find(window => window !== page)!;
    await expect(overlay.locator('.region-window')).toBeVisible();
    await expect(overlay.locator('.region-bar')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => {
      const target = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('tool=region'));
      if (!target) throw new Error('Missing region overlay');
      target.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    });
    expect(await recognition).toEqual({ ok: true, value: null });
    const frame = await page.evaluate(() => window.easyshot.captureFrame('screen:history:0'));
    expect(frame.ok).toBe(true);
    expect(await app.windows()).toHaveLength(1);
    if (frame.ok) expect([frame.value.width, frame.value.height]).toEqual([400, 300]);
  } finally { await finish(app, root); }
});

test('pending physical cleanup is reported while new imports remain usable and retries do not touch imported originals', async () => {
  const { app, page, root } = await setup();
  try {
    const [record] = await seed(page, 1), path = join(root, 'captures/index.json');
    const state = JSON.parse(await readFile(path, 'utf8'));
    state.entries = []; state.pendingDeletion = [record.id];
    await writeFile(path, JSON.stringify(state));
    const pendingPath = join(root, 'captures', `${record.id}.png`); await rm(pendingPath); await mkdir(pendingPath);
    const original = join(root, 'imported-original.png'), bytes = Buffer.from(record.dataUrl.split(',')[1], 'base64');
    await writeFile(original, bytes);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, original);
    // Import lives in the sidebar the editor hides, so leave the fixture project first.
    await backToLibrary(page);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.getByTestId('image-dimensions')).toHaveText('120 × 80 px');
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const panel = await settings(page);
    await expect(panel.getByRole('alert')).toContainText('副本清理失败');
    await rm(pendingPath, { recursive: true }); await writeFile(pendingPath, bytes);
    await panel.getByRole('button', { name: '重试历史清理', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('历史副本清理已完成');
    await closeCaptureSettings(page);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    expect(await readFile(original)).toEqual(bytes);
    expect((await page.evaluate(() => window.easyshot.history())).value).toHaveLength(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('legacy history migrates on confirmation and corrupt startup history stays visible and unchanged until repaired', async () => {
  let { app, page, root } = await setup();
  try {
    const records = await seed(page, 2), path = join(root, 'captures/index.json');
    const legacy = records.slice().reverse().map(({ dataUrl: _png, ...record }) => record);
    await writeFile(path, JSON.stringify(legacy));
    let panel = await settings(page);
    await expect(panel.getByLabel('最多保留张数', { exact: true })).toHaveValue('30');
    await panel.getByRole('button', { name: '预览并保存偏好', exact: true }).click();
    await expect(panel.getByLabel('清理预览', { exact: true })).toContainText('将清理 0 张');
    await panel.getByRole('button', { name: '确认保存偏好', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('已保存截图与历史偏好');
    expect(JSON.parse(await readFile(path, 'utf8')).entries.map(item => item.id)).toEqual(legacy.map(item => item.id));
    await closeCaptureSettings(page);
    await app.close();
    const bad = '{"version":99}'; await writeFile(path, bad);
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    panel = await openCaptureTab(page);
    await expect(panel.getByRole('alert')).toContainText('历史');
    await expect(panel.getByRole('button', { name: '预览并保存偏好', exact: true })).toBeDisabled();
    expect(await readFile(path, 'utf8')).toBe(bad);
    await writeFile(path, JSON.stringify(legacy));
    await panel.getByRole('button', { name: '重新加载历史偏好', exact: true }).click();
    await expect(panel.getByRole('button', { name: '预览并保存偏好', exact: true })).toBeEnabled();
    expect((await page.evaluate(() => window.easyshot.history())).value.map(item => item.id)).toEqual(legacy.map(item => item.id));
  } finally { await finish(app, root); }
});

test('the actual minute timer expires old history and refreshes the library without changing dirty editor pixels', async () => {
  test.setTimeout(90000);
  const { app, page, root } = await setup();
  try {
    await seed(page, 2);
    expect((await page.evaluate(async () => {
      const value = { capture: { delaySeconds: 0, aspect: 'free', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 1 } } as const;
      const preview = await window.easyshot.previewCapturePreferences(value); if (!preview.ok) throw new Error(preview.error);
      return window.easyshot.saveCapturePreferences(value, preview.value.token);
    })).ok).toBe(true);
    await expect.poll(() => pixel(page, 40, 70)).toEqual([237, 91, 69, 255]);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    await expect.poll(() => pixel(page, 38, 70)).toEqual([255, 255, 255, 255]);
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await app.evaluate(() => { const original = Date.now; Date.now = () => original() + 86400000; });
    await expect.poll(async () => {
      const result = await page.evaluate(() => window.easyshot.history()); if (!result.ok) throw new Error(result.error);
      return result.value.length;
    }, { timeout: 70000, intervals: [500, 1000] }).toBe(0);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    // The count lives in the home library now that the editor has no sidebar; leave the dirty editor (its
    // discard is the navigation this spec already guards) and read the refreshed list where it is shown.
    await backToLibrary(page);
    await expect(page.getByLabel('历史结果数量', { exact: true })).toHaveText('0 / 0');
  } finally { await finish(app, root); }
});
