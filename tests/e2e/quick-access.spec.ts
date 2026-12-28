import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backToLibrary, openEditorAfterCapture, openInspector, openSettings, closeSettings, setAutoQuickAccess, tapHoverRevealed, openRecognitionViewer, closeOcrViewer, startCapture } from './annotation-fixture';
import { dragRegionFraction } from './region-selection';

const args = [process.env.EASYSHOT_TEST_APP ?? '.'];
async function fixture(app: ElectronApplication, page: Page, root: string) {
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 240;
    const ctx = c.getContext('2d')!; ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 400, 240);
    return c.toDataURL();
  });
  const path = join(root, 'fixture.png'); await writeFile(path, Buffer.from(png.split(',')[1], 'base64'));
  await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage, dialog, screen }, { png, path }) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    desktopCapturer.getSources = async options => {
      const displays = screen.getAllDisplays(), targets = options.thumbnailSize?.width === 320 ? displays.slice(0, 1) : displays;
      return targets.map((display, i) => ({
        id: `screen:quick:${i}`, name: 'Quick fixture', display_id: String(display.id),
        appIcon: null, thumbnail: nativeImage.createFromDataURL(png),
      }));
    };
  }, { png, path });
  return png;
}
async function capture(page: Page) {
  await startCapture(page, '新建截图');
  await page.getByTestId('capture-source').filter({ hasText: 'Quick fixture' }).click();
}
async function shot(page: Page) {
  await capture(page);
  await expect(page.getByLabel('截图编辑画布')).toBeVisible();
}
async function toolWindow(app: ElectronApplication, tool: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const match = app.windows().find(candidate => candidate.url().includes(`tool=${tool}`));
    if (match) return match;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`工具窗口 ${tool} 未出现`);
}
async function close(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await app.close(); await rm(root, { recursive: true, force: true });
}

test('Quick Access is on by default, persists explicit choices and only auto-adds new capture results', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-default-'));
  let app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    let page = await app.firstWindow(); const png = await fixture(app, page, root);
    // This is the scenario that follows a capture into the editor; a fresh install now routes the
    // capture into the corner panel, so the preference starts checked instead of being turned on here.
    await openEditorAfterCapture(page);
    const settings = await openSettings(page, 'floating');
    await expect(settings.getByRole('checkbox', { name: '自动显示截图快捷浮窗' })).toBeChecked();
    await closeSettings(settings);
    const opened = app.waitForEvent('window'); await shot(page); const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    expect(await quick.evaluate(() => window.easyshot.toolWindowData())).toMatchObject({
      ok: true, value: { quick: [{ name: 'Quick fixture', origin: 'original' }] },
    });
    expect((await quick.evaluate(() => window.easyshot.history())).ok).toBe(false);
    expect((await page.evaluate(() => window.easyshot.quickAccessAction('clear'))).ok).toBe(false);
    // The editor hides the rail that imports an image, so the library is shown first.
    await backToLibrary(page);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.locator('.editor')).toBeVisible();
    // An import resolves asynchronously into a document, and a document is what hides the history list, so
    // the editor has to appear before the library is shown again for the next card.
    await backToLibrary(page);
    await page.getByRole('button', { name: '打开 Quick fixture', exact: true }).click();
    await expect(page.locator('.editor')).toBeVisible();
    // Opening existing work adds no card: only a new capture result reaches the panel.
    await expect(quick.getByRole('article')).toHaveCount(1);
    // A second capture reuses the existing floating window instead of opening another one.
    await shot(page);
    await expect(quick.getByRole('article')).toHaveCount(2);
    expect(app.windows()).toContain(quick);
    // A plain retained image stays in history; only a capture result reaches the panel.
    await page.evaluate(png => window.easyshot.retainImage(png, '编辑副本'), png);
    await expect(quick.getByRole('article')).toHaveCount(2);
    await page.evaluate(png => window.easyshot.retainImage(png, '长截图', true), png);
    await expect(quick.getByRole('article')).toHaveCount(3);
    await setAutoQuickAccess(page, false);
    await expect.poll(() => app.windows().length).toBe(1);
    expect((await readFile(join(root, 'quick-access/settings.json'), 'utf8'))).toContain('false');
    await setAutoQuickAccess(page, true);
    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.quickAccessEnabled(); return r.ok && r.value; })).toBe(true);
    await app.close();
    app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    const afterRestart = await openSettings(page, 'floating');
    await expect(afterRestart.getByRole('checkbox', { name: '自动显示截图快捷浮窗' })).toBeChecked();
    await closeSettings(afterRestart);
    expect(app.windows()).toHaveLength(1);
    expect((await page.evaluate(() => window.easyshot.history())).ok).toBe(true);
  } finally { await close(app, root); }
});

