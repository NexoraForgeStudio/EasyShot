import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { backToLibrary, setup, finish, openSettings, closeSettings, tapHoverRevealed } from './annotation-fixture';
import { commitRegionSelection, openRecordBar, openRegionSelection, startRecording, stopRecording } from './recorder-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

async function publish(page: Page, png: string, name: string) {
  return page.evaluate(async ({ png, name }) => {
    const image = await window.easyshot.retainImage(png, name);
    if (!image.ok) throw new Error(image.error);
    const sent = await window.easyshot.sendQuickAccess(png, name, image.value.id);
    if (!sent.ok) throw new Error(sent.error);
    return image.value;
  }, { png, name });
}
async function quickWindow(app: ElectronApplication, page: Page) {
  await expect.poll(() => app.windows().length).toBe(2);
  return app.windows().find(window => window !== page)!;
}
async function idle(quick: Page) {
  if (await quick.evaluate(() => !document.hidden)) {
    await quick.mouse.move(-10, -10);
    await expect.poll(() => quick.locator('main').evaluate(element => element.matches(':hover'))).toBe(false);
  }
  await quick.evaluate(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const result = await window.easyshot.quickAccessActivity(false, true);
    if (!result.ok) throw new Error(result.error);
  });
}

test('session recovery restores dismissed and cleared cards but cannot resurrect a replaced unredacted image', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  // The restore action lives on the capture rail the editor hides, so this scenario plays out in the library.
  await backToLibrary(page);
  try {
    const restore = page.getByRole('button', { name: '恢复最近关闭浮层', exact: true });
    await expect(restore).toHaveCount(0);
    expect((await page.evaluate(() => window.easyshot.quickAccessActivity(false))).ok).toBe(false);
    const first = await publish(page, project.document.source, 'Recover A');
    await publish(page, project.document.source, 'Recover B');
    await publish(page, project.document.source, 'Recover C');
    let quick = await quickWindow(app, page);
    await tapHoverRevealed(quick.getByRole('article', { name: 'Recover B', exact: true }).getByRole('button', { name: '移出', exact: true }));
    await expect(restore).toBeEnabled();
    await quick.getByRole('button', { name: '清空快捷浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await restore.click(); quick = await quickWindow(app, page);
    await expect(quick.getByRole('article')).toHaveCount(3);
    await expect(restore).toHaveCount(0);
    await tapHoverRevealed(quick.getByRole('article', { name: 'Recover A', exact: true }).getByRole('button', { name: '移出', exact: true }));
    expect((await page.evaluate(({ png, id }) => window.easyshot.sendQuickAccess(png, 'Rendered A', id), { png: project.document.source, id: first.id })).ok).toBe(true);
    await expect(restore).toHaveCount(0);
    await expect(quick.getByRole('article')).toHaveCount(3);
    await expect(quick.getByRole('article', { name: 'Recover A', exact: true })).toHaveCount(0);
    await quick.getByRole('button', { name: '清空快捷浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.getMenuItemById('quick-restore')!;
      if (!item.enabled) throw new Error('Restore menu is incorrectly disabled'); item.click();
    });
    quick = await quickWindow(app, page);
    await expect(quick.getByRole('article')).toHaveCount(3);
    await expect(quick.getByRole('article', { name: 'Rendered A', exact: true })).toBeVisible();
    for (let i = 0; i < 8; i++) await publish(page, project.document.source, `Capacity ${i}`);
    expect(await page.evaluate(() => window.easyshot.quickAccessRestoreCount())).toEqual({ ok: true, value: 5 });
    await expect(quick.getByRole('article')).toHaveCount(5);
    const remembered = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!;
      const bounds = window.getBounds(); window.setPosition(bounds.x - 24, bounds.y); return window.getBounds();
    });
    await quick.getByRole('button', { name: '清空快捷浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await restore.click(); quick = await quickWindow(app, page);
    await expect(quick.getByRole('article')).toHaveCount(5);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds())).toEqual(remembered);
  } finally { await finish(app, root); }
});

