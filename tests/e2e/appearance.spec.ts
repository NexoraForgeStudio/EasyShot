import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAppendMenu, openProject, setup, finish, drag, openSettings, closeSettings, saveImageFile } from './annotation-fixture';

async function choose(page: Page, preference: 'system' | 'light' | 'dark') {
  const dialog = await openSettings(page);
  const control = dialog.getByLabel('应用外观', { exact: true });
  await expect(control).toBeEnabled();
  await control.selectOption(preference);
  await expect(control).toHaveValue(preference);
  await expect(control).toBeEnabled();
  await closeSettings(dialog);
}
async function theme(page: Page, value: 'light' | 'dark') {
  await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  await expect(page.locator('html')).toHaveCSS('color-scheme', value);
}
async function system(app: ElectronApplication, dark: boolean) {
  // Substitute the native signal inside this owned Electron process, never the OS preference.
  await app.evaluate(({ nativeTheme }, dark) => {
    Object.defineProperty(nativeTheme, 'shouldUseDarkColors', { configurable: true, get: () => dark });
    nativeTheme.emit('updated');
  }, dark);
}
async function inspectContrast(page: Page, selectors: string[]) {
  // A theme swap repaints chrome through CSS transitions, so measuring mid-flight reads a colour that is
  // still interpolating and that no user ever settles on. Only a transition on the measured node itself or
  // on one of the ancestors that paints its backdrop can move those computed values: the countdown window
  // drives a 120 ms transform transition every 100 ms, so waiting for the whole document to go quiet never ends.
  await page.evaluate(selectors => new Promise<void>((resolve, reject) => {
    const nodes = selectors.map(selector => document.querySelector(selector));
    function drain() {
      const running = document.getAnimations().filter(animation => {
        if (!(animation instanceof CSSTransition)) return false;
        const target = (animation.effect as KeyframeEffect | null)?.target;
        if (!(target instanceof Node)) return false;
        return nodes.some(node => node !== null && target.contains(node));
      });
      if (!running.length) { resolve(); return; }
      void Promise.allSettled(running.map(animation => animation.finished)).then(results => {
        const failure = results.find(result => result.status === 'rejected' &&
          !(result.reason instanceof DOMException && result.reason.name === 'AbortError'));
        // A transition only aborts because something superseded it; any other rejection is a real breakage.
        if (failure) { reject((failure as PromiseRejectedResult).reason); return; }
        drain();
      });
    }
    drain();
  }), selectors);
  const values = await page.evaluate(selectors => {
    type Rgba = [number, number, number, number];
    function read(value: string): Rgba {
      const channels = value.match(/[\d.]+/g)!.map(Number);
      return [channels[0], channels[1], channels[2], channels.length > 3 ? channels[3] : 1];
    }
    function luminance(color: Rgba) {
      return color.slice(0, 3).map(n => n / 255)
        .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    }
    // The redesign paints chrome with translucent tints (an 8% accent over the popover surface, for
    // example), so a colour only means something composited over the stack it actually renders on —
    // reading one translucent layer as if it were opaque measures a colour nobody sees.
    function over(foreground: Rgba, background: Rgba): Rgba {
      const alpha = foreground[3];
      return [...background.slice(0, 3).map((channel, index) => channel * (1 - alpha) + foreground[index] * alpha), 1] as Rgba;
    }
    function backdrop(node: Element): Rgba {
      const layers: Rgba[] = [];
      for (let parent: Element | null = node; parent; parent = parent.parentElement) {
        const layer = read(getComputedStyle(parent).backgroundColor);
        if (!layer[3]) continue;
        layers.push(layer);
        if (layer[3] >= 1) break;
      }
      // Under a fully translucent chain the browser paints the canvas colour, which follows the theme's
      // declared colour-scheme. An opaque layer in the stack makes this floor irrelevant by definition.
      const floor: Rgba = document.documentElement.dataset.theme === 'dark' ? [0, 0, 0, 1] : [255, 255, 255, 1];
      return layers.reduceRight((bottom, layer) => over(layer, bottom), floor);
    }
    return selectors.map(selector => {
      const node = document.querySelector(selector);
      if (!node) throw new Error(`Missing contrast target: ${selector}`);
      const style = getComputedStyle(node);
      const background = backdrop(node);
      const ratio = (color: string) => {
        const foreground = read(color);
        const a = luminance(foreground[3] >= 1 ? foreground : over(foreground, background));
        const b = luminance(background);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      };
      const control = node.matches('input, select, textarea');
      return { selector, ratio: ratio(style.color),
        border: control && parseFloat(style.borderTopWidth) > 0 ? ratio(style.borderTopColor) : undefined,
        focus: control && style.outlineStyle === 'solid' ? ratio(style.outlineColor) : undefined };
    });
  }, selectors);
  for (const value of values) {
    expect(value.ratio, `${value.selector} text contrast`).toBeGreaterThanOrEqual(4.5);
    if (value.border !== undefined) expect(value.border, `${value.selector} control border`).toBeGreaterThanOrEqual(3);
    if (value.focus !== undefined) expect(value.focus, `${value.selector} focus ring`).toBeGreaterThanOrEqual(3);
  }
}

