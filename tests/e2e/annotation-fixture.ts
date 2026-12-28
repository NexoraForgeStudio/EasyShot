import { expect, _electron as electron } from '@playwright/test';
import type { Dialog, ElectronApplication, Locator, Page } from '@playwright/test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Annotation } from '../../src/shared/model';

export const marks: Annotation[] = [
  { id: 'rect', type: 'rectangle', x: 40, y: 40, width: 100, height: 60, color: '#ed5b45', stroke: 4 },
  { id: 'ellipse', type: 'ellipse', x: 220, y: 40, width: 80, height: 60, color: '#3478d4', stroke: 4 },
  { id: 'path', type: 'freehand', x: 40, y: 160, width: 100, height: 50, color: '#3478d4', stroke: 4, points: [{ x: 40, y: 160 }, { x: 140, y: 160 }, { x: 140, y: 210 }] },
  { id: 'arrow', type: 'arrow', x: 220, y: 180, width: 80, height: 40, color: '#087f72', stroke: 4, end: { x: 300, y: 220 } },
  { id: 'text', type: 'text', x: 40, y: 240, width: 0, height: 0, color: '#171717', stroke: 4, text: 'NOTE' },
];
export async function setup(framed = false, privateImage = false, layers?: Annotation[]) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-object-edit-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  // Quick Access ships enabled; window-counting specs opt out so captures never add a floating window.
  const quick = await page.evaluate(() => window.easyshot.setQuickAccessEnabled(false));
  if (!quick.ok) throw new Error(quick.error);
  await stubDirectScroll(app);
  // Isolate the CDP pointer from the host's native mouse/capture stream.
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0];
    main.setIgnoreMouseEvents(true);
    main.setFocusable(false);
  });
  const input = await page.context().newCDPSession(page);
  await input.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const source = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const ctx = c.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 400, 300); return c.toDataURL();
  });
  const annotations = layers ?? (privateImage ? [
    { id: 'redact', type: 'redact', x: 40, y: 40, width: 100, height: 60, color: '#171717', stroke: 4 },
    { ...marks[2], x: 20, y: 70, width: 160, height: 0, points: [{ x: 20, y: 70 }, { x: 180, y: 70 }] },
  ] : marks);
  const project = { format: 'easyshot', version: layers ? 4 : 2, name: 'Object fixture', document: {
    source, width: 400, height: 300, annotations,
    crop: framed ? { x: 20, y: 20, width: 320, height: 240 } : { x: 0, y: 0, width: 400, height: 300 },
    ...(framed ? { frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 24, radius: 0, shadow: 'none' } } : {}),
  } };
  const path = join(root, 'fixture.easyshot'); await writeFile(path, JSON.stringify(project));
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
  await openHomeDrawer(page);
  await page.getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(page.getByRole('button', { name: '矩形', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '保存项目', exact: true })).toBeEnabled();
  await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => {
    const canvas = c as HTMLCanvasElement; return [canvas.width, canvas.height];
  })).toEqual(framed ? [368, 288] : [400, 300]);
  await openInspector(page);
  return { app, page, root, path, project };
}
// The inspector is a drawer that starts collapsed, so the geometry, layer and export panels
// only exist in the accessibility tree once the header toggle has opened it.
export async function openInspector(page: Page) {
  const toggle = page.locator('.inspector-toggle-btn');
  await expect(toggle).toBeVisible();
  // Read the toggle's own state instead of probing for the collapsed label: a project that is still
  // loading has neither label yet, and counting one would skip the click that this helper exists to make.
  if (await toggle.evaluate(node => node.getAttribute('aria-pressed') !== 'true')) await toggle.click();
  // Both ends of this helper read class and aria state, because specs also run them after switching
  // the interface language, which retranslates every accessible name in the drawer.
  await expect(page.locator('.inspector-close')).toBeVisible();
}
export async function closeInspector(page: Page) {
  const toggle = page.locator('.inspector-toggle-btn');
  await expect(toggle).toBeVisible();
  if (await toggle.evaluate(node => node.getAttribute('aria-pressed') === 'true')) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.inspector-close')).toBeHidden();
}
// The editor hides the sidebar, so reopening a project from inside it returns to the library
// first; a dirty document asks to discard before that navigation happens.
export async function backToLibrary(page: Page) {
  if (!(await page.locator('.editor').count())) return;
  // Specs that leave a dirty editor often install their own `once('dialog')` accept first; Playwright
  // fires handlers in registration order, so this guard is the loser of that race and must not throw.
  const acceptDiscard = (dialog: Dialog) => void dialog.accept().catch(() => {});
  page.on('dialog', acceptDiscard);
  // Addressed by class: specs that return to the library after switching the interface language have
  // already retranslated this button's accessible name.
  await page.locator('.editor-back').click();
  page.off('dialog', acceptDiscard);
  await expect(page.locator('.home')).toBeVisible();
}
// The drawer keeps the state the last interaction left it in — open after a rejected file, closed after a
// picked one — so it is opened from its own attribute instead of always clicking the summary.
export async function openHomeDrawer(page: Page) {
  const drawer = page.locator('.home-more');
  if (!(await drawer.evaluate(node => node.hasAttribute('open')))) await drawer.locator('> summary').click();
  await expect(drawer).toHaveJSProperty('open', true);
}
export async function openProject(page: Page) {
  await backToLibrary(page);
  await openHomeDrawer(page);
  await page.getByRole('button', { name: '打开项目', exact: true }).click();
  // The drawer reopens collapsed, while setup() leaves it open; specs expect one surface after a reopen.
  await openInspector(page);
}
// The redesign moved recording preparation onto the floating desktop bar and left this window only the studio,
// which a library card opens. So the recorder is reached through the clip itself, and a spec that wants a
// particular clip names it — the studio's Preview recording chips then still switch to any other clip in the list.
export async function openRecorder(page: Page, id?: string) {
  await backToLibrary(page);
  const clipId = await page.evaluate(async id => {
    const result = await window.easyshot.recordings();
    if (!result.ok) throw new Error(result.error);
    return (id ? result.value.find(clip => clip.id === id) : result.value[0])?.id;
  }, id);
  if (!clipId) throw new Error(id
    ? `openRecorder: recording ${id} is not in the library.`
    : 'openRecorder: the library holds no recording. The in-app preflight was replaced by the desktop record bar; seed a clip or drive that window with openRecordBar.');
  const card = page.locator(`.library-card.recording[data-recording-id="${clipId}"] .library-open`);
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator('.recording-editor-page .studio-rail')).toBeVisible();
}
/** The record bar is a separate desktop window, so a preflight spec addresses it instead of the app page. */
export async function openRecordBar(app: ElectronApplication, page: Page) {
  await backToLibrary(page);
  await openHomeDrawer(page);
  await page.getByRole('button', { name: '录制设置', exact: true }).click();
  await expect.poll(() => app.windows().some(candidate => candidate.url().includes('tool=record-bar'))).toBe(true);
  const bar = app.windows().find(candidate => candidate.url().includes('tool=record-bar'))!;
  await expect(bar.locator('.record-bar')).toBeVisible();
  return bar;
}
// A capture only hands the editor a new document when Open the editor after capturing is on, and that preference defaults
// to off, so specs that follow a capture into the editor turn it on before taking one.
export async function openEditorAfterCapture(page: Page) {
  await page.evaluate(async () => {
    const current = await window.easyshot.appPreferences();
    if (!current.ok) throw new Error(current.error);
    const next = await window.easyshot.setAppPreferences({
      ...current.value,
      afterCapture: { ...current.value.afterCapture, openEditor: true },
    });
    if (!next.ok) throw new Error(next.error);
  });
}
// Every capture action lives on the rail the editor hides, so a spec that still holds a document leaves
// the editor first; from the library backToLibrary is a no-op and the click is the one it always made.
export async function startCapture(page: Page, name: string) {
  await backToLibrary(page);
  if (!(await page.getByRole('button', { name, exact: true }).isVisible())) await openHomeDrawer(page);
  await page.getByRole('button', { name, exact: true }).click();
}
// The editor hides the sidebar, so history images reach the canvas through the Add images popover.
// The popover closes on any outside pointerdown, so specs call this right before each use, and the
// trigger is a <summary>, which answers to its own role rather than to a button.
// The mid-edit notice floats at top:100px centred with only its close button clickable, and that one
// pixel island can sit exactly on the popover's first row — so it is cleared before the popover opens.
export async function dismissNotice(page: Page) {
  const close = page.getByRole('button', { name: '关闭提示', exact: true });
  if (await close.isVisible().catch(() => false)) await close.click();
  await expect(page.locator('.notice')).toHaveCount(0);
}
export async function openAppendMenu(page: Page) {
  const menu = page.locator('.editor-append-menu');
  if (!(await menu.isVisible().catch(() => false))) {
    await dismissNotice(page);
    await page.locator('.editor-append > summary').click();
    await expect(menu).toBeVisible();
  }
}
// The popover's first item is the file picker the toolbar button used to open directly.
export async function appendFromFile(page: Page) {
  await openAppendMenu(page);
  await page.locator('.editor-append-menu').getByRole('button', { name: '从文件添加…', exact: true }).click();
}
export async function setAnnotationColor(page: Page, label: '标注颜色' | '对象颜色', value: string) {
  const group = page.getByRole('group', { name: `${label}设置`, exact: true });
  const summary = group.locator('summary');
  if (!(await group.getByLabel(label, { exact: true }).isVisible())) await summary.click();
  await group.getByLabel(label, { exact: true }).fill(value);
  await summary.click();
}
// setContentSize targets the app's own 1000 px minimum, but Windows rounds a window rect to whole device
// pixels, so a 1.5 scale factor reports 1001 CSS px back. These specs measure the tightest layout the app
// supports, which the platform is free to round by a pixel.
export async function setMinimumSize(app: ElectronApplication, page: Page) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
  await expect.poll(() => page.evaluate(() => Math.abs(window.innerWidth - 1000))).toBeLessThanOrEqual(1);
}
export async function finish(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await app.close(); await rm(root, { recursive: true, force: true });
}
/** Classic scroll specs drive the source list; the direct window-pick flow starts on mount. */
export async function stubDirectScroll(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('easyshot:scroll-target');
    ipcMain.handle('easyshot:scroll-target', () => ({ ok: true, value: null }));
  });
  await stubWindowFramesFromSources(app);
  await stubNativeScrollStream(app);
}
/**
 * The native macOS scroll stream captures the real display, which a spec must never read. These
 * fixtures serve synthetic frames through `desktopCapturer` instead, so the stream declines at start
 * and the product takes its thumbnail fallback — the path whose frames and read counts the specs
 * control.
 */