test('size, idle and swipe preferences persist atomically, clamp to changed work areas and do not persist media indexes', async ({}, info) => {
  const initial = await setup(false, false, []); let { app, page } = initial; const { root, project } = initial;
  try {
    await publish(page, project.document.source, 'Preferences');
    const quick = await quickWindow(app, page);
    const preferences = await openSettings(page, 'floating');
    await preferences.getByLabel('快捷浮窗尺寸', { exact: true }).selectOption('large');
    await preferences.getByLabel('自动关闭闲置项', { exact: true }).selectOption('10');
    await preferences.getByLabel('启用滑动移出', { exact: true }).check();
    await preferences.getByRole('button', { name: '保存快捷浮窗偏好', exact: true }).click();
    await expect(preferences.getByRole('status').filter({ hasText: '已保存快捷浮窗偏好' })).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds().width)).toBe(244);
    await expect(quick.locator('.quick-card-media[data-quick-swipe]')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('quick-access-preferences.png') });
    await quick.screenshot({ path: info.outputPath('quick-access-large-swipe.png') });
    expect((await quick.evaluate(() => window.easyshot.setQuickAccessPreferences({ size: 'small', autoCloseSeconds: 0, swipeToDismiss: false }))).ok).toBe(false);
    const settings = join(root, 'quick-access/settings.json'), saved = await readFile(settings);
    await rm(settings); await mkdir(settings);
    await preferences.getByLabel('快捷浮窗尺寸', { exact: true }).selectOption('small');
    await preferences.getByRole('button', { name: '保存快捷浮窗偏好', exact: true }).click();
    await expect(preferences.getByRole('alert')).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds().width)).toBe(244);
    await rm(settings, { recursive: true }); await writeFile(settings, saved);
    await app.evaluate(({ screen, BrowserWindow }) => {
      const display = screen.getPrimaryDisplay(), small = { ...display, workArea: { x: 0, y: 24, width: 300, height: 500 } };
      screen.getDisplayMatching = () => small;
      screen.emit('display-metrics-changed', {}, small, ['workArea']);
      const bounds = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds();
      if (bounds.x < 0 || bounds.y < 24 || bounds.x + bounds.width > 300 || bounds.y + bounds.height > 524) throw new Error('Window escaped the changed work area');
    });
    await closeSettings(preferences);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } }); page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '恢复最近关闭浮层', exact: true })).toHaveCount(0);
    const persisted = await page.evaluate(() => window.easyshot.quickAccessPreferences());
    expect(persisted).toEqual({ ok: true, value: { size: 'large', autoCloseSeconds: 10, swipeToDismiss: true, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, actions: ['edit', 'copy', 'save', 'pin'], maxEntries: 5, anchor: 'bottom-right' } });
    expect(Object.keys(JSON.parse(await readFile(settings, 'utf8'))).sort()).toEqual(['enabled', 'preferences', 'recordingEnabled']);
    expect(app.windows()).toHaveLength(1);
  } finally { await finish(app, root); }
});

test('idle expiry pauses during interaction, native file requests and hidden capture windows, then permits recovery', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  // The restore action lives on the capture rail the editor hides, so this scenario plays out in the library.
  await backToLibrary(page);
  try {
    expect((await page.evaluate(() => window.easyshot.setQuickAccessPreferences({ size: 'medium', autoCloseSeconds: 5, swipeToDismiss: false }))).ok).toBe(true);
    await publish(page, project.document.source, 'Expiry');
    const quick = await quickWindow(app, page);
    // Keep the host cursor outside the owned fixture while preserving native visibility/focus.
    await app.evaluate(({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!;
      const left = Math.min(...screen.getAllDisplays().map(display => display.bounds.x));
      window.setPosition(left - window.getBounds().width - 100, window.getBounds().y);
    });
    await quick.getByRole('button', { name: '保存 PNG', exact: true }).hover({ force: true });
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.focus());
    await quick.getByRole('button', { name: '保存 PNG', exact: true }).focus();
    await quick.locator('main').dispatchEvent('pointerout');
    expect(await quick.evaluate(() => document.hasFocus() && document.activeElement?.getAttribute('aria-label') === '保存 PNG')).toBe(true);
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = () => new Promise(resolve => { Reflect.set(globalThis, '__quickSaveCancel', () => resolve({ canceled: true, filePath: undefined })); });
    });
    await tapHoverRevealed(quick.getByRole('button', { name: '保存 PNG', exact: true }));
    await expect.poll(() => app.evaluate(() => typeof Reflect.get(globalThis, '__quickSaveCancel'))).toBe('function');
    await idle(quick);
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    await app.evaluate(() => Reflect.get(globalThis, '__quickSaveCancel')());
    await expect(quick.getByRole('button', { name: '保存 PNG', exact: true })).toBeEnabled();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.hide());
    await idle(quick);
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.showInactive());
    await expect.poll(() => quick.evaluate(() => document.hidden)).toBe(false);
    await idle(quick);
    await expect.poll(() => app.windows().length, { timeout: 7000 }).toBe(1);
    await expect(page.getByRole('button', { name: '恢复最近关闭浮层', exact: true })).toBeEnabled();
    expect((await page.evaluate(() => window.easyshot.restoreQuickAccess())).ok).toBe(true);
    await expect((await quickWindow(app, page)).getByRole('article')).toHaveCount(1);
  } finally { await finish(app, root); }
});