test('system appearance is the unwritten default, explicit choices ignore system signals and survive a real restart', async ({}, info) => {
  const fixture = await setup(); let app = fixture.app; let page = fixture.page;
  const { root } = fixture;
  try {
    const first = await openSettings(page);
    await expect(first.getByLabel('应用外观', { exact: true })).toHaveValue('system');
    await closeSettings(first);
    expect((await readdir(root)).includes('appearance.json')).toBe(false);
    await system(app, false); await theme(page, 'light');
    await choose(page, 'dark'); await theme(page, 'dark');
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
    await system(app, false); await theme(page, 'dark');
    await choose(page, 'light'); await theme(page, 'light');
    await system(app, true); await theme(page, 'light');
    await choose(page, 'system'); await theme(page, 'dark');
    await system(app, false); await theme(page, 'light');
    const concurrent = await page.evaluate(() => Promise.all([window.easyshot.setAppearance('dark'), window.easyshot.setAppearance('light')]));
    expect(concurrent).toMatchObject([{ ok: true, value: { preference: 'dark' } }, { ok: true, value: { preference: 'light' } }]);
    await theme(page, 'light');
    expect(JSON.parse(await readFile(join(root, 'appearance.json'), 'utf8'))).toEqual({ version: 1, preference: 'light' });
    await choose(page, 'dark'); await theme(page, 'dark');
    expect(JSON.parse(await readFile(join(root, 'appearance.json'), 'utf8'))).toEqual({ version: 1, preference: 'dark' });
    await app.close();
    app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await theme(page, 'dark');
    const restored = await openSettings(page);
    await expect(restored.getByLabel('应用外观', { exact: true })).toHaveValue('dark');
    await closeSettings(restored);
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
    await page.screenshot({ path: info.outputPath('appearance-restored-dark.png') });
  } finally { await finish(app, root); }
});