async function stubNativeScrollStream(app: ElectronApplication) {
  const scrollFrames = new URL('../../dist-electron/electron/scroll-frames.js', import.meta.url).href;
  await app.evaluate(({}, module) => {
    const loader = process.getBuiltinModule('module'), pathUrl = process.getBuiltinModule('url');
    const load = () => loader.createRequire(pathUrl.fileURLToPath(module))(pathUrl.fileURLToPath(module)) as Record<string, any>;
    load().ScrollFrames.prototype.start = async () => { throw new Error('合成取帧不支持原生滚动流'); };
  }, scrollFrames);
}
/**
 * Windows reads scrolling frames from the native grabber rather than the thumbnail stream every other
 * platform uses, so a synthetic `window:101:0` id has no HWND and each step answers native window capture failed before
 * the region panel can even mount. Serving `WindowFrames.frame` from the spec's own `desktopCapturer` stub
 * leaves every guard above it under test — the requested region size, the bounds compared against
 * `scrollInput.bounds` before a session starts, the 2-minute deadline and the stitch — and only moves where
 * the pixels come from, which is what the macOS and Linux product paths already do.
 */
async function stubWindowFramesFromSources(app: ElectronApplication) {
  if (process.platform !== 'win32') return;
  const scrollInput = new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href;
  const windowFrames = new URL('../../dist-electron/electron/window-frames.js', import.meta.url).href;
  await app.evaluate(({ desktopCapturer, screen }, modules) => {
    const loader = process.getBuiltinModule('module'), pathUrl = process.getBuiltinModule('url');
    const load = (href: string) => (loader.createRequire(href)(pathUrl.fileURLToPath(href)) as Record<string, any>);
    const { ScrollInput } = load(modules.scrollInput);
    const { WindowFrames } = load(modules.windowFrames);
    // Specs replace ScrollInput.prototype.bounds, so a detached instance reads the same rect the product's
    // own instance will report a moment later.
    const probe = new ScrollInput('');
    WindowFrames.prototype.frame = async function (sourceId: string, size?: { width: number; height: number }) {
      const nativeId = /^window:(\d+):\d+$/.exec(sourceId)?.[1];
      if (!nativeId) throw new Error('合成的窗口来源没有可取的帧');
      const bounds = await probe.bounds(nativeId);
      const display = screen.getDisplayMatching({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
      const extent = { width: Math.round(bounds.width * display.scaleFactor), height: Math.round(bounds.height * display.scaleFactor) };
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: size ?? extent });
      const source = sources.find(value => value.id === sourceId);
      if (!source) throw new Error('目标窗口已关闭，请停止后重新选择');
      const image = source.thumbnail, dims = image.getSize();
      if (size && (dims.width !== size.width || dims.height !== size.height)) throw new Error('窗口截图尺寸发生变化，请重新开始');
      return {
        png: image.toPNG(), ...dims,
        target: {
          bounds,
          physical: screen.dipToScreenRect(null, { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) }),
          displays: 'synthetic',
        },
      };
    };
  }, { scrollInput, windowFrames });
}
/**
 * A window id read from the stubbed desktopCapturer has no real HWND, and Windows answers that with
 * native window capture failed instead of a frame, so the region step never mounts. macOS and Linux already reach
 * the thumbnail-backed path; only the win32 branch execs the native grabber.
 */