test('Quick Access uses flattened editor pixels for copy, save and native drag after the editor closes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-pixels-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    const opened = app.waitForEvent('window'); await capture(page); const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    await tapHoverRevealed(quick.getByRole('article').getByRole('button', { name: '编辑图片', exact: true }));
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    await page.getByRole('button', { name: '打码', exact: true }).click();
    const box = await page.getByLabel('截图编辑画布').boundingBox(); if (!box) throw new Error('Missing canvas');
    await page.mouse.move(box.x + 1, box.y + 1); await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height - 1); await page.mouse.up();
    // The layer section only exists once the property drawer, which opens collapsed, is showing.
    await openInspector(page);
    await expect(page.getByText(/^图层 · 1$/)).toBeVisible();
    await page.screenshot({ path: 'test-results/quick-access-editor.png' });
    // Sending is the editor's done action: it closes and the flattened result lands in the card.
    await page.locator('.editor-header').getByRole('button', { name: '发送图片到快捷浮窗', exact: true }).click();
    await expect(page.getByLabel('截图编辑画布')).toHaveCount(0);
    await expect(quick.getByRole('article')).toHaveCount(1);
    expect(await quick.evaluate(() => window.easyshot.toolWindowData())).toMatchObject({
      ok: true, value: { quick: [{ origin: 'rendered' }] },
    });
    await quick.screenshot({ path: 'test-results/quick-access-floating.png' });
    const entry = quick.getByRole('article');
    await tapHoverRevealed(entry.getByRole('button', { name: '复制图片', exact: true }));
    await expect(entry.locator('.quick-card-copied')).toBeVisible();
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      return [...image.crop({ x: 200, y: 120, width: 1, height: 1 }).toBitmap().subarray(0, 4)];
    })).toEqual([23, 23, 23, 255]);
    const saved = join(root, 'flattened.png');
    await app.evaluate(({ dialog }, saved) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved }); }, saved);
    await tapHoverRevealed(entry.getByRole('button', { name: '保存 PNG', exact: true }));
    await expect.poll(async () => (await readFile(saved).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.webContents;
      contents.startDrag = item => {
        // Only the OS boundary is replaced; read the real staged file independently.
        contents.executeJavaScript(`window.__dragFile = ${JSON.stringify(item.file)}`);
      };
    });
    await entry.getByRole('img').dispatchEvent('dragstart');
    await expect.poll(() => quick.evaluate(() => Reflect.get(window, '__dragFile'))).toBeTruthy();
    const dragPath: string = await quick.evaluate(() => Reflect.get(window, '__dragFile'));
    expect(dragPath.startsWith(join(root, 'quick-access/drag/'))).toBe(true);
    expect(await readFile(dragPath)).toEqual(await readFile(saved));
    const rejected = await quick.evaluate(() => window.easyshot.quickAccessAction('drag', '../../outside'));
    expect(rejected.ok).toBe(false);
    // Reopening from the card brings the flattened pixels back into the editor.
    await tapHoverRevealed(entry.getByRole('button', { name: '编辑图片', exact: true }));
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    await tapHoverRevealed(entry.getByRole('button', { name: '移出', exact: true }));
    await expect.poll(() => app.windows().length).toBe(1);
    expect(await readFile(dragPath)).toEqual(await readFile(saved));
    // Reopening a flattened card retains the copy it brought back; dismissing the card deletes neither.
    expect((await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; }))).toBe(2);
  } finally { await close(app, root); }
});

