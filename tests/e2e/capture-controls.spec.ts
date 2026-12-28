import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { backToLibrary, openMoreMenu, openEditorAfterCapture, openRecorder, setup, finish, setAutoQuickAccess, openSettings, closeSettings, openRecognitionViewer, closeOcrViewer, startCapture } from './annotation-fixture';
import { deviceToggle, openRecordBar, openRecordingSettings, pickSource } from './recorder-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';
import { dragRegion, expectScreenshotOverlay } from './region-selection';

async function fixture(app: ElectronApplication, page: Page) {
  const frames = await page.evaluate(() => [1, 2, 2].map((scale, index) => {
    const c = document.createElement('canvas'); c.width = 400 * scale; c.height = 300 * scale;
    const context = c.getContext('2d')!, pixels = context.createImageData(c.width, c.height);
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) pixels.data.set([x % 251, y % 251, (x + y + (index === 2 ? 19 : 0)) % 251, 255], (y * c.width + x) * 4);
    context.putImageData(pixels, 0, 0); return c.toDataURL();
  }));
  await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage, screen }, frames) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    const original = screen.getAllDisplays()[0];
    screen.getAllDisplays = () => [
      { ...original, id: 700, bounds: { x: -400, y: -100, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 2 },
      { ...original, id: 701, bounds: { x: 0, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 1 },
    ];
    desktopCapturer.getSources = async options => options.types.includes('screen') ? [
      { id: 'screen:701:0', display_id: '701', name: 'One scale', appIcon: null, thumbnail: nativeImage.createFromDataURL(frames[0]) },
      { id: 'screen:700:0', display_id: '700', name: 'Two scale', appIcon: null, thumbnail: nativeImage.createFromDataURL(frames[1]) },
    ] : [];
  }, frames);
  await openEditorAfterCapture(page);
  await setAutoQuickAccess(page, false);
  return frames;
}

async function region(app: ElectronApplication, page: Page) {
  const rail = page.getByRole('button', { name: '框选截图', exact: true });
  if (await rail.isVisible()) await rail.click();
  else {
    // A document hides the rail, so the overlay is started from the same menu action the global shortcut
    // fires; that keeps this editor open behind the selection, as the product does. A menu action has no
    // disabled state to wait on while the capture pipeline ignores it as busy, so the editor's own tool
    // row — gated on exactly that flag — settles first.
    await expect(page.getByRole('button', { name: '矩形', exact: true })).toBeEnabled();
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('capture-region')!.click());
  }
  await expect.poll(() => app.windows().length).toBe(3);
  const overlays = app.windows().filter(w => w !== page);
  for (const overlay of overlays) {
    await expectScreenshotOverlay(overlay);
    const data = await overlay.evaluate(() => window.easyshot.toolWindowData());
    if (data.ok && data.value.imageWidth === 800) return overlay;
  }
  throw new Error('Missing high-DPI selection overlay');
}

async function select(overlay: Page) {
  await dragRegion(overlay, { x: 50, y: 40, width: 120, height: 80 });
}