export async function stubWindowFrame(app: ElectronApplication, width = 400, height = 300) {
  if (process.platform !== 'win32') return;
  await app.evaluate(({ ipcMain, nativeImage }, size) => {
    ipcMain.removeHandler('easyshot:frame');
    const image = nativeImage.createFromBitmap(Buffer.alloc(size.width * size.height * 4, 240), size);
    ipcMain.handle('easyshot:frame', () => ({
      ok: true,
      value: { dataUrl: image.toDataURL(), ...image.getSize() },
    }));
  }, { width, height });
}
export function ocrViewerWindow(app: ElectronApplication) {
  return app.windows().find(window => window.url().includes('ocr-viewer='));
}
export async function openRecognitionViewer(app: ElectronApplication, title = '文字识别结果') {
  await expect.poll(() => Boolean(ocrViewerWindow(app)), { timeout: 60000 }).toBe(true);
  const viewer = ocrViewerWindow(app)!;
  await viewer.waitForLoadState('domcontentloaded');
  // The toolbar shows actions only; the heading still names the window for assistive tech.
  await expect(viewer.locator('.ocr-viewer')).toBeVisible();
  await expect(viewer.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
  return viewer;
}
export function openOcrViewer(app: ElectronApplication) {
  return openRecognitionViewer(app);
}
export function openQrViewer(app: ElectronApplication) {
  return openRecognitionViewer(app, '二维码识别结果');
}
export async function closeOcrViewer(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && window.webContents.getURL().includes('ocr-viewer=')) window.close();
    }
  });
  await expect.poll(() => Boolean(ocrViewerWindow(app))).toBe(false);
}
export async function pixel(page: Page, x: number, y: number) {
  return page.getByLabel('截图编辑画布').evaluate((c, [x, y]) => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data], [x, y]);
}
export async function drag(page: Page, from: number[], to: number[], cancel: boolean | 'pointer' = false) {
  const box = await stableCanvasBox(page); if (!box) throw new Error('Missing canvas');
  const size = await page.getByLabel('截图编辑画布').evaluate(c => ({ w: (c as HTMLCanvasElement).width, h: (c as HTMLCanvasElement).height }));
  await page.mouse.move(box.x + from[0] * box.width / size.w, box.y + from[1] * box.height / size.h); await page.mouse.down();
  await page.mouse.move(box.x + to[0] * box.width / size.w, box.y + to[1] * box.height / size.h, { steps: 4 });
  if (cancel === true) await page.keyboard.press('Escape');
  if (cancel === 'pointer') await page.getByLabel('截图编辑画布').dispatchEvent('pointercancel');
  await page.mouse.up();
}