test('Quick Access bounds its stack, hides during capture, pins and clears without deleting history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-stack-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); const png = await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    const opened = app.waitForEvent('window'); await capture(page); const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    for (let i = 0; i < 6; i++) {
      const r = await page.evaluate(({ png, i }) => window.easyshot.retainImage(png, `长图 ${i}`, true), { png, i });
      expect(r.ok).toBe(true);
    }
    await expect(quick.getByRole('article')).toHaveCount(5);
    await expect(quick.getByRole('article').first()).toHaveAccessibleName('长图 5');
    await expect(quick.getByRole('article').last()).toHaveAccessibleName('长图 1');
    await app.evaluate(({ BrowserWindow, desktopCapturer }, png) => {
      const original = desktopCapturer.getSources;
      desktopCapturer.getSources = async options => {
        if (options.thumbnailSize?.width !== 320) {
          if (BrowserWindow.getAllWindows().some(w => w.getTitle() === 'EasyShot 快捷浮窗' && w.isVisible())) throw new Error('Quick Access leaked into capture');
        }
        return original(options);
      };
    }, png);
    await capture(page);
    await expect(quick.getByRole('article').first()).toHaveAccessibleName('Quick fixture');
    await tapHoverRevealed(quick.getByRole('article').first().getByRole('button', { name: '置顶贴图', exact: true }));
    const pin = await toolWindow(app, 'pin');
    await expect(pin.getByRole('img', { name: '置顶截图' })).toBeVisible();
    await quick.getByRole('button', { name: '清空快捷浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(2);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(8);
    expect((await readdir(join(root, 'quick-access/drag'))).length).toBeLessThanOrEqual(128);
  } finally { await close(app, root); }
});

test('Quick Access reports staging and native drag errors without losing a successful capture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-errors-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    // The alert this scenario reads is the editor's, so the capture has to land there.
    await openEditorAfterCapture(page);
    await setAutoQuickAccess(page, true);
    const drag = join(root, 'quick-access/drag');
    await rm(drag, { recursive: true }); await writeFile(drag, 'blocked fixture');
    await shot(page);
    await expect(page.getByRole('alert')).toContainText('截图已保留，但快捷浮窗失败');
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(1);
    await rm(drag); // Restore this test's own private staging directory.
    const opened = app.waitForEvent('window');
    await page.locator('.editor-header').getByRole('button', { name: '发送图片到快捷浮窗', exact: true }).click();
    const quick = await opened;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.webContents.startDrag = () => { throw new Error('native drag unavailable'); };
    });
    await quick.getByRole('img').dispatchEvent('dragstart');
    await expect(quick.getByRole('alert')).toContainText('native drag unavailable');
    await tapHoverRevealed(quick.getByRole('button', { name: '复制图片', exact: true }));
    await expect(quick.locator('.quick-card-copied')).toBeVisible();
  } finally { await close(app, root); }
});

test('Quick Access excludes temporary frames and recognition regions but includes completed region screenshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-region-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    expect((await page.evaluate(() => window.easyshot.captureFrame('screen:quick:0'))).ok).toBe(true);
    expect(app.windows()).toHaveLength(1);
    const region = app.waitForEvent('window');
    await page.evaluate(() => { Reflect.set(window, '__regionResult', window.easyshot.captureRecognitionRegion('ocr')); });
    const overlay = await region;
    await dragRegionFraction(overlay, 0.25, 0.25, 0.5, 0.5);
    expect((await page.evaluate(() => Reflect.get(window, '__regionResult'))).ok).toBe(true);
    await openRecognitionViewer(app);
    await closeOcrViewer(app);
    expect(app.windows()).toHaveLength(1);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(0);
    const nextRegion = app.waitForEvent('window');
    await startCapture(page, '框选截图');
    const selector = await nextRegion;
    // The region overlay closes as the capture is retained and the panel opens afterwards, so skip
    // the overlay event and wait for the tool URL directly instead of polling app.windows(), which
    // can miss a short-lived panel on a busy machine.
    const opened = app.waitForEvent('window', { predicate: window => window.url().includes('tool=quick') });
    await dragRegionFraction(selector, 0.25, 0.25, 0.5, 0.5);
    const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    await expect(quick.getByRole('article', { name: /区域截图/ })).toBeVisible();
    await expect(page.getByLabel('截图编辑画布')).not.toBeVisible();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(1);
    await tapHoverRevealed(quick.getByRole('button', { name: '编辑图片', exact: true }));
    await expect(page.getByLabel('截图编辑画布')).toBeVisible();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); return r.ok && r.value.length; })).toBe(1);
  } finally { await close(app, root); }
});