test('capture source loading can be cancelled and late results cannot replace a reopened picker', async () => {
  const { app, page, root } = await setup();
  try {
    const frames = await fixture(app, page);
    await app.evaluate(({ desktopCapturer, nativeImage }, png) => {
      let reads = 0;
      desktopCapturer.getSources = async () => {
        const first = ++reads === 1;
        if (first) await new Promise<void>(resolve => Reflect.set(globalThis, '__releaseCaptureSources', resolve));
        return [{ id: 'screen:701:0', display_id: '701', name: first ? 'Old display' : 'Fresh display', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
      };
    }, frames[0]);
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    await expect(picker.locator('[data-testid="source-state"]')).toHaveAttribute('data-state', 'loading');
    await expect(picker.getByRole('button', { name: '关闭来源选择', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(page.getByRole('button', { name: '新建截图', exact: true })).toBeFocused();
    await startCapture(page, '新建截图');
    await expect(picker.getByTestId('capture-source')).toContainText('Fresh display');
    await app.evaluate(async () => {
      Reflect.get(globalThis, '__releaseCaptureSources')();
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(picker.getByTestId('capture-source')).toContainText('Fresh display');
    await picker.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    await expect(picker).toBeHidden();
  } finally { await finish(app, root); }
});

async function sourceChoices(app: ElectronApplication, page: Page, windows = 2) {
  const frames = await fixture(app, page);
  await app.evaluate(({ desktopCapturer, nativeImage }, { png, windows }) => {
    const thumbnail = nativeImage.createFromDataURL(png), appIcon = thumbnail.resize({ width: 24, height: 24 });
    desktopCapturer.getSources = async () => [
      { id: 'screen:701:0', display_id: '701', name: 'Built-in Display', appIcon: null, thumbnail },
      { id: 'screen:700:0', display_id: '700', name: 'External Display', appIcon: null, thumbnail },
      ...Array.from({ length: windows }, (_, index) => ({ id: `window:${index + 1}:0`, display_id: '', name: `Project ${index + 1} - ${'Release planning and research '.repeat(3)}- Chrome`, appIcon, thumbnail })),
      ...(process.env.EASYSHOT_CAPTURE_EXTRA ? [{ id: 'window:999:0', display_id: '', name: 'Freshly opened browser', appIcon, thumbnail }] : []),
    ];
  }, { png: frames[0], windows });
}

test('capture source cards identify their kind and application and expose complete long names', async () => {
  const { app, page, root } = await setup();
  try {
    await sourceChoices(app, page);
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    const screens = picker.getByRole('group', { name: '屏幕', exact: true });
    const windows = picker.getByRole('group', { name: '窗口', exact: true });
    await expect(screens.getByTestId('capture-source')).toHaveCount(2);
    await expect(windows.getByTestId('capture-source')).toHaveCount(2);
    const card = windows.getByTestId('capture-source').first();
    await expect(card).toHaveAttribute('aria-label', /窗口.*Project 1.*Chrome/);
    await expect(card).toHaveAttribute('title', /Project 1.*Chrome/);
    await expect(card.locator('.source-app-icon')).toBeVisible();
    await expect(card.locator('small')).toBeVisible();
    await expect(picker.getByRole('searchbox', { name: '搜索截图来源', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('capture source list supports search, refresh and grid keyboard navigation', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await sourceChoices(app, page, 18);
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    const search = picker.getByRole('searchbox', { name: '搜索截图来源', exact: true });
    await search.fill('project 12');
    await expect(picker.getByTestId('capture-source')).toHaveCount(1);
    await search.fill('no matching source');
    await expect(picker.getByText('没有匹配的来源', { exact: true })).toBeVisible();
    await picker.getByRole('button', { name: '清除来源搜索', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(picker.getByTestId('capture-source')).toHaveCount(20);
    await app.evaluate(() => { process.env.EASYSHOT_CAPTURE_EXTRA = '1'; });
    await picker.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(picker.getByTestId('capture-source')).toHaveCount(21);
    const cards = picker.getByTestId('capture-source');
    await expect(cards.first()).toHaveAttribute('tabindex', '0');
    await expect(cards.nth(1)).toHaveAttribute('tabindex', '-1');
    await cards.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(cards.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(cards.nth(3)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(cards.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(cards.last()).toBeFocused();
    await page.screenshot({ path: info.outputPath('source-picker-many.png'), animations: 'disabled' });
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('图片编辑器', { exact: true })).toBeVisible();
    const history = await page.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value[0].name).toBe('Freshly opened browser');
  } finally { await finish(app, root); }
});

test('capture picker scopes aspect and snapping to region controls but leaves delay global', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    const region = picker.getByRole('group', { name: '框选设置', exact: true });
    await expect(region.getByLabel('截图比例', { exact: true })).toBeVisible();
    await expect(region.getByLabel('吸附窗口边缘', { exact: true })).toBeVisible();
    await expect(region.getByRole('button', { name: '框选屏幕区域', exact: true })).toBeVisible();
    await expect(region.getByLabel('截图延迟', { exact: true })).toHaveCount(0);
    await expect(picker.getByLabel('截图延迟', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('empty capture sources do not claim missing permission and refresh can recover', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await app.evaluate(({ desktopCapturer }) => {
      const original = desktopCapturer.getSources;
      process.env.EASYSHOT_CAPTURE_EMPTY = '1';
      desktopCapturer.getSources = async options => process.env.EASYSHOT_CAPTURE_EMPTY ? [] : original(options);
    });
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    await expect(picker.getByRole('alert')).toContainText('未发现可用的屏幕或窗口');
    await expect(picker.getByRole('alert')).not.toContainText('需要屏幕录制权限');
    await expect(picker.getByRole('button', { name: '打开屏幕录制设置', exact: true })).toHaveCount(0);
    await app.evaluate(() => { delete process.env.EASYSHOT_CAPTURE_EMPTY; });
    await picker.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(picker.getByTestId('capture-source')).toHaveCount(2);
    await expect(picker.getByRole('alert')).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('capture source permission denial retains its specific recovery action', async () => {
  // checkCapturePermission reads getMediaAccessStatus('screen') only on macOS; other platforms have no
  // Screen Recording denial to report, and their session failures are covered by the windows-* specs.
  test.skip(process.platform !== 'darwin', '屏幕录制权限拒绝只由 macOS 的 systemPreferences 读取');
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
    await startCapture(page, '新建截图');
    const picker = page.locator('.source-dialog');
    await expect(picker.getByRole('alert')).toContainText('需要屏幕录制权限');
    await expect(picker.getByRole('button', { name: '打开屏幕录制设置', exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('capture source picker fits the minimum window in both languages and themes and translates empty results', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await sourceChoices(app, page, 18);
    await backToLibrary(page);
    const window = await app.browserWindow(page);
    await window.evaluate(value => value.setContentSize(1000, 700));
    await window.dispose();
    const picker = page.locator('.source-dialog');
    for (const locale of ['zh-CN', 'en'] as const) {
      expect((await page.evaluate(locale => window.easyshot.setLocale(locale), locale)).ok).toBe(true);
      await page.locator('.home-capture-menu').click();
      await expect(picker.getByTestId('capture-source')).toHaveCount(20);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; document.documentElement.style.colorScheme = theme; }, theme);
        await expect(picker.locator('.source-region-tools')).toBeInViewport({ ratio: 1 });
        expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await expect(picker.locator('.capture-region-action')).toHaveCSS('color', theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(28, 28, 30)');
        await page.screenshot({ path: info.outputPath(`source-picker-${locale}-${theme}.png`), animations: 'disabled' });
      }
      if (locale === 'en') expect(await picker.innerText()).not.toMatch(/[\u3400-\u9fff]/u);
      await picker.locator('.dialog-header button').last().click();
    }
    await app.evaluate(({ desktopCapturer }) => { desktopCapturer.getSources = async () => []; });
    await page.locator('.home-capture-menu').click();
    await expect(picker.getByRole('alert')).toContainText('No screens or windows are available');
    await expect(picker.getByRole('button', { name: 'Open Screen Recording Settings', exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('source-picker-empty-english.png'), animations: 'disabled' });
    if (process.platform === 'darwin') {
      await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
      await picker.getByRole('button', { name: 'Refresh sources', exact: true }).click();
      await expect(picker.getByRole('alert')).toContainText('Needs Screen Recording permission');
    }
  } finally { await finish(app, root); }
});

test('capture and recording preparation use compact neutral panels with progressive settings', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await startCapture(page, '新建截图');
    const capture = page.getByRole('dialog', { name: '选择截图来源', exact: true });
    await expect(capture).toBeVisible();
    expect((await capture.boundingBox())!.width).toBeLessThanOrEqual(720);
    await expect(capture.locator('.dialog-header p, .capture-settings > p, .dialog-footer')).toHaveCount(0);
    for (const name of ['框选屏幕区域', '重复上次选区']) {
      await expect(capture.getByRole('button', { name, exact: true })).toHaveText('');
      await expect(capture.getByRole('button', { name, exact: true })).toHaveAttribute('title', /.+/);
    }
    await expect(page.getByTestId('capture-source')).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('capture-compact.png'), animations: 'disabled' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await page.screenshot({ path: info.outputPath('capture-minimum.png'), animations: 'disabled' });
    expect(await capture.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.style.colorScheme = 'dark'; });
    await page.screenshot({ path: info.outputPath('capture-dark.png'), animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.style.colorScheme = 'light'; });
    await capture.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1380, 900));
    // The redesign moved recording preparation out of the app window: the Screen recording dialog became the desktop record
    // bar, so the compactness this spec measured on that dialog is measured on the strip now — one row,
    // icon-only controls whose name rides in the title, and every parameter behind one Recording options disclosure.
    const bar = await openRecordBar(app, page);
    const strip = bar.locator('.record-bar');
    expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(120);
    expect(await strip.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    for (const name of ['摄像头', '麦克风', '系统音频'] as const) {
      await expect(deviceToggle(bar, name)).toHaveText('');
      await expect(deviceToggle(bar, name)).toHaveAttribute('title', /.+/);
    }
    const microphone = deviceToggle(bar, '麦克风');
    const before = await microphone.getAttribute('aria-pressed');
    await microphone.click();
    await expect(microphone).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true');
    await expect(bar.getByRole('dialog', { name: '录制选项', exact: true })).toHaveCount(0);
    await bar.screenshot({ path: info.outputPath('recording-compact.png'), animations: 'disabled' });
    // The Entire screen tile resolves the display under the pointer instead of offering the preflight's named
    // list, and no cursor lands on the stubbed ids, so the target is the first stubbed frame.
    await pickSource(bar, 'Two scale');
    const record = bar.getByRole('button', { name: '开始录制视频', exact: true });
    await expect(record).toBeEnabled();
    await bar.mouse.move(1, 1);
    // The strip keeps its own palette and states readiness with the same blue it records in, so the
    // preflight's neutral-ink selection colour is deliberately not what this measures.
    await expect(bar.locator('.record-bar-targets button[aria-pressed="true"]')).toHaveCSS('color', 'rgb(10, 108, 255)');
    await expect(bar.locator('.record-bar-record-wrap')).toHaveCSS('background-color', 'rgb(10, 108, 255)');
    await bar.screenshot({ path: info.outputPath('recording-selected.png'), animations: 'disabled' });
    await bar.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.style.colorScheme = 'dark'; });
    await bar.screenshot({ path: info.outputPath('recording-dark.png'), animations: 'disabled' });
    await bar.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.style.colorScheme = 'light'; });
    await openRecordingSettings(bar);
    await expect(bar.getByRole('group', { name: '帧率', exact: true })).toBeVisible();
    // The bar sizes its own window, so the app's minimum has nothing left to squeeze here; the progressive
    // panel is the surface that has to fit the window it is portalled into.
    const popover = bar.getByRole('dialog', { name: '录制选项', exact: true });
    expect(await popover.evaluate(element => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
    await bar.screenshot({ path: info.outputPath('recording-settings.png'), animations: 'disabled' });
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await bar.getByRole('button', { name: '关闭录制工具栏', exact: true }).click();
    // The preflight's collapsed Local history disclosure is the home Library now, so a finished clip reaches the
    // studio through its own card instead of a dialog inside the preparation surface.
    await openRecorder(page, clip.id);
    // The opened surface is the studio with this clip's timeline loaded, not the old in-window dialog.
    await expect(page.getByRole('contentinfo', { name: '时间线', exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('a bare screenshot drag samples frozen high-DPI pixels at a negative origin without changing the native crop', async () => {
  const { app, page, root } = await setup();
  try {
    const frames = await fixture(app, page), overlay = await region(app, page);
    await expect(overlay.locator('.region-snapshot')).toBeVisible();
    const bounds = await overlay.locator('.region-window').boundingBox();
    if (!bounds) throw new Error('Missing region window bounds');
    await overlay.mouse.move(bounds.x + bounds.width * 395 / 400, bounds.y + bounds.height * 280 / 300);
    await expect(overlay.locator('.region-magnifier')).toHaveCount(0);
    await expect(overlay.locator('.region-crosshair')).toHaveCount(0);
    await overlay.locator('.region-window').evaluate(element => element.addEventListener('gotpointercapture', () => {
      element.setAttribute('data-native-pointer-capture', 'true');
    }, { once: true }));
    await overlay.mouse.move(bounds.x + bounds.width * 50.25 / 400, bounds.y + bounds.height * 40.25 / 300);
    await overlay.mouse.down();
    await overlay.mouse.move(bounds.x + bounds.width * 169.75 / 400, bounds.y + bounds.height * 119.75 / 300, { steps: 3 });
    await expect(overlay.locator('.region-window')).toHaveAttribute('data-native-pointer-capture', 'true');
    await overlay.mouse.up();
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    // History lives in the library, which the editor hides, so the saved screenshot is opened from there.
    await backToLibrary(page);
    await page.getByRole('button', { name: '打开 区域截图', exact: true }).click();
    expect(await page.getByLabel('截图编辑画布').evaluate(async (c, original) => {
      const image = new Image();
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('Reference snapshot failed')); image.src = original; });
      const expected = document.createElement('canvas'); expected.width = 240; expected.height = 160;
      expected.getContext('2d')!.drawImage(image, 100, 80, 240, 160, 0, 0, 240, 160);
      const actual = (c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 240, 160).data;
      return expected.getContext('2d')!.getImageData(0, 0, 240, 160).data.every((value, i) => value === actual[i]);
    }, frames[1])).toBe(true);
  } finally { await finish(app, root); }
});

test('unified capture exposes delay/aspect controls and repeat selection captures exact fresh high-DPI pixels', async ({}, testInfo) => {
  const { app, page, root } = await setup();
  try {
    const frames = await fixture(app, page);
    await startCapture(page, '新建截图');
    await expect(page.getByLabel('截图延迟', { exact: true })).toBeVisible();
    await expect(page.getByLabel('截图比例', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '重复上次选区', exact: true })).toBeDisabled();
    const main = await app.browserWindow(page);
    await main.evaluate(window => window.setContentSize(1000, 700));
    await page.screenshot({ path: testInfo.outputPath('capture-controls.png') });
    await main.dispose();
    await page.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    await select(await region(app, page));
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    await app.evaluate(({ desktopCapturer, nativeImage, screen }, png) => {
      const displays = screen.getAllDisplays();
      screen.getAllDisplays = () => displays.map(d => d.id === 700 ? { ...d, bounds: { ...d.bounds, x: -800, y: -300 } } : d);
      desktopCapturer.getSources = async () => [{ id: 'screen:700:0', display_id: '700', name: 'Fresh frame', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
    }, frames[2]);
    const repeated = await page.evaluate(async () => window.easyshot.repeatRegion());
    if (!repeated.ok || !repeated.value) throw new Error('Repeat selection failed');
    expect(await app.evaluate(({ nativeImage }, { actual, original }) => {
      const expected = nativeImage.createFromDataURL(original).crop({ x: 100, y: 80, width: 240, height: 160 });
      return nativeImage.createFromDataURL(actual).toBitmap().equals(expected.toBitmap());
    }, { actual: repeated.value.dataUrl, original: frames[2] })).toBe(true);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(2);
    await startCapture(page, '重复选区截图');
    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(3);
    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('capture-repeat')!;
      item.click(item, menu, { triggeredByAccelerator: false });
    });

    await expect.poll(() => page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(4);
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    // History lives in the library, which the editor hides, so the saved screenshot is opened from there.
    await backToLibrary(page);
    await page.getByRole('button', { name: '打开 区域截图', exact: true }).click();
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data])).toEqual([100, 80, 180, 255]);
    const version = await app.evaluate(({ app }) => app.getVersion());
    const about = await openSettings(page, 'about');
    await expect(about.getByText(`版本 ${version}`, { exact: true })).toBeVisible();
    await closeSettings(about);
    await page.screenshot({ path: testInfo.outputPath('capture-sidebar.png') });
  } finally { await finish(app, root); }
});

test('picker capture errors are visible inside the dialog and invalid IPC never hides or retains pixels', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    const invalid = await page.evaluate(() => window.easyshot.captureRegion({ delaySeconds: 1 }));
    expect(invalid.ok).toBe(false);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await startCapture(page, '新建截图');
    // Same platform boundary as the denial spec above: only macOS reads the Screen Recording denial, so
    // Windows keeps the half it can prove — an invalid or refused capture still never retains pixels.
    if (process.platform === 'darwin') {
      await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
      await page.getByRole('button', { name: '框选屏幕区域', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '选择截图来源' }).getByRole('alert')).toContainText(/屏幕录制权限/);
    }
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
    await page.getByRole('button', { name: '关闭来源选择', exact: true }).click();
  } finally { await finish(app, root); }
});

test('delayed source capture waits three seconds, acquires fresh pixels and rejects a competing capture', async () => {
  const { app, page, root } = await setup();
  try {
    const frames = await fixture(app, page);
    await startCapture(page, '新建截图');
    await page.getByLabel('截图延迟', { exact: true }).selectOption('3');
    await app.evaluate(({ desktopCapturer, nativeImage }, png) => {
      const started = process.hrtime.bigint();
      desktopCapturer.getSources = async () => {
        process.env.EASYSHOT_TEST_CAPTURE_ELAPSED = String(Number(process.hrtime.bigint() - started) / 1e6);
        return [{ id: 'screen:700:0', display_id: '700', name: 'Fresh delayed frame', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
      };
    }, frames[2]);
    await page.getByTestId('capture-source').filter({ hasText: 'Two scale' }).click();
    await expect.poll(() => app.windows().length).toBe(2);
    const countdown = app.windows().find(w => w !== page)!;
    await expect(countdown.getByRole('heading', { name: '延迟截图', exact: true })).toBeVisible();
    const competing = await page.evaluate(() => window.easyshot.captureRegion());
    expect(competing.ok).toBe(false);
    if (!competing.ok) expect(competing.error).toContain('正在截图');
    await expect(page.getByTestId('image-dimensions')).toHaveText('800 × 600 px');
    expect(await app.evaluate(() => Number(process.env.EASYSHOT_TEST_CAPTURE_ELAPSED))).toBeGreaterThanOrEqual(3000);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => {
      const canvas = c as HTMLCanvasElement, bytes = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4;
        if (bytes[i] !== x % 251 || bytes[i + 1] !== y % 251 || bytes[i + 2] !== (x + y + 19) % 251 || bytes[i + 3] !== 255) return false;
      }
      return true;
    })).toBe(true);
    await expect.poll(() => app.windows().length).toBe(1);
  } finally { await finish(app, root); }
});

test('cancelled and recognition selections leave the last successful screenshot region unchanged', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await select(await region(app, page));
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    const cancelled = await region(app, page);
    const tool = await app.browserWindow(cancelled);
    await tool.evaluate(window => window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
    await tool.dispose();
    await expect.poll(() => app.windows().length).toBe(1);
    const recognition = page.evaluate(() => window.easyshot.captureRecognitionRegion('ocr'));
    await expect.poll(() => app.windows().length).toBe(3);
    const overlay = app.windows().find(w => w !== page)!;
    await dragRegion(overlay, { x: 0, y: 0, width: 20, height: 20 });
    const result = await recognition;
    expect(result.ok).toBe(true);
    await openRecognitionViewer(app);
    await closeOcrViewer(app);
    const repeat = await page.evaluate(() => window.easyshot.repeatRegion());
    if (!repeat.ok || !repeat.value) throw new Error('Repeat region lost after recognition/cancel');
    expect([repeat.value.width, repeat.value.height]).toEqual([240, 160]);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(2);
  } finally { await finish(app, root); }
});

test('display changes during selection fail explicitly without retaining stale pixels or replacing the editor', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const overlay = await region(app, page);
    await app.evaluate(({ screen }) => {
      const displays = screen.getAllDisplays();
      screen.getAllDisplays = () => displays.map(d => d.id === 700 ? { ...d, scaleFactor: 1 } : d);
    });
    await select(overlay);
    await expect(page.getByRole('alert')).toContainText('显示器配置已变化');
    await expect.poll(() => app.windows().length).toBe(1);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
  } finally { await finish(app, root); }
});

test('the picker aspect preset constrains generated pixels of a bare drag selection', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await startCapture(page, '新建截图');
    await page.getByLabel('截图比例', { exact: true }).selectOption('16:9');
    await page.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    const overlay = await region(app, page);
    await select(overlay);
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 135 px');
    expect(await page.getByLabel('截图编辑画布').evaluate(c => {
      const canvas = c as HTMLCanvasElement, bytes = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4;
        if (bytes[i] !== (x + 100) % 251 || bytes[i + 1] !== (y + 80) % 251 || bytes[i + 2] !== (x + y + 180) % 251 || bytes[i + 3] !== 255) return false;
      }
      return true;
    })).toBe(true);
  } finally { await finish(app, root); }
});

test('delay Escape cancels before acquiring pixels and restores hidden pins, main window and dirty project', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const opened = app.waitForEvent('window');
    // Pin as a sticker lives in the header's more menu, which starts closed.
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '置顶贴图', exact: true }).click();
    const pin = await opened;
    await expect(pin.getByRole('img', { name: '置顶截图', exact: true })).toBeVisible();
    await app.evaluate(({ desktopCapturer }) => { desktopCapturer.getSources = async () => { throw new Error('Delay must not acquire pixels before cancellation'); }; });
    const pending = page.evaluate(() => window.easyshot.captureRegion({ delaySeconds: 3 }));
    await expect.poll(() => app.windows().length).toBe(3);
    const countdown = app.windows().find(w => w !== page && w !== pin)!;
    await expect(countdown.getByRole('heading', { name: '延迟截图', exact: true })).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => !w.webContents.getURL().includes('tool=countdown')).every(w => !w.isVisible()))).toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('tool=countdown'));
      if (!window) throw new Error('Missing countdown window');
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    });
    expect(await pending).toEqual({ ok: true, value: null });
    await expect.poll(() => app.windows().length).toBe(2);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => w.isVisible()))).toBe(true);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    // The header keeps the unsaved state on its own chip beside the dimensions line, and that chip only
    // mounts while the document is dirty — which is exactly what this measures.
    await expect(page.locator('.editor-heading .editor-unsaved-chip')).toHaveText('未保存');
  } finally { await finish(app, root); }
});