// The style strip rewraps when the selected tool needs another row, which slides the canvas down; a box
// read before that reflow maps pointer coordinates onto the wrong pixels. Poll until it stops moving.
// expect.poll does not retry a throwing predicate, so an unsettled frame reports 'moving' instead.
export async function stableCanvasBox(page: Page) {
  const canvas = page.getByLabel('截图编辑画布');
  let previous = '';
  await expect.poll(() => canvas.boundingBox().then(box => {
    if (!box) return 'missing';
    const key = [box.x, box.y, box.width, box.height].join(',');
    const stable = previous === key && previous !== '';
    previous = key;
    return stable ? 'stable' : 'moving';
  })).toBe('stable');
  return canvas.boundingBox();
}

// The inspector has no apply button: a numeric field commits when it loses focus or takes Enter,
// while typing alone leaves the value buffered.
export async function commitField(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

const settingsTabs = { general: '通用', shortcuts: '快捷键', capture: '捕捉与历史', output: '输出与历史', annotation: '标注', inbox: '收件箱', recognition: '识别', floating: '浮窗', permissions: '权限', about: '关于' } as const;
export type SettingsTab = keyof typeof settingsTabs;

export async function openSettings(page: Page, tab: SettingsTab = 'general'): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: '设置' });
  // A spec that leaves settings open to drive a field re-enters through here: a modal dialog makes the
  // trigger inert, so a second call switches the already-open tab list instead of pressing the button again.
  if (!await dialog.isVisible()) {
    // The editor hides the rail that hosts the settings trigger, and a feature dialog covers it, so ⌘, is
    // the only route that reaches settings from either. Probing the button instead races first paint.
    const blocked = await page.locator('.editor, .feature-dialog').count();
    if (blocked) await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
    else await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(dialog).toBeVisible();
  }
  if (tab !== 'general') await dialog.getByRole('tab', { name: settingsTabs[tab], exact: true }).click();
  return dialog;
}