test('dedicated swipe controls reject short, cancelled and vertical gestures without hijacking image file drag', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    expect((await page.evaluate(() => window.easyshot.setQuickAccessPreferences({ size: 'medium', autoCloseSeconds: 0, swipeToDismiss: true }))).ok).toBe(true);
    for (let i = 0; i < 4; i++) await publish(page, project.document.source, `Swipe ${i}`);
    const quick = await quickWindow(app, page), bar = quick.locator('.quick-card-media[data-quick-swipe]').first();
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.webContents;
      contents.startDrag = () => {};
    });
    const bounds = await bar.boundingBox(); if (!bounds) throw new Error('Swipe bar missing');
    const x = bounds.x + 20, y = bounds.y + bounds.height / 2;
    await quick.mouse.move(x, y); await quick.mouse.down(); await quick.mouse.move(x + 40, y); await quick.mouse.up();
    await expect(quick.getByRole('article')).toHaveCount(4);
    await quick.mouse.move(x, y); await quick.mouse.down(); await quick.mouse.move(x + 130, y);
    await bar.dispatchEvent('pointercancel'); await quick.mouse.up();
    await expect(quick.getByRole('article')).toHaveCount(4);
    await quick.mouse.move(x, y); await quick.mouse.down(); await quick.mouse.move(x + 130, y); await quick.mouse.up();
    await expect(quick.getByRole('article')).toHaveCount(3);
    await bar.dispatchEvent('wheel', { deltaX: 0, deltaY: 150, deltaMode: 0 });
    await expect(quick.getByRole('article')).toHaveCount(3);
    await bar.dispatchEvent('wheel', { deltaX: -120, deltaY: 0, deltaMode: 0 });
    await expect(quick.getByRole('article')).toHaveCount(2);
    await bar.dispatchEvent('wheel', { deltaX: -120, deltaY: 0, deltaMode: 0 });
    await expect(quick.getByRole('article')).toHaveCount(2);
    const source = await quick.getByRole('article').first().getByRole('img').getAttribute('draggable');
    expect(source).toBe('true');
  } finally { await finish(app, root); }
});