test('appearance is independent of image pixels, export and undo, with readable controls at the minimum window size', async ({}, info) => {
  const { app, page, root, path, project } = await setup(true);
  try {
    const first = await openSettings(page);
    await expect(first.getByLabel('应用外观', { exact: true })).toHaveValue('system');
    await closeSettings(first);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    const original = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d', { willReadFrequently: true })!, pixels = context.createImageData(400, 300);
      for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) pixels.data.set([x % 256, y % 256, (x + y) % 256, [0, 127, 255][(x + y) % 3]], (y * 400 + x) * 4);
      context.putImageData(pixels, 0, 0); return canvas.toDataURL();
    });
    await writeFile(path, JSON.stringify({ ...project, document: { ...project.document, source, frame: { ...project.document.frame, background: 'transparent' } } }));
    await openProject(page);
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).not.toBe(original);
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const checkerboard = await page.locator('.canvas-surface').evaluate(e => getComputedStyle(e).backgroundImage);
    const undo = await page.getByRole('button', { name: /撤销/ }).isEnabled();
    for (const value of ['light', 'dark'] as const) {
      const dialog = await openSettings(page);
      const control = dialog.getByLabel('应用外观', { exact: true });
      await expect(control).toBeEnabled();
      await control.selectOption(value);
      await expect(control).toHaveValue(value);
      await expect(control).toBeEnabled();
      await theme(page, value);
      // The redesign deleted the sidebar that carried the .brand wordmark, so the header's own chrome —
      // the back arrow and the tool row — is what a themed editor still shows at minimum size.
      await inspectContrast(page, ['.editor-back', '.editor-header .tool', '.editor-name h1', '.editor-name p', '.toolbar-action-btn', '.appearance-controls label', '.appearance-controls select', '.settings-tabs button', '.settings-main h2']);
      await control.focus();
      await expect(control).toHaveCSS('outline-style', 'solid');
      await inspectContrast(page, ['.appearance-controls select']);
      const box = await control.boundingBox();
      const height = await page.evaluate(() => window.innerHeight);
      expect(box && box.y >= 0 && box.y + box.height <= height).toBe(true);
      await closeSettings(dialog);
      expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
      await expect(page.locator('.canvas-surface')).toHaveCSS('background-image', checkerboard);
      expect(await page.getByRole('button', { name: /撤销/ }).isEnabled()).toBe(undo);
      await expect(page.getByText(/^图层 · 5$/)).toBeVisible();
      const output = join(root, `${value}.png`);
      await app.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, output);
      await saveImageFile(page);
      await expect(page.getByRole('status')).toContainText('已保存');
      expect(await app.evaluate(async ({ nativeImage }, { output, before }) => {
        const bytes = await process.getBuiltinModule('fs/promises').readFile(output);
        return nativeImage.createFromBuffer(bytes).toBitmap().equals(nativeImage.createFromDataURL(before).toBitmap());
      }, { output, before })).toBe(true);
      await page.screenshot({ path: info.outputPath(`appearance-editor-${value}.png`) });
    }
  } finally { await finish(app, root); }
});