/**
 * The redesign retired the preflight's More settings disclosure, so the recording quick-access switch is reached only
 * through Settings → Quick Access. The dialog is deliberately left open: the caller still has to drive the checkbox.
 */
export async function openRecordingQuickAccess(page: Page): Promise<Locator> {
  await backToLibrary(page);
  const toggle = (await openSettings(page, 'floating')).getByRole('checkbox', { name: '自动显示录屏快捷浮窗', exact: true });
  await expect(toggle).toBeEnabled();
  return toggle;
}

export async function closeSettings(dialog: Locator) {
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(dialog).toBeHidden();
}

// The editor hides the sidebar, so the header's more menu carries the code tools. The Add images
// popover shares the .editor-more class, so only the details that owns the menu is opened, and a
// <summary> answers to its own role rather than to a button.
export async function openMoreMenu(page: Page) {
  const more = page.locator('.editor-more:has(.editor-more-menu)');
  if (!(await more.evaluate(node => (node as HTMLDetailsElement).open))) await more.locator('summary').click();
  await expect(more.locator('.editor-more-menu')).toBeVisible();
}
export async function openCodesTool(page: Page) {
  await openMoreMenu(page);
  await page.locator('.editor-header').getByRole('button', { name: '条码与二维码工具', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '条码与二维码工具', exact: true })).toBeVisible();
}

export async function chooseAppearance(page: Page, preference: 'system' | 'light' | 'dark') {
  const dialog = await openSettings(page);
  const control = dialog.getByLabel('应用外观', { exact: true });
  await expect(control).toBeEnabled();
  await control.selectOption(preference);
  await expect(control).toHaveValue(preference);
  await expect(control).toBeEnabled();
  await closeSettings(dialog);
}

export async function setAutoQuickAccess(page: Page, enabled: boolean) {
  const dialog = await openSettings(page, 'floating');
  const checkbox = dialog.getByRole('checkbox', { name: '自动显示截图快捷浮窗' });
  await expect(checkbox).toBeEnabled();
  if (enabled) await checkbox.check(); else await checkbox.uncheck();
  await closeSettings(dialog);
}

// The inspector carries one panel at a time: the background replaces Export settings and the layer list.
// The Balance the padding automatically action that used to prove the swap is gone, so the gate reads the panel's own
// heading and the frame section that now sits under it.
export async function openBackgroundPanel(page: Page) {
  const toggle = page.getByRole('button', { name: '背景与留白', exact: true });
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.inspector-bg-heading')).toBeVisible();
  await expect(page.locator('.frame-controls')).toBeVisible();
}
export async function closeBackgroundPanel(page: Page) {
  await page.getByRole('button', { name: '关闭背景面板', exact: true }).click();
  await expect(page.getByLabel('导出宽度', { exact: true })).toBeVisible();
}
// The redesign removed the Save PNG/JPEG button from the export panel: writing a file is ⌘/Ctrl S now,
// which the panel's own fine print names as the only thing the export sizing affects.
export async function saveImageFile(page: Page) {
  // The keydown handler drops ⌘/Ctrl S while an action runs — the same `busy` that disables Save project — and a
  // capture that lands in the editor is still retaining its history when the dimensions first render, so the
  // shortcut is pressed once the app is listening rather than hoping the keystroke arrives late.
  await expect(page.getByRole('button', { name: '保存项目', exact: true })).toBeEnabled();
  // The global shortcut answers from anywhere except a field — the export panel's own inputs being the one
  // exception it grants — so focus leaves any other field first, the way clicking the old button did.
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest('.image-export-controls')
      && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement)) active.blur();
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
}

// Overlay actions only accept pointer events while their card is hovered, and Playwright
// hit-tests the click point before it ever moves the mouse, so it lands on the image below.
export async function tapHoverRevealed(button: Locator) {
  await button.hover({ force: true });
  await button.click();
}

// Fine print now lives behind an ⓘ trigger, revealed by focus and portalled to the body.
export async function revealInfoTip(page: Page, label = '说明'): Promise<Locator> {
  const trigger = page.getByRole('button', { name: label, exact: true });
  await expect(trigger).toBeVisible();
  await trigger.focus();
  return page.getByRole('tooltip');
}

// The bubble is React-controlled, so it only closes when its trigger loses focus.
export async function hideInfoTip(page: Page, label = '说明') {
  await page.getByRole('button', { name: label, exact: true }).evaluate(trigger => trigger.blur());
}