test('session restore reopens playable WebM snapshots and reports expired cache references explicitly', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    expect((await page.evaluate(id => window.easyshot.sendRecordingQuickAccess(id), clip.id)).ok).toBe(true);
    let quick = await quickWindow(app, page);
    await tapHoverRevealed(quick.getByRole('button', { name: '移出', exact: true }));
    await expect.poll(() => app.windows().length).toBe(1);
    expect((await page.evaluate(id => window.easyshot.deleteRecording(id), clip.id)).ok).toBe(true);
    expect((await page.evaluate(() => window.easyshot.restoreQuickAccess())).ok).toBe(true);
    quick = await quickWindow(app, page);
    await expect.poll(() => quick.locator('video').evaluate(video => video.videoWidth)).toBe(320);
    await expect(quick.getByRole('button', { name: '保存 PNG', exact: true })).toHaveCount(0);
    await quick.getByRole('button', { name: '清空快捷浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await rm(join(root, 'quick-access/video-drag', `${clip.id}.webm`));
    const result = await page.evaluate(() => window.easyshot.restoreQuickAccess());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('失效');
    await expect(page.getByRole('button', { name: '恢复最近关闭浮层', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('playback and a native drag handoff pause expiry until playback stops and the user returns', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    expect((await page.evaluate(() => window.easyshot.setQuickAccessPreferences({ size: 'medium', autoCloseSeconds: 5, swipeToDismiss: false }))).ok).toBe(true);
    expect((await page.evaluate(id => window.easyshot.sendRecordingQuickAccess(id), clip.id)).ok).toBe(true);
    const quick = await quickWindow(app, page);
    await idle(quick);
    await quick.locator('video').evaluate(async video => { video.loop = true; await video.play(); });
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    expect(await quick.locator('video').evaluate(video => video.paused)).toBe(false);
    await quick.locator('video').evaluate(video => video.pause());
    await idle(quick);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.webContents;
      contents.startDrag = item => { Reflect.set(globalThis, '__quickDragPath', item.file); };
    });
    const dragged = await quick.evaluate(async () => {
      const data = await window.easyshot.toolWindowData();
      if (!data.ok) throw new Error(data.error);
      return window.easyshot.quickAccessAction('drag', data.value.quick![0].id);
    });
    expect(dragged.ok).toBe(true);
    expect(await app.evaluate(() => Reflect.get(globalThis, '__quickDragPath'))).toBe(join(root, 'quick-access/video-drag', `${clip.id}.webm`));
    await page.waitForTimeout(5200);
    expect(app.windows()).toHaveLength(2);
    await idle(quick);
    await expect.poll(() => app.windows().length, { timeout: 7000 }).toBe(1);
  } finally { await finish(app, root); }
});

test('capture selection and desktop recording block restore and retain hidden idle items until capture ends', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await publish(page, project.document.source, 'Closed before capture');
    let quick = await quickWindow(app, page);
    await tapHoverRevealed(quick.getByRole('button', { name: '移出', exact: true }));
    await expect.poll(() => app.windows().length).toBe(1);
    expect((await page.evaluate(() => window.easyshot.setQuickAccessPreferences({ size: 'medium', autoCloseSeconds: 5, swipeToDismiss: false }))).ok).toBe(true);
    await publish(page, project.document.source, 'Capture survivor');
    quick = await quickWindow(app, page);
    await idle(quick);
    // A region recording checks the captured source against the display it was selected on, so the stubbed
    // screen has to be photographed at its own aspect ratio rather than with the project's 400 × 300 image.
    const size = await app.evaluate(({ screen }) => { const display = screen.getAllDisplays()[0]; return { width: display.size.width, height: display.size.height }; });
    const shot = await page.evaluate(size => {
      const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
      const context = canvas.getContext('2d')!; context.fillStyle = '#f4f4f5'; context.fillRect(0, 0, size.width, size.height);
      return canvas.toDataURL();
    }, size);
    await app.evaluate(({ desktopCapturer, systemPreferences, screen, nativeImage }, png) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const displays = screen.getAllDisplays();
      // captureScreenFrames() asks for one frame per distinct *native* display size and matches every
      // source back to its display id, so a stub that only answers for the first display leaves the
      // second one without a frame and the overlay refuses to open.
      desktopCapturer.getSources = async options => displays.map((display, index) => {
        const thumbnail = nativeImage.createFromDataURL(png);
        return {
          id: `screen:quick-lifecycle:${index}`, name: 'Lifecycle screen', display_id: String(display.id),
          appIcon: null,
          thumbnail: options.thumbnailSize ? thumbnail.resize(options.thumbnailSize) : thumbnail,
        };
      });
    }, shot);
    await page.evaluate(async size => {
      // The captured source must keep the aspect ratio of the display the region was drawn on, so the stub
      // photographs a scaled-down screen rather than an arbitrary 320 × 180 canvas.
      const width = Math.min(640, size.width), height = Math.max(1, Math.round(size.height * Math.min(640, size.width) / size.width));
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        canvas.getContext('2d')!.fillRect(0, 0, width, height);
        return canvas.captureStream(15);
      };
      const current = await window.easyshot.recordingPreferences();
      if (!current.ok) throw new Error(current.error);
      const saved = await window.easyshot.setRecordingPreferences({ ...current.value, countdownSeconds: 0 });
      if (!saved.ok) throw new Error(saved.error);
    }, size);
    // Selection and transport both live on the desktop bars now, so the pending selection this
    // scenario has to observe is the region overlay the Area tile opens, not a page inside the app window.
    const bar = await openRecordBar(app, page);
    const overlay = await openRegionSelection(app, bar);
    expect((await page.evaluate(() => window.easyshot.restoreQuickAccess())).ok).toBe(false);
    expect(await page.evaluate(() => window.easyshot.quickAccessRestoreCount())).toEqual({ ok: true, value: 0 });
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('quick-restore')!.enabled)).toBe(false);
    await page.waitForTimeout(5200);
    expect(quick.isClosed()).toBe(false);
    await commitRegionSelection(app, bar, overlay);
    const controls = await startRecording(app, bar);
    // The panel is hidden by the recording state change, which lands a tick after the transport window
    // appears; poll instead of sampling the visibility at one arbitrary moment.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => {
      const panel = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗');
      return Boolean(panel && panel.isVisible());
    })).toBe(false);
    expect((await page.evaluate(() => window.easyshot.restoreQuickAccess())).ok).toBe(false);
    await page.waitForTimeout(5200);
    expect(quick.isClosed()).toBe(false);
    await stopRecording(app, page, controls);
    await expect(quick.getByRole('article', { name: 'Capture survivor', exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.easyshot.restoreQuickAccess())).ok).toBe(true);
    await expect(quick.getByRole('article')).toHaveCount(2);
  } finally { await finish(app, root); }
});