test('all seven owned tool shells inherit and synchronize appearance without recoloring content or granting main-only writes', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const first = await openSettings(page);
    await expect(first.getByLabel('应用外观', { exact: true })).toHaveValue('system');
    await closeSettings(first);
    await choose(page, 'light');
    const png = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const toolFixture = await app.evaluateHandle(async ({ app, ipcMain, nativeImage, screen }, { png, root, module }) => {
      const require = process.getBuiltinModule('module').createRequire(module);
      const { DesktopTools } = require(process.getBuiltinModule('url').fileURLToPath(module));
      const { QuickAccessStore } = require(process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/electron/quick-access.js'));
      const quickAccess = new QuickAccessStore(process.getBuiltinModule('path').join(root, 'owned-tools'));
      await quickAccess.initialize();
      const unsupported = () => { throw new Error('Native media actions are outside this appearance fixture'); };
      const tools = new DesktopTools({
        preload: process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/preload.cjs'),
        renderer: process.getBuiltinModule('path').join(app.getAppPath(), 'dist/index.html'),
        quickAccess, save: unsupported, copy: unsupported, edit: unsupported, saveRecording: unsupported,
        copyRecording: unsupported, editRecording: unsupported, checkRecordingQuickAccess: unsupported,
        quickRestoreChanged: () => {}, checkQuickRestore: () => {},
        // The recording control refuses to close until the app stops the take, so a fixture that never
        // wires that callback leaves the window — and the quit behind it — blocked forever.
        recordingControl: () => { tools.closeRecordingMonitor(); },
      });
      // Use genuine tool creation/data handlers with generated media, not screen or camera capture.
      // Every channel DesktopTools.register() owns has to be released first — the app already installed its
      // own instance, and ipcMain rejects a second handler on a channel.
      for (const name of ['tool-data', 'record-bar-action', 'record-bar-target', 'record-bar-resize', 'record-bar-preferences', 'record-bar-preferences-save',
        'record-bar-audio-capabilities', 'record-bar-camera-preview', 'record-bar-preview', 'record-annotation-input', 'record-drawing-settings',
        'quick-activity', 'quick-flight-measure', 'quick-flight-ready',
        'quick-flight-finished', 'quick-resize', 'quick-move', 'quick-action', 'history-panel', 'scroll-control', 'record-control', 'region-select',
        'region-cancel', 'color-pick', 'color-cancel', 'pin-action']) ipcMain.removeHandler(`easyshot:${name}`);
      tools.register();
      app.on('browser-window-created', (_event, window) => { window.setIgnoreMouseEvents(true); window.setFocusable(false); });
      const image = nativeImage.createFromDataURL(png);
      await tools.pin(image);
      await tools.quickAccess(image, 'Appearance fixture', 'rendered', 'appearance-fixture');
      await tools.scrollMonitor(image);
      const scrollProgress = { dataUrl: png, ...image.getSize(), frames: 1 };
      tools.updateScrollMonitor(scrollProgress);
      // The monitor fetches tool data on mount and also listens for progress, so resend once the listener is attached.
      setTimeout(() => tools.updateScrollMonitor(scrollProgress), 300);
      await tools.recordingCamera({ x: 30, y: 30, width: 240, height: 180 });
      tools.updateRecordingCamera(image.toJPEG(90));
      await tools.recordingMonitor('Generated fixture · no capture', { x: 300, y: 30, width: 480, height: 180 });
      void tools.wait(600);
      const display = screen.getAllDisplays()[0];
      void tools.select([{ display: { ...display, bounds: { x: 0, y: 0, width: 800, height: 600 } }, image }]);
      return { tools, image };
    }, { png, root, module: new URL('../../dist-electron/electron/desktop-tools.js', import.meta.url).href });
    await expect.poll(() => app.windows().length).toBe(8);
    const tools = app.windows().filter(candidate => candidate !== page);
    const content: { page: Page; kind: string; selector: string; src: string | null }[] = [];
    const selectors: Record<string, string[]> = {
      pin: ['.pin-toolbar', '.pin-drag', '.pin-settings', '.pin-settings select'],
      quick: ['.quick-card', '.quick-footer-bar button'],
      scroll: ['.scroll-monitor', '.scroll-monitor-finish'],
      region: ['.region-window'],
      countdown: ['.capture-countdown', '.capture-countdown .countdown-copy p'],
      'record-controls': ['.recording-bar-row', '.recording-bar-time', '.recording-bar-status'],
      'record-camera': ['.recording-camera-monitor'],
    };
    for (const tool of tools) {
      await theme(tool, 'light');
      const data = await tool.evaluate(() => window.easyshot.toolWindowData());
      if (!data.ok) throw new Error(data.error);
      const targets = selectors[data.value.kind];
      await expect(tool.locator(targets[0])).toBeVisible();
      // The screenshot overlay and the camera bubble host no text chrome to measure.
      if (data.value.kind !== 'region' && data.value.kind !== 'record-camera') await inspectContrast(tool, targets);
      if (data.value.kind === 'quick') {
        // These fixture tool windows ignore OS mouse events, so hover-gated actions are driven by a DOM click.
        await tool.getByRole('button', { name: '复制图片', exact: true }).dispatchEvent('click');
        await expect(tool.getByRole('alert')).toContainText('outside this appearance fixture');
        await expect(tool.locator('.quick-inline-notice.error')).toHaveCSS('color', 'rgb(201, 54, 43)');
        await inspectContrast(tool, ['.quick-inline-notice.error']);
      }
      await tool.screenshot({ path: info.outputPath(`appearance-tool-${data.value.kind}-light.png`) });
      const image = tool.locator('img').first();
      if (await image.count()) content.push({ page: tool, kind: data.value.kind, selector: 'img', src: await image.getAttribute('src') });
      expect(await tool.evaluate(() => window.easyshot.setAppearance('dark'))).toMatchObject({ ok: false });
    }
    await choose(page, 'dark');
    for (const tool of tools) {
      await theme(tool, 'dark');
      const data = await tool.evaluate(() => window.easyshot.toolWindowData());
      if (!data.ok) throw new Error(data.error);
      await expect(tool.locator(selectors[data.value.kind][0])).toBeVisible();
      if (data.value.kind !== 'region' && data.value.kind !== 'record-camera') await inspectContrast(tool, selectors[data.value.kind]);
      if (data.value.kind === 'quick') {
        await expect(tool.locator('.quick-inline-notice.error')).toHaveCSS('color', 'rgb(255, 138, 128)');
        await inspectContrast(tool, ['.quick-inline-notice.error']);
      }
      await tool.screenshot({ path: info.outputPath(`appearance-tool-${data.value.kind}-dark.png`) });
    }
    const opened = app.waitForEvent('window');
    await toolFixture.evaluate(({ tools, image }) => tools.pin(image));
    const newPin = await opened;
    await theme(newPin, 'dark');
    const canonical = content.find(item => item.kind === 'pin')?.src;
    if (!canonical) throw new Error('Missing original pin fixture image');
    await expect(newPin.getByRole('img', { name: '置顶截图' })).toHaveAttribute('src', canonical);
    expect(await (await app.browserWindow(newPin)).evaluate(window => window.getBackgroundColor())).toBe('#161617');
    tools.push(newPin);
    for (const item of content) {
      expect(await item.page.locator(item.selector).first().getAttribute('src'), item.kind).toBe(item.src);
      await expect(item.page.locator(item.selector).first()).toHaveCSS('filter', 'none');
    }
    const pin = tools.find(tool => tool.url().includes('tool=pin'))!;
    expect(await pin.evaluate(() => window.easyshot.appearanceSnapshot())).toMatchObject({ ok: true, value: { preference: 'dark', theme: 'dark' } });
    await pin.reload(); await theme(pin, 'dark');
    await choose(page, 'system');
    await system(app, false);
    for (const tool of tools) await theme(tool, 'light');
    await system(app, true);
    for (const tool of tools) await theme(tool, 'dark');
    await toolFixture.evaluate(({ tools }) => tools.dispose());
    await toolFixture.dispose();
  } finally {
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().includes('tool=')) window.destroy();
    });
    await finish(app, root);
  }
});