test('a new panel is born on the primary display, whatever display the capture came from', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-home-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    // The primary display is reported as a small desktop in the corner, so the panel's placement says
    // which display it was measured against. Following the capture's screen is off by default, which
    // is what keeps a screenshot of a second monitor from opening the panel out of reach.
    await app.evaluate(({ screen }) => {
      const display = screen.getAllDisplays()[0];
      screen.getPrimaryDisplay = () => ({
        ...display, bounds: { x: 0, y: 0, width: 640, height: 480 }, workArea: { x: 0, y: 0, width: 640, height: 440 }, size: { width: 640, height: 480 },
      });
    });
    const opened = app.waitForEvent('window'); await capture(page); const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds());
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(640);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(442);
    await quick.screenshot({ path: info.outputPath('quick-access-primary-home.png') });
  } finally { await close(app, root); }
});

test('Quick Access copies a clicked card, confirms it on the card, and persists screen following', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-click-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    const opened = app.waitForEvent('window'); await capture(page); const quick = await opened;
    const entry = quick.getByRole('article');
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAccessibleName('Quick fixture');

    const settings = await openSettings(page, 'floating');
    const follow = settings.getByRole('checkbox', { name: '跟随截图所在屏幕', exact: true });
    const overFullScreen = settings.getByRole('checkbox', { name: '在全屏应用上方显示', exact: true });
    // The panel now waits on the primary display, so following a capture is an opt-in.
    await expect(follow).not.toBeChecked(); await expect(overFullScreen).toBeChecked();
    await app.evaluate(({ BrowserWindow }) => {
      const quickWindow = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!;
      const calls: { visible: boolean; visibleOnFullScreen?: boolean }[] = [];
      Reflect.set(quickWindow, '__spacesCalls', calls);
      const original = quickWindow.setVisibleOnAllWorkspaces.bind(quickWindow);
      Object.defineProperty(quickWindow, 'setVisibleOnAllWorkspaces', { value: (visible: boolean, options?: Electron.VisibleOnAllWorkspacesOptions) => {
        calls.push({ visible, visibleOnFullScreen: options?.visibleOnFullScreen });
        return original(visible, options);
      } });
    });
    await follow.check(); await overFullScreen.uncheck();
    await page.screenshot({ path: info.outputPath('quick-access-follow-settings.png') });
    await settings.getByRole('button', { name: '保存快捷浮窗偏好', exact: true }).click();
    await expect(settings.getByRole('status').filter({ hasText: '已保存快捷浮窗偏好' })).toBeVisible();
    expect(await page.evaluate(() => window.easyshot.quickAccessPreferences())).toMatchObject({
      ok: true, value: { panelDisplay: 'follow-capture', showOverFullScreen: false },
    });
    expect(await app.evaluate(({ BrowserWindow }) => {
      const quickWindow = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!;
      return Reflect.get(quickWindow, '__spacesCalls');
    })).toEqual([{ visible: true, visibleOnFullScreen: false }]);
    await closeSettings(settings);

    // Clicking the card copies, but the card's own copy pill now sits across its middle, so the click
    // is placed on the thumbnail corner the pill cannot cover.
    await entry.getByRole('img').click({ position: { x: 4, y: 4 } });
    await expect(quick.getByText('已复制', { exact: true })).toBeVisible();
    await quick.waitForTimeout(240);
    await quick.screenshot({ path: info.outputPath('quick-access-copied.png') });
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const items = await clipboard.read(), blob = await items[0].getType('image/png');
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      return [...image.crop({ x: 20, y: 20, width: 1, height: 1 }).toBitmap().subarray(0, 4)];
    })).toEqual([0, 0, 255, 255]);
    await expect(quick.getByText('已复制', { exact: true })).toHaveCount(0, { timeout: 3000 });

    await entry.focus();
    await quick.keyboard.press('Enter');
    await expect(quick.getByText('已复制', { exact: true })).toBeVisible();
  } finally { await close(app, root); }
});