test('the collapsed pill is draggable and expands where it was dropped instead of snapping back', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await publish(page, project.document.source, 'Draggable pill');
    const quick = await quickWindow(app, page);
    const panel = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds());
    await quick.getByRole('button', { name: '临时折叠浮窗', exact: true }).click();
    const pill = quick.getByRole('button', { name: '展开快捷浮窗（1 项）', exact: true });
    await expect(pill).toBeVisible();
    const collapsed = await panel();
    expect(collapsed.height).toBeLessThan(60);
    // The pointer drag in the renderer reports screen deltas; this is the same channel it uses.
    expect((await quick.evaluate(() => window.easyshot.quickAccessMove(-30, -50))).ok).toBe(true);
    await expect.poll(async () => (await panel()).x).toBe(collapsed.x - 30);
    const moved = await panel();
    expect(moved.y).toBe(collapsed.y - 50);
    // Expanding restores the remembered panel around the pill's new place, not its old one. The
    // window manager reports the pill a pixel taller or shorter depending on where it sits, so the
    // shared bottom edge is compared with a tolerance instead of exactly.
    await pill.click();
    await expect.poll(async () => (await panel()).height).toBeGreaterThan(40);
    await expect.poll(async () => {
      const bounds = await panel();
      return [bounds.x, Math.abs(bounds.y + bounds.height - (moved.y + moved.height)) <= 4];
    }).toEqual([moved.x, true]);
    // A drag past the edge keeps the whole pill on the monitor it was dragged on.
    await quick.getByRole('button', { name: '临时折叠浮窗', exact: true }).click();
    await expect(pill).toBeVisible();
    expect((await quick.evaluate(() => window.easyshot.quickAccessMove(10000, 10000))).ok).toBe(true);
    const clamped = await panel();
    const area = await app.evaluate(({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.getTitle() === 'EasyShot 快捷浮窗')!;
      return screen.getDisplayMatching(window.getBounds()).workArea;
    });
    // Windows reports the transparent window a pixel taller than the requested 40pt pill, so the
    // bottom edge may land one pixel past the work area even though the clamp itself is exact.
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(area.x + area.width);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(area.y + area.height + 2);
    expect(clamped.width).toBeGreaterThan(100);
    // A non-numeric delta is refused instead of teleporting the pill.
    expect(await quick.evaluate(() => window.easyshot.quickAccessMove(Number.NaN, 0))).toEqual({ ok: false, error: '无效的浮窗位移' });
  } finally { await finish(app, root); }
});

test('a drag never inflates the pill, however many move steps the pointer reports', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    await publish(page, project.document.source, 'Pill stays small');
    const quick = await quickWindow(app, page);
    const panel = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'EasyShot 快捷浮窗')!.getBounds());
    await quick.getByRole('button', { name: '临时折叠浮窗', exact: true }).click();
    await expect(quick.getByRole('button', { name: '展开快捷浮窗（1 项）', exact: true })).toBeVisible();
    const start = await panel();
    // A real pointer reports dozens of moves per second, and the window manager reports a 40pt-tall
    // transparent window one point taller than requested. Re-applying that measured rectangle made
    // the pill grow a point per step until the panel looked like one big empty card.
    for (let step = 0; step < 30; step++) {
      expect((await quick.evaluate(() => window.easyshot.quickAccessMove(-4, -3))).ok).toBe(true);
    }
    const end = await panel();
    expect(end.width).toBe(start.width);
    expect(Math.abs(end.height - start.height)).toBeLessThanOrEqual(2);
    expect(end.x).toBe(start.x - 120);
    expect(end.y).toBe(start.y - 90);
  } finally { await finish(app, root); }
});