test('failed appearance saves leave all live themes and disk unchanged, expose an error and allow an explicit retry', async () => {
  const { app, page, root } = await setup();
  try {
    const first = await openSettings(page);
    await expect(first.getByLabel('应用外观', { exact: true })).toHaveValue('system');
    await closeSettings(first);
    await choose(page, 'light');
    const opened = app.waitForEvent('window');
    const pinned = await page.evaluate(async () => window.easyshot.pinImage((document.querySelector('[aria-label="截图编辑画布"]') as HTMLCanvasElement).toDataURL()));
    expect(pinned).toMatchObject({ ok: true });
    const pin = await opened;
    await theme(pin, 'light');
    const path = join(root, 'appearance.json'), backup = join(root, 'appearance-backup.json');
    await rename(path, backup); await mkdir(path);
    const settings = await openSettings(page);
    await settings.getByLabel('应用外观', { exact: true }).selectOption('dark');
    await expect(settings.getByRole('alert')).toContainText('外观');
    await inspectContrast(page, ['.appearance-error p', '.appearance-error button']);
    await theme(page, 'light');
    await theme(pin, 'light');
    await expect(settings.getByLabel('应用外观', { exact: true })).toHaveValue('light');
    expect((await readdir(root)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(JSON.parse(await readFile(backup, 'utf8'))).toEqual({ version: 1, preference: 'light' });
    await rm(path, { recursive: true }); await rename(backup, path);
    await settings.getByRole('button', { name: '重试保存外观', exact: true }).click();
    await theme(page, 'dark');
    await theme(pin, 'dark');
    await expect(settings.getByRole('alert')).toHaveCount(0);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, preference: 'dark' });
    await closeSettings(settings);
    const invalid = await page.evaluate(() => Reflect.apply(window.easyshot.setAppearance, null, ['sepia']));
    expect(invalid).toMatchObject({ ok: false });
    await theme(page, 'dark');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, preference: 'dark' });
  } finally { await finish(app, root); }
});