test('Quick Access flies a capture from its rect into the new card and the setting turns that off', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-flight-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); const png = await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    const opened = app.waitForEvent('window');
    await page.evaluate(async png => {
      const image = await window.easyshot.retainImage(png, 'Flight base');
      if (!image.ok) throw new Error(image.error);
      const sent = await window.easyshot.sendQuickAccess(png, 'Flight base', image.value.id);
      if (!sent.ok) throw new Error(sent.error);
    }, png);
    const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    await quick.evaluate(() => {
      const observations: { value: string | null; visibility: string }[] = [];
      Reflect.set(window, '__flightObservations', observations);
      new MutationObserver(() => {
        for (const media of document.querySelectorAll<HTMLElement>('.quick-card-media')) {
          if (media.getAttribute('data-flying') !== 'true') continue;
          const image = media.querySelector('img');
          observations.push({ value: media.getAttribute('data-flying'), visibility: image ? getComputedStyle(image).visibility : '' });
          break;
        }
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-flying'] });
    });
    const flights: string[] = [];
    app.on('window', window => { void window.title().then(title => { if (title === 'EasyShot 飞入动画') flights.push(title); }).catch(() => undefined); });
    const flying = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.getTitle() === 'EasyShot 飞入动画'));

    await capture(page);
    await expect(quick.getByRole('article')).toHaveCount(2);
    await expect.poll(flying, { timeout: 3000, intervals: [40] }).toBe(true);
    await expect.poll(() => quick.evaluate(() => {
      const observations = Reflect.get(window, '__flightObservations') as { visibility: string }[] | undefined;
      return observations?.some(item => item.visibility === 'hidden') === true;
    }), { timeout: 3000, intervals: [40] }).toBe(true);
    const frame = await app.evaluate(async ({ BrowserWindow }) => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const window = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 飞入动画');
        if (!window || window.webContents.isDestroyed()) break;
        if (!window.isVisible() || window.webContents.isLoading()) { await new Promise(resolve => setTimeout(resolve, 20)); continue; }
        try { return (await window.webContents.capturePage()).toPNG().toString('base64'); }
        catch { await new Promise(resolve => setTimeout(resolve, 20)); }
      }
      return '';
    });
    expect(frame.length).toBeGreaterThan(0);
    await writeFile(info.outputPath('quick-access-flight.png'), Buffer.from(frame, 'base64'));
    await expect.poll(flying, { timeout: 3000 }).toBe(false);
    await expect(quick.getByRole('article').first().getByRole('img')).toBeVisible();
    expect(await quick.evaluate(() => {
      const observations = Reflect.get(window, '__flightObservations') as { value: string; visibility: string }[];
      return observations.length > 0 && observations.every(item => item.value === 'true' && item.visibility === 'hidden');
    })).toBe(true);

    const settings = await openSettings(page, 'floating');
    const toggle = settings.getByRole('checkbox', { name: '飞入动画', exact: true });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await page.screenshot({ path: info.outputPath('quick-access-flight-settings.png') });
    await settings.getByRole('button', { name: '保存快捷浮窗偏好', exact: true }).click();
    await expect(settings.getByRole('status').filter({ hasText: '已保存快捷浮窗偏好' })).toBeVisible();
    await closeSettings(settings);
    expect(await page.evaluate(() => window.easyshot.quickAccessPreferences())).toMatchObject({ ok: true, value: { flightAnimation: false } });

    flights.length = 0;
    await capture(page);
    await expect(quick.getByRole('article')).toHaveCount(3);
    await quick.waitForTimeout(1200);
    expect(flights).toEqual([]);
    expect(await quick.locator('.quick-card-media[data-flying="true"]').count()).toBe(0);
    await expect(quick.getByRole('article').first().getByRole('img')).toBeVisible();
  } finally { await close(app, root); }
});