test('repeat fails closed on resized/disconnected displays and acquisition errors restore all tool windows', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await select(await region(app, page));
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
    await app.evaluate(({ screen }) => { const displays = screen.getAllDisplays(); screen.getAllDisplays = () => displays.filter(d => d.id !== 700); });
    const disconnected = await page.evaluate(() => window.easyshot.repeatRegion());
    expect(disconnected.ok).toBe(false);
    if (!disconnected.ok) expect(disconnected.error).toMatch(/显示器|断开/);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await fixture(app, page);
    await app.evaluate(({ screen }) => { const displays = screen.getAllDisplays(); screen.getAllDisplays = () => displays.map(d => d.id === 700 ? { ...d, bounds: { ...d.bounds, width: 450 } } : d); });
    const resized = await page.evaluate(() => window.easyshot.repeatRegion());
    expect(resized.ok).toBe(false);
    if (!resized.ok) expect(resized.error).toMatch(/尺寸|重新框选/);
    await fixture(app, page);
    await app.evaluate(({ desktopCapturer }) => { desktopCapturer.getSources = async () => { throw new Error('controlled acquisition failure'); }; });
    const failed = await page.evaluate(() => window.easyshot.captureRegion());
    expect(failed.ok).toBe(false);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => w.isVisible()))).toBe(true);
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(1);
  } finally { await finish(app, root); }
});

test('window-edge targets snap drag endpoints to native global bounds on the negative-origin display', async () => {
  const { app, page, root } = await setup();
  try {
    await fixture(app, page);
    await app.evaluate(({ app }) => {
      const module = process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/electron/scroll-input.js');
      const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(module);
      ScrollInput.prototype.windows = async () => [{ id: '42', name: 'Window fixture', bounds: { x: -350, y: -60, width: 120, height: 80 } }];
    });
    await startCapture(page, '新建截图');
    await page.getByRole('checkbox', { name: '吸附窗口边缘', exact: true }).check();
    await page.getByRole('button', { name: '关闭来源选择', exact: true }).click();
    const overlay = await region(app, page);
    await dragRegion(overlay, { x: 51, y: 41, width: 118, height: 78 });
    await expect(page.getByTestId('image-dimensions')).toHaveText('240 × 160 px');
  } finally { await finish(app, root); }
});