test('a live system theme change preserves focused inline text and never creates an image undo step', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await choose(page, 'system'); await system(app, false);
    await page.getByRole('button', { name: '文字', exact: true }).click();
    await drag(page, [40, 50], [40, 50]);
    const input = page.getByRole('textbox', { name: '画布文字输入', exact: true });
    await input.fill('保留文字草稿');
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    await system(app, true); await theme(page, 'dark');
    await expect(input).toHaveValue('保留文字草稿');
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(page.getByText(/^图层 · \d+$/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    await input.press('Escape');
  } finally { await finish(app, root); }
});

test('real history add/delete hover actions retain their selected and destructive theme semantics', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    const path = join(root, 'history-fixture.png');
    await writeFile(path, Buffer.from(project.document.source.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
    // Import lives in the sidebar the editor hides, so leave the fixture project first.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '返回图库', exact: true }).click();
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await expect(page.locator('.editor')).toBeVisible();
    // The editor's Add images popover is where the add affordance now lives.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '返回图库', exact: true }).click();
    await expect(page.locator('.history-item')).toHaveCount(1);
    for (const value of ['light', 'dark'] as const) {
      await choose(page, value); await theme(page, value);
      await page.getByLabel('本地历史列表', { exact: true }).getByRole('button', { name: '打开 history-fixture.png', exact: true }).click();
      await openAppendMenu(page);
      await page.locator('.editor-append-item').hover();
      // The redesign moved the editor's selected/hover ink from the teal brand to the blue accent, so the
      // rule now reads .editor-append-item:hover { color: var(--accent-ink) } — #0068d7 light, #64b5ff dark.
      await expect(page.locator('.editor-append-item')).toHaveCSS('color', value === 'dark' ? 'rgb(100, 181, 255)' : 'rgb(0, 104, 215)');
      await inspectContrast(page, ['.editor-append-item']);
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: '返回图库', exact: true }).click();
      // The library re-reads history as soon as the editor closes, which can rebuild the card under a
      // pointer that has stopped moving, so the destructive hover is re-applied until it holds.
      // The redesign rebuilt the card and renamed the reveal button .history-delete -> .library-card-delete;
      // the destructive semantics it carries (--danger / --danger-soft) are unchanged.
      await expect.poll(async () => {
        await page.locator('.history-item').hover();
        await page.locator('.library-card-delete').hover();
        // The hover colour eases in, so a single sample can catch the transition mid-flight; return only
        // once two consecutive reads agree.
        let previous = '';
        for (let attempt = 0; attempt < 6; attempt++) {
          const color = await page.locator('.library-card-delete').evaluate(node => getComputedStyle(node).color);
          if (color === previous) return color;
          previous = color;
          await page.waitForTimeout(80);
        }
        return previous;
      }).toBe(value === 'dark' ? 'rgb(255, 138, 128)' : 'rgb(201, 54, 43)');
      await inspectContrast(page, ['.library-card-delete']);
    }
  } finally { await finish(app, root); }
});