test('Quick Access rolls back its visible toggle when saving the preference fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-setting-error-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const dialog = await openSettings(page, 'floating');
    const toggle = dialog.getByRole('checkbox', { name: '自动显示截图快捷浮窗' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeChecked();
    // Replace the default-on settings file with a directory so the next save fails.
    await rm(join(root, 'quick-access/settings.json'));
    await mkdir(join(root, 'quick-access/settings.json'));
    await toggle.click();
    await expect(dialog.locator('.settings-error')).toBeVisible();
    await expect(toggle).toBeChecked();
    expect(await page.evaluate(async () => { const r = await window.easyshot.quickAccessEnabled(); return r.ok && r.value; })).toBe(true);
    await rm(join(root, 'quick-access/settings.json'), { recursive: true });
    await toggle.uncheck();
    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.quickAccessEnabled(); return r.ok && r.value; })).toBe(false);
    await toggle.check();
    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.quickAccessEnabled(); return r.ok && r.value; })).toBe(true);
  } finally { await close(app, root); }
});

test('resetting settings restores the enabled-by-default Quick Access switch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-reset-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const settings = await openSettings(page, 'floating');
    const toggle = settings.getByRole('checkbox', { name: '自动显示截图快捷浮窗' });
    await toggle.uncheck();
    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.quickAccessEnabled(); return r.ok && r.value; })).toBe(false);
    expect(JSON.parse(await readFile(join(root, 'quick-access/settings.json'), 'utf8')).enabled).toBe(false);
    page.on('dialog', dialog => void dialog.accept());
    await settings.getByRole('tab', { name: '关于', exact: true }).click();
    await settings.getByRole('button', { name: '恢复默认', exact: true }).click();
    await expect(settings.getByRole('status').filter({ hasText: '已恢复默认设置。' })).toBeVisible();
    await closeSettings(settings);
    expect(JSON.parse(await readFile(join(root, 'quick-access/settings.json'), 'utf8')).enabled).toBe(true);
    // The dialog only re-reads the switch on mount, so reopening it proves what a user would see.
    const reopened = await openSettings(page, 'floating');
    await expect(reopened.getByRole('checkbox', { name: '自动显示截图快捷浮窗' })).toBeChecked();
    await expect(reopened.getByRole('checkbox', { name: '自动显示录屏快捷浮窗' })).not.toBeChecked();
    await closeSettings(reopened);
  } finally { await close(app, root); }
});

test('Quick Access shows wide and tall captures in the same 180×112 card slot', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-uniform-'));
  const app = await electron.launch({ args, env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow(); await fixture(app, page, root);
    await setAutoQuickAccess(page, true);
    const opened = app.waitForEvent('window'); await capture(page); const quick = await opened;
    await expect(quick.getByRole('article')).toHaveCount(1);
    await page.evaluate(async () => {
      const paint = (width: number, height: number) => {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d')!; context.fillStyle = '#2f6fed'; context.fillRect(0, 0, width, height);
        return canvas.toDataURL();
      };
      for (const size of [{ width: 900, height: 180 }, { width: 180, height: 900 }]) {
        const name = `${size.width}×${size.height}`;
        const image = await window.easyshot.retainImage(paint(size.width, size.height), name);
        if (!image.ok) throw new Error(image.error);
        const sent = await window.easyshot.sendQuickAccess(image.value.dataUrl, name, image.value.id);
        if (!sent.ok) throw new Error(sent.error);
      }
    });
    await expect(quick.getByRole('article')).toHaveCount(3);
    await expect.poll(() => quick.evaluate(() => {
      return [...document.querySelectorAll<HTMLElement>('.quick-card-media')].every(media => media.querySelector('img')?.complete);
    })).toBe(true);
    const slots = await quick.locator('.quick-card-media').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    }));
    expect(new Set(slots.map(slot => `${slot.width}×${slot.height}`)).size).toBe(1);
    expect(slots[0].width / slots[0].height).toBeCloseTo(180 / 112, 2);
    await quick.screenshot({ path: info.outputPath('quick-access-uniform-cards.png') });
  } finally { await close(app, root); }
});