test('open settings dialogs update live without losing unsaved choices and retain readable labels and native fields', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await choose(page, 'light');
    const recognition = await openSettings(page, 'recognition');
    await recognition.getByRole('checkbox', { name: '日语', exact: true }).check();
    for (const value of ['dark', 'light'] as const) {
      expect(await page.evaluate(value => window.easyshot.setAppearance(value), value)).toMatchObject({ ok: true });
      await theme(page, value);
      await inspectContrast(page, ['.settings-dialog', '.settings-main h2', '.tip-row', '.recognition-fields label', '.recognition-fields select', '.feature-actions .primary']);
      await expect(recognition.getByRole('checkbox', { name: '日语', exact: true })).toBeChecked();
      await page.screenshot({ path: info.outputPath(`appearance-settings-${value}.png`) });
    }
    await closeSettings(recognition);
    const result = await page.evaluate(() => window.easyshot.recognitionPreferences());
    expect(result.ok && result.value.languages.includes('jpn')).toBe(false);
  } finally { await finish(app, root); }
});

test('unowned and hidden content windows are excluded, while recording background and mask pixels are exact across themes', async () => {
  const { app, page, root } = await setup();
  try {
    await choose(page, 'light');
    const unowned = app.waitForEvent('window');
    await app.evaluate(async ({ app, BrowserWindow }) => {
      const window = new BrowserWindow({ show: false, backgroundColor: '#123456', webPreferences: {
        preload: process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      } });
      await window.loadURL('data:text/html,<title>Owned test process, unregistered page</title>');
    });
    const unknown = await unowned;
    expect(await unknown.evaluate(() => window.easyshot.appearanceSnapshot())).toMatchObject({ ok: false });
    expect(await unknown.evaluate(() => window.easyshot.setAppearance('dark'))).toMatchObject({ ok: false });
    const outputs: { background: string; mask: string }[] = [];
    for (const value of ['light', 'dark'] as const) {
      await choose(page, value);
      expect(await (await app.browserWindow(unknown)).evaluate(window => window.getBackgroundColor())).toBe('#123456');
      expect(await unknown.evaluate(() => document.documentElement.dataset.theme)).toBeUndefined();
      outputs.push(await app.evaluate(async ({ nativeImage }, module) => {
        const { renderRecordingDecoration } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
        const result = await renderRecordingDecoration({
          enabled: true, aspect: '1:1', width: 160, zooms: [],
          frame: { background: 'gradient', color: '#123456', colorEnd: '#efab45', padding: 10, radius: 12, shadow: 'soft' },
        }, { width: 96, height: 64 }, new AbortController().signal);
        return { background: nativeImage.createFromBuffer(Buffer.from(result.background)).toBitmap().toString('base64'), mask: nativeImage.createFromBuffer(Buffer.from(result.mask)).toBitmap().toString('base64') };
      }, new URL('../../dist-electron/electron/recording-background.js', import.meta.url).href));
    }
    expect(outputs[1]).toEqual(outputs[0]);
    expect(Buffer.from(outputs[0].background, 'base64').byteLength).toBe(160 * 160 * 4);
    expect(outputs[0].mask.length).toBeGreaterThan(1000);
  } finally { await finish(app, root); }
});

test('corrupt startup appearance is visible, is never overwritten and can be re-read after external repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-appearance-corrupt-'));
  const path = join(root, 'appearance.json');
  await writeFile(path, '{broken');
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const settings = await openSettings(page);
    await expect(settings.getByRole('alert')).toContainText('外观');
    await expect(settings.getByLabel('应用外观', { exact: true })).toBeDisabled();
    expect(await readFile(path, 'utf8')).toBe('{broken');
    expect(await page.evaluate(() => window.easyshot.setAppearance('dark'))).toMatchObject({ ok: false });
    expect(await readFile(path, 'utf8')).toBe('{broken');
    await writeFile(path, JSON.stringify({ version: 1, preference: 'dark' }));
    await settings.getByRole('button', { name: '重新读取外观设置', exact: true }).click();
    await theme(page, 'dark');
    await expect(settings.getByLabel('应用外观', { exact: true })).toBeEnabled();
    await expect(settings.getByRole('alert')).toHaveCount(0);
    await closeSettings(settings);
  } finally { await finish(app, root); }
});
