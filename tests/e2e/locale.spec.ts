import { expect, test, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { backToLibrary, finish, openAppendMenu, openHomeDrawer, openRecorder, setAutoQuickAccess, setup } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

// The suite pins EASYSHOT_LOCALE=zh-CN in global setup, so an unset preference has to read as Chinese.
const shell = {
  'zh-CN': { language: '界面语言', close: '关闭设置', trigger: '设置', tabs: ['通用', '捕捉与历史', '收件箱', '识别', '浮窗', '权限', '关于'] },
  en: { language: 'Language', close: 'Close settings', trigger: 'Settings', tabs: ['General', 'Capture & History', 'Inbox', 'Recognition', 'Quick Access', 'Permissions', 'About'] },
} as const;
type LocaleName = keyof typeof shell;

// Other settings specs navigate by Chinese labels, so this one closes by whichever language is live.
async function close(dialog: Locator, locale: LocaleName) {
  await dialog.getByRole('button', { name: shell[locale].close, exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function open(page: Page, locale: LocaleName) {
  // The sidebar trigger is translated with the rest of the main window, so the click depends on the
  // live language. Inside the editor the sidebar is hidden, and ⌘, opens the same dialog.
  const trigger = page.getByRole('button', { name: shell[locale].trigger, exact: true });
  // Probing the trigger's visibility would race a window that is still painting its first frame.
  if (await page.locator('.editor').count()) await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  else await trigger.click();
  await expect(page.getByRole('dialog', { name: locale === 'zh-CN' ? '设置' : 'Settings' })).toBeVisible();
  // Scoped by class, because the dialog's own accessible name is what the language switch changes.
  return page.locator('.settings-dialog');
}

async function choose(page: Page, from: LocaleName, to: LocaleName | 'system') {
  const dialog = await open(page, from);
  await dialog.getByLabel(shell[from].language, { exact: true }).selectOption(to);
  await close(dialog, to === 'zh-CN' ? 'zh-CN' : 'en');
}

async function expectShell(dialog: Locator, locale: LocaleName) {
  for (const label of shell[locale].tabs) await expect(dialog.getByRole('tab', { name: label, exact: true })).toBeVisible();
  for (const absent of shell[locale === 'zh-CN' ? 'en' : 'zh-CN'].tabs) {
    await expect(dialog.getByRole('tab', { name: absent, exact: true })).toHaveCount(0);
  }
}

// A restart keeps the data directory; finish() would delete it and erase the stored language.
async function restart(previous: ElectronApplication, root: string) {
  await previous.close();
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  return { app, page: await app.firstWindow() };
}

// English is chosen before the studio opens, and the studio itself is opened by clip id, the one
// string the data and the interface share whatever language the catalog renders in.
async function openStudio(page: Page) {
  const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
  await choose(page, 'zh-CN', 'en');
  const notice = page.locator('.notice');
  if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();
  // The studio is reached through the clip's own library card, whose id the interface language cannot change.
  await openRecorder(page, clip.id);
  const studio = page.locator('.studio-shell');
  await expect(studio).toBeVisible();
  return { clip, studio };
}

test('the language follows the system until it is chosen, then retranslates a live window and survives a restart', async ({}, info) => {
  const { app, page, root } = await setup();
  let live = app;
  try {
    const first = await open(page, 'zh-CN');
    await expect(first.getByLabel(shell['zh-CN'].language, { exact: true })).toHaveValue('system');
    await expectShell(first, 'zh-CN');
    await close(first, 'zh-CN');
    expect((await readdir(root)).includes('locale.json')).toBe(false);

    // The same open dialog changes language in place, which is the broadcast, not a reload.
    const liveDialog = await open(page, 'zh-CN');
    // The menu bar and the tray are native and live in the main process; they follow the same broadcast.
    const menuLabel = (id: string) => app.evaluate(({ Menu }, item: string) => Menu.getApplicationMenu()?.getMenuItemById(item)?.label ?? '', id);
    expect(await menuLabel('capture')).toBe('捕捉');
    expect(await menuLabel('capture-region')).toBe('框选截图');
    expect(await menuLabel('pins')).toBe('贴图与浮窗');
    await liveDialog.getByLabel(shell['zh-CN'].language, { exact: true }).selectOption('en');
    await expectShell(liveDialog, 'en');
    expect(await menuLabel('capture')).toBe('Capture');
    expect(await menuLabel('capture-region')).toBe('Capture selection');
    expect(await menuLabel('pins')).toBe('Stickers & Panels');
    expect(await menuLabel('quick-restore')).toBe('Restore recently closed panels');
    expect(await menuLabel('quit')).toBe('Quit EasyShot');
    await liveDialog.screenshot({ path: info.outputPath('settings-live-english.png') });
    await close(liveDialog, 'en');
    expect(JSON.parse(await readFile(join(root, 'locale.json'), 'utf8'))).toEqual({ version: 1, preference: 'en' });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    const restarted = await restart(live, root); live = restarted.app;
    await expect(restarted.page.locator('html')).toHaveAttribute('lang', 'en');
    const afterRestart = await open(restarted.page, 'en');
    await expect(afterRestart.getByLabel(shell.en.language, { exact: true })).toHaveValue('en');
    await expectShell(afterRestart, 'en');
    await close(afterRestart, 'en');

    // Choosing Chinese again is reachable from the English shell, so a wrong turn is never a trap.
    await choose(restarted.page, 'en', 'zh-CN');
    expect(JSON.parse(await readFile(join(root, 'locale.json'), 'utf8'))).toEqual({ version: 1, preference: 'zh-CN' });
    const chinese = await open(restarted.page, 'zh-CN');
    await expectShell(chinese, 'zh-CN');
    await close(chinese, 'zh-CN');
  } finally { await finish(live, root); }
});

test('a damaged language file is reported, never overwritten, and the interface falls back to the system language', async ({}, info) => {
  const cases: { label: string; body: string; expect: RegExp }[] = [
    { label: 'corrupt', body: '{ not json', expect: /损坏/ },
    { label: 'version', body: JSON.stringify({ version: 2, preference: 'en' }), expect: /版本或格式无效/ },
    { label: 'unknown-key', body: JSON.stringify({ version: 1, preference: 'en', extra: true }), expect: /版本或格式无效/ },
  ];
  for (const item of cases) {
    const root = await mkdtemp(join(tmpdir(), 'easyshot-locale-damage-'));
    await writeFile(join(root, 'locale.json'), item.body);
    const launched = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    try {
      const page = await launched.firstWindow();
      // The window still works, in the pinned system language, and the file stays for recovery.
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      const dialog = await open(page, 'zh-CN');
      await expectShell(dialog, 'zh-CN');
      await expect(dialog.getByLabel(shell['zh-CN'].language, { exact: true })).toHaveValue('system');
      await expect(dialog.locator('.appearance-error').filter({ hasText: '界面语言' })).toContainText(item.expect);
      await page.screenshot({ path: info.outputPath(`settings-locale-${item.label}.png`) });
      await close(dialog, 'zh-CN');
      // A damaged file must not be answered with a write that discards what the user had.
      expect(await readFile(join(root, 'locale.json'), 'utf8')).toBe(item.body);
    } finally { await finish(launched, root); }
  }
});

// Each tab has to read entirely in English: a half-converted panel is the failure mode this suite cares about.
const englishTabContent: Record<string, string[]> = {
  'General': ['Language', 'Appearance', 'System shortcuts'],
  'Capture & History': ['Default screenshot options', 'Automatic history retention', 'Preview and save preferences'],
  'Recognition': ['Offline text languages (choose at least one)', 'After text recognition', 'Save recognition preferences'],
  'Quick Access': ['Panel display and lifecycle', 'Quick Access panel size', 'Save Quick Access preferences'],
  'Permissions': ['Screen Recording', 'Storage location', 'Refresh status'],
  'About': ['On your machine first', 'Storage location'],
};

test('every settings tab reads as English, including its labels, tooltips and select options', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await choose(page, 'zh-CN', 'en');
    const dialog = await open(page, 'en');
    for (const [tab, expected] of Object.entries(englishTabContent)) {
      await dialog.getByRole('tab', { name: tab, exact: true }).click();
      for (const label of expected) await expect(dialog.getByText(label).first()).toBeVisible();
      // Everything still in Han script has to sit inside one of the deliberately native subtrees:
      // the OCR language list and the two pickers that offer Simplified Chinese / English as their own values.
      const leftovers = await dialog.evaluate((node: HTMLElement) => {
        const clone = node.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('.recognition-languages, .appearance-controls select').forEach(item => item.remove());
        const found = new Set<string>();
        const add = (value: string | null) => { if (value && /[一-鿿]/.test(value)) found.add(value.trim()); };
        add(clone.textContent);
        for (const element of clone.querySelectorAll<HTMLElement>('*')) {
          for (const attribute of ['aria-label', 'title', 'placeholder']) add(element.getAttribute(attribute));
        }
        return [...found];
      });
      expect(leftovers, tab).toEqual([]);
      // Tooltip bodies are portalled to <body>, where the untranslated main window also keeps its own,
      // so each one is opened from its trigger inside this dialog and read through aria-describedby.
      const tips = dialog.locator('.info-tip-trigger');
      for (let index = await tips.count(); index-- > 0;) {
        const tip = tips.nth(index);
        await tip.focus();
        const describedBy = await tip.getAttribute('aria-describedby');
        expect(describedBy, `${tab} tooltip ${index}`).toBeTruthy();
        const bubble = page.locator(`[id="${describedBy}"]`);
        await expect(bubble).toBeVisible();
        expect((await bubble.textContent()) ?? '', `${tab} tooltip ${index}`).not.toMatch(/[一-鿿]/);
      }
      await dialog.getByRole('tab', { name: tab, exact: true }).focus();
      await dialog.screenshot({ path: info.outputPath(`settings-english-${tab.toLowerCase().replace(/[^a-z]+/g, '-')}.png`) });
    }
    await close(dialog, 'en');
  } finally { await finish(app, root); }
});

// Everything a window shows that should be English: its text plus the three label attributes.
// `skip` removes subtrees that hold the user's own data (file names, window titles), which is content
// the main process names, not interface text.
async function noChinese(locator: Locator, skip = '') {
  return locator.evaluate((node: HTMLElement, remove: string) => {
    const clone = node.cloneNode(true) as HTMLElement;
    if (remove) clone.querySelectorAll(remove).forEach(item => item.remove());
    const found = new Set<string>();
    const add = (value: string | null) => { if (value && /[一-鿿]/.test(value)) found.add(value.trim()); };
    add(clone.textContent);
    for (const element of clone.querySelectorAll<HTMLElement>('*')) {
      for (const attribute of ['aria-label', 'title', 'placeholder']) add(element.getAttribute(attribute));
    }
    return [...found];
  }, skip);
}

// A capture overlay only exists once a mocked display can be sampled, and it is a separate native
// window, so its language comes from the tool-window catalogue rather than from the main window.
test('the record bar and the region picker read as English, with their HUD, precision panel and tooltip', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    // The shared fixture drives the settings panel by its Chinese labels, so it runs before the switch.
    await setAutoQuickAccess(page, false);
    const frame = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d')!, pixels = context.createImageData(400, 300);
      for (let index = 0; index < pixels.data.length; index += 4) { pixels.data[index] = 60; pixels.data[index + 1] = 120; pixels.data[index + 2] = 200; pixels.data[index + 3] = 255; }
      context.putImageData(pixels, 0, 0); return canvas.toDataURL();
    });
    await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage, screen }, image: string) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const original = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...original, id: 701, bounds: { x: 0, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 1 }];
      // Assigned from a variable, and cast on the way out: these typings demand appIcon: NativeImage
      // while a screen source really returns null, which is exactly the branch the tiles must cover.
      const oneScreen = [{ id: 'screen:701:0', display_id: '701', name: 'One scale', appIcon: null, thumbnail: nativeImage.createFromDataURL(image) }];
      desktopCapturer.getSources = async options => options.types.includes('screen')
        ? oneScreen as unknown as Awaited<ReturnType<typeof desktopCapturer.getSources>> : [];
    }, frame);
    await choose(page, 'zh-CN', 'en');
    const toolWindow = async (kind: string) => {
      // app.windows() drops a window as soon as it closes, and Page has no isDestroyed().
      for (const candidate of app.windows()) {
        if (candidate === page) continue;
        const data = await candidate.evaluate(() => window.easyshot.toolWindowData());
        if (data.ok && data.value.kind === kind) return candidate;
      }
      throw new Error(`No ${kind} tool window opened`);
    };
    const waitForTool = async (kind: string) => {
      // A predicate that throws never retries, so a window that is not there yet reads as undefined.
      await expect.poll(() => toolWindow(kind).catch(() => undefined), `the ${kind} window`).toBeDefined();
      return toolWindow(kind);
    };

    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('record-bar')!.click());
    const recordBar = await waitForTool('record-bar');
    await expect(recordBar.getByRole('button', { name: 'Close the recording toolbar' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Screenshot' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Record the entire screen' })).toHaveAttribute('aria-pressed', 'true');
    await expect(recordBar.getByRole('button', { name: 'Record an area' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Record a window' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Camera picture-in-picture: Off' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Microphone: Off' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'System audio: Off' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Recording options' })).toBeVisible();
    await expect(recordBar.getByRole('button', { name: 'Start recording video' })).toBeVisible();
    expect(await noChinese(recordBar.locator('.record-bar')), 'record bar').toEqual([]);
    await recordBar.screenshot({ path: info.outputPath('record-bar-english.png') });
    await recordBar.getByRole('button', { name: 'Recording options' }).click();
    await expect(recordBar.getByRole('dialog', { name: 'Recording options' })).toBeVisible();
    expect(await noChinese(recordBar.locator('.record-bar')), 'record bar options').toEqual([]);
    await recordBar.screenshot({ path: info.outputPath('record-bar-options-english.png') });

    // The panel asks the main process for a recording area; the request resolves when the picker ends,
    // so the test fires it and drives the overlay it opens.
    await page.evaluate(() => { void window.easyshot.selectRecordingTarget('region'); });
    const region = await waitForTool('region');
    // A recording picker is the only one with a HUD; a bare screenshot drag has no controls to check.
    await expect(region.locator('.region-window')).toBeVisible();
    await expect(region.locator('.region-bar')).toBeVisible();
    await expect(region.locator('.region-hud h1')).toHaveText('Recording area');
    // The HUD opens with the crosshair on and the magnifier off, both under their English labels.
    await expect(region.getByLabel('Show the alignment crosshair')).toBeChecked();
    await expect(region.getByLabel('Show the pixel magnifier')).not.toBeChecked();
    for (const cell of ['Magnifier', 'Crosshair', 'Precise', 'Centre']) await expect(region.getByText(cell, { exact: true })).toBeVisible();
    await expect(region.getByRole('button', { name: 'Cancel selection' })).toBeVisible();
    await expect(region.getByRole('button', { name: 'Use this area' })).toBeVisible();
    await region.getByRole('button', { name: 'Precise', exact: true }).click();
    await expect(region.getByLabel('Selection ratio').first()).toBeVisible();
    await expect(region.getByLabel('Area X')).toBeVisible();
    await expect(region.getByLabel('Area Y')).toBeVisible();
    const tip = region.locator('.info-tip-trigger');
    await tip.focus();
    const describedBy = await tip.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const bubble = region.locator(`[id="${describedBy}"]`);
    await expect(bubble).toBeVisible();
    expect((await bubble.textContent()) ?? '', 'region tooltip').not.toMatch(/[一-鿿]/);
    // Two sentence elements have to read as two lines, not as one run-on sentence.
    const lines = bubble.locator('> *');
    expect(await lines.count()).toBeGreaterThan(1);
    expect(await lines.nth(1).evaluate(node => getComputedStyle(node).display)).toBe('block');
    expect(await noChinese(region.locator('.region-window')), 'region picker').toEqual([]);
    await region.screenshot({ path: info.outputPath('region-english-hud.png') });
    // The picker may cancel itself once the real display stops matching the mocked one, and every
    // assertion above is already evidence, so the teardown press is best effort.
    await region.keyboard.press('Escape').catch(() => undefined);
  } finally { await finish(app, root); }
});

// English is the longer language, so the same round that proves the words landed has to prove they
// still fit: a leaf that holds text and clips it is a label the reader never finishes. `exclude` drops
// subtrees that are deliberately still Chinese, matching the skip list of the Han scan above.
async function clipped(page: Page, selector: string, exclude = '') {
  return page.locator(selector).evaluateAll((nodes: HTMLElement[], remove: string) => nodes
    .filter(node => !node.firstElementChild && (node.textContent ?? '').trim() && node.scrollWidth > node.clientWidth + 1 && !(remove && node.closest(remove)))
    .map(node => `${node.className || node.tagName} · ${(node.textContent ?? '').trim().slice(0, 48)}`), exclude);
}

// The main window is what the owner uses every day, and its inspector child panels are translated too
// now, so this gate reads the chrome and the crop column whole; only the user's own file names are set aside.
test('the main window reads as English: home toolbar and menu, editor chrome, crop panel and source dialog', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await choose(page, 'zh-CN', 'en');
    // A toast keeps the language it was raised in, and the fixture's project-open notice predates the
    // switch, so it is dismissed here rather than counted as chrome or left in the screenshots.
    const notice = page.locator('.notice');
    if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();
    await expect(notice).toBeHidden();

    // The editor hides the sidebar, so its English copy is read in the library this chrome returns to.
    await expect(page.locator('.editor')).toHaveAttribute('aria-label', 'Image editor');
    const header = page.locator('.editor-header');
    await expect(header.getByRole('button', { name: 'Back to the library', exact: true })).toBeVisible();
    for (const name of ['Undo', 'Redo', 'Copy image', 'Save project', 'Send image to Quick Access', 'Hide the inspector']) await expect(header.getByRole('button', { name, exact: true })).toBeVisible();
    // The fixture project carries five marks, which is the plural branch English needs.
    await expect(header.getByTestId('annotation-count')).toHaveText('5 annotations');
    await expect(header.getByTestId('image-dimensions')).toHaveText('400 × 300 px');

    const toolbar = page.getByRole('navigation', { name: 'Annotation tools' });
    for (const name of ['Select', 'Arrow', 'Line', 'Rectangle', 'Circle', 'Pencil', 'Text', 'Counter', 'Highlighter', 'Spotlight', 'Redact']) {
      await expect(toolbar.getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Image layout', 'Background and padding']) {
      await expect(header.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // Add images and More actions are popovers, so their trigger is a <summary>, which answers to its own
    // role rather than to a button; their English copy is the accessible name of that trigger.
    const append = header.locator('.editor-append > summary'), more = header.locator('.editor-more:has(.editor-more-menu) > summary');
    await expect(append).toHaveAttribute('aria-label', 'Add images');
    await expect(more).toHaveAttribute('aria-label', 'More actions');
    // The overflow menu only enters the accessibility tree while it is open.
    await more.click();
    for (const name of ['Pin as a sticker', 'Recognize text', 'Recognize QR code', 'Barcode and QR code tools']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await more.click();
    expect(await noChinese(header), 'editor header').toEqual([]);

    // The arrow tool owns the second row: colour, stroke width and arrow style.
    const strip = page.getByRole('toolbar', { name: 'Style and options', exact: true });
    await expect(strip.getByRole('group', { name: 'Annotation colour settings', exact: true })).toBeVisible();
    await expect(strip.getByLabel('Stroke width', { exact: true })).toBeVisible();
    await expect(strip.getByLabel('Style for new arrows', { exact: true })).toBeVisible();

    const footer = page.locator('.editor-footer');
    // The window opens on the arrow tool with nothing selected, which is the plain drawing hint.
    await expect(footer).toContainText('Draw on empty space · drag existing annotations');
    await expect(footer).toContainText('PNG · exporting at native pixels');
    const zoom = footer.getByRole('group', { name: 'Canvas zoom' });
    for (const name of ['Zoom out', 'Zoom in', 'Fit']) await expect(zoom.getByRole('button', { name, exact: true })).toBeVisible();
    expect(await noChinese(footer), 'editor footer').toEqual([]);
    expect(await clipped(page, '.editor-header *, .editor-strip *, .editor-footer *'), 'clipped editor chrome').toEqual([]);

    // The drawer is open beside the strip, and its flip, export and layer panels are translated too.
    const inspector = page.locator('.inspector');
    await expect(inspector.locator('.inspector-heading h2')).toHaveText('Properties');
    const flip = inspector.locator('.document-flip-controls');
    await expect(flip.locator('h2')).toHaveText('Flip the composed image');
    for (const name of ['Flip the composed image horizontally', 'Flip the composed image vertically']) {
      await expect(flip.getByRole('button', { name, exact: true })).toBeVisible();
    }
    expect(await noChinese(flip), 'composed image flip').toEqual([]);
    await page.screenshot({ path: info.outputPath('main-english-editor.png') });

    // The crop branch is App.tsx text from select to button, and it now reads in the style strip.
    await header.getByRole('button', { name: 'Crop', exact: true }).click();
    expect((await strip.locator('select[aria-label="Crop ratio"] option').allTextContents()).map(item => item.trim()), 'crop ratios').toEqual([
      'Free aspect', 'Current image ratio', '1:1 square', '4:3 landscape', '16:9 widescreen', '9:16 portrait',
    ]);
    await expect(strip.getByRole('checkbox', { name: 'Snap to image edges', exact: true })).toBeVisible();
    for (const label of ['Crop Horizontal position', 'Crop Vertical position', 'Crop Width', 'Crop Height']) {
      await expect(strip.getByLabel(label, { exact: true })).toBeVisible();
    }
    await expect(strip.locator('.strip-hint')).toContainText('Crop pixels');
    await expect(strip.getByRole('button', { name: 'Apply crop', exact: true })).toBeVisible();
    await expect(strip.getByRole('button', { name: 'Restore the full image', exact: true })).toBeVisible();
    const canvas = page.getByLabel('Screenshot editing canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('No canvas to crop on');
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 140, { steps: 4 });
    await page.mouse.up();
    await expect(strip.getByTestId('crop-preview-size')).toHaveText(/^To apply: \d+ × \d+ px$/);
    await expect(footer).toContainText('Drag to choose the area, then apply the crop');
    await expect(inspector.locator('.inspector-disclosure summary').first()).toHaveText('Export settings');
    await expect(inspector.locator('.inspector-disclosure summary').nth(1)).toHaveText('Layers · 5');
    expect(await noChinese(inspector), 'export and layer panels').toEqual([]);
    expect(await clipped(page, '.inspector *'), 'clipped export and layer panels').toEqual([]);
    await page.screenshot({ path: info.outputPath('main-english-crop.png') });

    await header.getByRole('button', { name: 'Back to the library', exact: true }).click();
    // The redesign removed the sidebar and the later home commits gathered the capture actions into one
    // toolbar with a More menu, so the library chrome this gate reads is that toolbar and the
    // recent-captures list rather than the old grouped rail.
    const home = page.locator('.home');
    await expect(home).toBeVisible();
    await expect(home.locator('.home-brand h1')).toHaveText('EasyShot');
    const tools = home.getByRole('toolbar', { name: 'Capture and tools', exact: true });
    for (const name of ['New screenshot', 'Capture selection', 'Screen recording', 'Import image', 'Settings']) {
      await expect(tools.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(tools.locator('.home-more > summary')).toHaveAttribute('aria-label', 'More actions');
    await openHomeDrawer(page);
    for (const name of ['Open project', 'Recording settings', 'Scrolling capture', 'Capture the previous selection', 'Recognize text', 'Recognize QR code', 'Barcode and QR code tools']) {
      await expect(home.locator('.home-menu').getByRole('button', { name, exact: true })).toBeVisible();
    }
    await tools.locator('.home-more > summary').click();
    // The filters are icon buttons, so their English caption is the native tooltip rather than a text node.
    const filters = home.getByRole('group', { name: 'History type', exact: true });
    for (const [name, caption] of [['Filter all history', 'All'], ['Filter image history', 'Images'], ['Filter recording history', 'Recordings']] as const) {
      await expect(filters.getByRole('button', { name, exact: true })).toHaveAttribute('title', caption);
    }
    await expect(home.getByRole('button', { name: 'Search history', exact: true })).toBeVisible();
    await expect(home.locator('.library-head h2')).toHaveText('Recent captures');
    await expect(home.locator('.library-count')).toHaveText(/^\d+ \/ (\d+|…)$/);
    expect(await noChinese(home, '.library-grid'), 'home library').toEqual([]);
    expect(await clipped(page, '.home *'), 'clipped home labels').toEqual([]);
    await page.screenshot({ path: info.outputPath('main-english-library.png') });

    // This chooser renders its own tiles (SourceList is the record/scroll panel's list). The main
    // process refuses to list sources without the screen-recording grant, so it is granted as the other
    // source specs do; the tiles are stubbed and cast because these typings demand an appIcon on screens,
    // which really come back null.
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const image = nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, 240), { width: 400, height: 300 });
      const tiles = [
        { id: 'screen:1:0', name: 'Built-in Display', thumbnail: image, display_id: '1', appIcon: null },
        { id: 'window:11:0', name: 'Editor Window', thumbnail: image, display_id: '', appIcon: image.resize({ width: 24, height: 24 }) },
      ];
      desktopCapturer.getSources = async () => tiles as unknown as Awaited<ReturnType<typeof desktopCapturer.getSources>>;
    });
    await tools.getByRole('button', { name: 'New screenshot', exact: true }).click();
    const dialog = page.locator('.source-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.dialog-header h2')).toHaveText('Choose a capture source');
    await expect(dialog.locator('.capture-settings')).toHaveAttribute('aria-label', 'Capture settings');
    expect((await dialog.locator('select[aria-label="Capture delay"] option').allTextContents()).map(item => item.trim()), 'capture delays')
      .toEqual(['Capture now', '3 seconds', '5 seconds', '10 seconds']);
    expect((await dialog.locator('select[aria-label="Capture ratio"] option').allTextContents()).map(item => item.trim()), 'capture ratios')
      .toEqual(['Free aspect', '1:1 square', '4:3 landscape', '16:9 widescreen', '9:16 portrait']);
    await expect(dialog.getByRole('checkbox', { name: 'Snap to window edges', exact: true })).toBeVisible();
    for (const name of ['Frame a screen area', 'Repeat last selection']) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
    // Every tile caption is this dialog's own copy, and the two stub sources prove both branches read
    // as English; the source grid itself is checked for clipping because English captions are wider.
    await expect(dialog.getByTestId('source-state')).toHaveAttribute('data-state', 'ready');
    await expect(dialog.locator('.source-grid small')).toHaveText(['Screen', 'Window']);
    expect(await noChinese(dialog), 'source dialog').toEqual([]);
    expect(await clipped(page, '.source-dialog *', '.source-grid strong'), 'clipped source dialog').toEqual([]);
    await page.screenshot({ path: info.outputPath('main-english-source.png') });
    await dialog.getByRole('button', { name: 'Close the source chooser', exact: true }).click();
    await expect(dialog).toBeHidden();
  } finally { await finish(app, root); }
});

// SourceList is the shared window/screen picker behind the record and scroll panels. This round
// reads only the list, which is where English needs a count agreement Chinese never asks for; the
// panels around it are read by their own test below.
test('the shared source list reads as English and counts both ways', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const image = nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, 240), { width: 400, height: 300 });
      const icon = image.resize({ width: 24, height: 24 });
      // Cast on the way out: these typings demand appIcon: NativeImage while a screen source really
      // returns null, which is the branch the screen tile has to cover.
      const tiles = [
        { id: 'screen:1:0', name: 'Built-in Display', thumbnail: image, display_id: '1', appIcon: null },
        { id: 'window:11:0', name: 'Editor Window', thumbnail: image, display_id: '', appIcon: icon },
        { id: 'window:12:0', name: 'Project Board Chrome', thumbnail: image, display_id: '', appIcon: icon },
      ];
      desktopCapturer.getSources = async () => tiles as unknown as Awaited<ReturnType<typeof desktopCapturer.getSources>>;
    });
    await choose(page, 'zh-CN', 'en');
    // Same as the main-window test: the project-open notice was raised in Chinese before the switch.
    const notice = page.locator('.notice');
    if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();
    // The scrolling capture lives under the home More menu now, so the panel is opened from the library.
    await backToLibrary(page);
    await openHomeDrawer(page);
    await page.getByRole('button', { name: 'Scrolling capture', exact: true }).click();
    await page.getByRole('button', { name: 'More sources', exact: true }).click();
    const list = page.locator('.feature-sources');
    await expect(list).toBeVisible();
    await expect(list.getByRole('searchbox', { name: 'Search capture sources', exact: true })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Refresh sources', exact: true })).toBeVisible();
    // The window tab is the default, so this is the Window#plural branch.
    await expect(list.locator('.source-count')).toHaveText('2 windows');
    for (const caption of await list.locator('.source-grid small').allTextContents()) {
      expect(caption.trim(), 'source tile caption').toBe('Window');
    }
    // Narrowing to one source has to switch the same sentence to Window#one.
    await list.getByRole('searchbox', { name: 'Search capture sources', exact: true }).fill('Project Board');
    await expect(list.locator('.source-count')).toHaveText('1 window');
    await expect(list.locator('.source-grid strong')).toHaveText('Project Board Chrome');
    // Nothing matches, which is the empty-state sentence built from the plural sense.
    await list.getByRole('searchbox', { name: 'Search capture sources', exact: true }).fill('nothing here');
    await expect(list.locator('.source-count')).toHaveText('0 windows');
    await expect(list.locator('.source-empty')).toHaveText('No matching windows. Try a window or page title, or refresh the sources.');
    // The screen tab is the other noun, and Screen#one is the only form a single display can take. The
    // list is keyed by tab, so this remounts it with an empty search.
    await page.getByRole('tab', { name: 'Screen', exact: true }).click();
    await expect(list.locator('.source-count')).toHaveText('1 screen');
    expect(await noChinese(list), 'source list').toEqual([]);
    expect(await clipped(page, '.feature-sources *', '.source-grid strong'), 'clipped source list').toEqual([]);
    await page.screenshot({ path: info.outputPath('source-list-english.png') });
  } finally { await finish(app, root); }
});

// Batch 5c: the record bar's options workspace and the scrolling capture panel. The redesign moved recording
// preparation out of the app window, so the settings the old RecorderPanel carried now live in the bar
// (whose own chrome is read by its own test above) and the scroll panel is the other capture surface.
test('the record bar options and the scrolling capture panel read as English, settings and tooltips included', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const image = nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, 240), { width: 400, height: 300 });
      const tiles = [
        { id: 'screen:1:0', name: 'Built-in Display', thumbnail: image, display_id: '1', appIcon: null },
        { id: 'window:11:0', name: 'Editor Window', thumbnail: image, display_id: '', appIcon: image.resize({ width: 24, height: 24 }) },
      ];
      desktopCapturer.getSources = async () => tiles as unknown as Awaited<ReturnType<typeof desktopCapturer.getSources>>;
    });
    await choose(page, 'zh-CN', 'en');
    const notice = page.locator('.notice');
    if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();

    // The scrolling capture panel opens on its direct-window picker; the manual fallback is the branch
    // a reader can always reach, so it is opened and read with the shared source list inside it.
    await backToLibrary(page);
    await openHomeDrawer(page);
    await page.getByRole('button', { name: 'Scrolling capture', exact: true }).click();
    const scrollDialog = page.getByRole('dialog', { name: 'Scrolling capture', exact: true });
    await expect(scrollDialog).toBeVisible();
    const scroll = scrollDialog.locator('.scroll-capture-content');
    await scroll.getByRole('button', { name: 'More sources', exact: true }).click();
    for (const tab of ['Window', 'Screen', 'Web address']) await expect(scroll.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    for (const step of ['Choose source', 'Select area', 'Scroll and finish']) await expect(scroll.getByRole('listitem').filter({ hasText: step })).toBeVisible();
    await expect(scroll.getByRole('heading', { name: 'Choose window', exact: true })).toBeVisible();
    await expect(scroll.getByRole('button', { name: 'Select capture area', exact: true })).toBeVisible();
    expect(await noChinese(scroll), 'scrolling capture panel').toEqual([]);
    expect(await clipped(page, '.scroll-capture-content *', '.source-grid strong'), 'clipped scrolling capture labels').toEqual([]);
    await page.screenshot({ path: info.outputPath('scroll-capture-english.png') });
    await scrollDialog.getByRole('button', { name: 'Close Scrolling capture', exact: true }).click();
    await expect(scrollDialog).toBeHidden();

    // The record bar is a desktop window of its own. The application-menu path opens it without hiding
    // the main window, which the scroll round above still needed.
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('record-bar')!.click());
    const recordBarPage = () => app.windows().find(candidate => candidate.url().includes('tool=record-bar'));
    await expect.poll(() => recordBarPage()?.locator('.record-bar').isVisible().catch(() => false)).toBe(true);
    const bar = recordBarPage()!;
    await bar.getByRole('button', { name: 'Recording options', exact: true }).click();
    const options = bar.getByRole('dialog', { name: 'Recording options', exact: true });
    await expect(options).toBeVisible();
    await expect(options.getByRole('region', { name: 'Camera layout', exact: true })).toBeVisible();
    await expect(options.getByRole('region', { name: 'Recording settings', exact: true })).toBeVisible();
    for (const name of ['Start delay', 'Quality', 'Maximum resolution', 'Frame rate', 'Clicks and shortcuts']) {
      await expect(options.getByRole('group', { name, exact: true })).toBeVisible();
    }
    // The bar's fine print is the same copy the old preflight panel held: every toggle names itself.
    for (const name of ['Show mouse clicks', 'Show shortcuts', 'Zoom emphasis', 'Open the drawing toolbar when recording starts', 'Dim outside the recording area', 'Keep editable media', 'Independent cursor capture (smooth later)']) {
      await expect(options.getByLabel(name, { exact: true })).toBeVisible();
    }
    for (const name of ['Off', 'Native', 'Auto', 'Low', 'Standard', 'High', '15 FPS', '30 FPS', '60 FPS']) {
      await expect(options.getByRole('button', { name, exact: true })).toBeVisible();
    }
    expect(await noChinese(bar.locator('.record-bar')), 'record bar options').toEqual([]);
    await bar.screenshot({ path: info.outputPath('record-bar-options-detail-english.png') });
    await bar.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(options).toBeHidden();
    await bar.getByRole('button', { name: 'Close the recording toolbar', exact: true }).click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .filter(window => !window.isDestroyed() && window.webContents.getURL().includes('tool=record-bar')).length)).toBe(0);
  } finally { await finish(app, root); }
});

// Each inspector child panel carries its own copy, and most of it is the fine print behind an ⓘ
// trigger, which React portals to <body> rather than leaving it inside the column. So every panel is
// read twice: in place, and again through each of its open tooltips.
test('every inspector sub-panel reads as English, with its tooltips, presets and disclosures', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    await choose(page, 'zh-CN', 'en');
    const notice = page.locator('.notice');
    if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();

    const inspector = page.locator('.inspector');
    const strip = page.getByRole('toolbar', { name: 'Style and options', exact: true });
    const canvas = page.getByLabel('Screenshot editing canvas');
    // The style strip takes a different number of rows per tool, which moves the canvas between two
    // measurements, so every pointer position is mapped against the box the canvas has at that moment.
    const at = async (point: number[]): Promise<[number, number]> => {
      const box = await canvas.boundingBox();
      if (!box) throw new Error('No canvas to draw on');
      return [box.x + point[0]! * box.width / 400, box.y + point[1]! * box.height / 300];
    };
    const dragOn = async (from: number[], to: number[]) => {
      await page.mouse.move(...await at(from));
      await page.mouse.down();
      await page.mouse.move(...await at(to), { steps: 4 });
      await page.mouse.up();
    };
    let openedTips = 0;
    const readPanel = async (subject: string) => {
      expect(await noChinese(inspector), subject).toEqual([]);
      expect(await noChinese(strip), `${subject} strip`).toEqual([]);
      expect(await clipped(page, '.inspector *, .editor-strip *'), `clipped ${subject}`).toEqual([]);
      // Tooltips are portalled to <body> and stay in the DOM whether open or not, so their copy is read
      // there. That covers the two panels whose only ⓘ sits inside an <h2> the inspector never shows.
      for (const copy of await page.locator('.info-tip-bubble').allTextContents()) {
        expect(copy, `${subject} tooltip copy`).not.toMatch(/[㐀-䶿一-鿿]/);
      }
      // Every trigger a user can reach is opened as well, which proves the popover and the aria wiring.
      const tips = page.locator('.inspector .info-tip-trigger, .editor-strip .info-tip-trigger').filter({ visible: true });
      for (let index = await tips.count(); index-- > 0;) {
        const tip = tips.nth(index);
        await tip.focus();
        const describedBy = await tip.getAttribute('aria-describedby');
        expect(describedBy, `${subject} tooltip ${index}`).toBeTruthy();
        const bubble = page.locator(`[id="${describedBy}"]`);
        await expect(bubble).toBeVisible();
        expect((await bubble.textContent()) ?? '', `${subject} tooltip ${index}`).not.toMatch(/[㐀-䶿一-鿿]/);
        await tip.evaluate(node => node.blur());
        openedTips += 1;
      }
    };
    const layerRow = (index: number) => inspector.locator('.annotation-layers').getByRole('button', { name: `Select annotation ${index}`, exact: true });

    // A selected shape: colour and size in the strip above the image, order and geometry in the drawer.
    await layerRow(1).click();
    const selectedColor = strip.getByRole('group', { name: 'Object colour settings', exact: true });
    await selectedColor.locator('summary').click();
    await expect(selectedColor.getByLabel('Object colour', { exact: true })).toBeVisible();
    await selectedColor.locator('summary').click();
    await expect(inspector.getByRole('checkbox', { name: 'Solid fill', exact: true })).toBeVisible();
    await expect(inspector.getByRole('group', { name: 'Layer order' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Move the annotation left', exact: true })).toBeVisible();
    await expect(inspector.getByText('Annotation layer: 1 / 5 (back → front)')).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Delete the selected annotations', exact: true })).toBeVisible();
    await readPanel('selected annotation');

    // An arrow adds its head style to the strip; a freehand path adds the node editor to the drawer.
    await layerRow(4).click();
    await expect(strip.getByRole('combobox', { name: 'Selected arrow style' })).toBeVisible();
    expect((await strip.locator('select[aria-label="Selected arrow style"] option').allTextContents()).map(item => item.trim()), 'arrow styles')
      .toEqual(['Solid single-headed (default)', 'Open single-headed', 'Solid double-headed', 'Editable curve']);
    await readPanel('selected arrow');

    await layerRow(3).click();
    await expect(inspector.getByRole('group', { name: 'Path nodes' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Apply the node coordinates', exact: true })).toBeVisible();
    await expect(inspector.getByLabel('Node X', { exact: true })).toBeVisible();
    await readPanel('path nodes');

    // A highlight brings the text-height matcher, the panel that runs the local OCR on demand.
    await page.getByRole('button', { name: 'Highlighter', exact: true }).click();
    await dragOn([60, 60], [220, 110]);
    await layerRow(6).click();
    await expect(inspector.getByRole('button', { name: 'Match the text height', exact: true })).toBeVisible();
    await expect(inspector.getByRole('heading', { name: 'Match text height' })).toBeVisible();
    await readPanel('highlight height matching');

    // The text tool's new-mark branch: colour, size and style select in the strip, preset panel in the drawer.
    await page.getByRole('button', { name: 'Text', exact: true }).click();
    await expect(strip.getByRole('combobox', { name: 'Style for new text' })).toBeVisible();
    await expect(inspector.getByRole('region', { name: 'Text style presets' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Save text preset', exact: true })).toBeVisible();
    await expect(inspector.getByText('No text presets yet.')).toBeVisible();
    await expect(strip.locator('.color-palette summary')).toContainText('Favourite palette');
    await readPanel('text style presets');

    // The inline editor sits on the canvas, outside the column, so it is named where it is.
    await page.mouse.click(...await at([300, 200]));
    const inline = page.getByRole('textbox', { name: 'Canvas text input', exact: true });
    await expect(inline).toBeFocused();
    expect(await inline.getAttribute('placeholder'), 'inline placeholder').toBe('Type text');
    expect(await inline.getAttribute('title'), 'inline hint').not.toMatch(/[㐀-䶿一-鿿]/);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Redact', exact: true }).click();
    await expect(strip.getByRole('combobox', { name: 'Redaction type' })).toBeVisible();
    expect((await strip.locator('select[aria-label="Redaction type"] option').allTextContents()).map(item => item.trim()), 'redaction types')
      .toEqual(['Solid cover (default)', 'Gaussian blur', 'Mean blur', 'Pixelate', 'Random pixelate']);
    await readPanel('redaction');

    // Two marks selected through the layer list is the shared transform branch.
    const layers = inspector.locator('.annotation-layers');
    await layers.getByRole('checkbox', { name: 'Add annotation 1 to the selection' }).check();
    await layers.getByRole('checkbox', { name: 'Add annotation 2 to the selection' }).check();
    await expect(inspector.getByRole('group', { name: 'Shared rotation and proportional scale' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Apply the shared transform', exact: true })).toBeVisible();
    await readPanel('group transform');

    // The layout panel only exists once a second image is on the canvas.
    const image = join(root, 'blue.png');
    const png = await page.evaluate(() => {
      const surface = document.createElement('canvas'); surface.width = 200; surface.height = 100;
      const context = surface.getContext('2d')!; context.fillStyle = '#3478d4'; context.fillRect(0, 0, 200, 100);
      return context.canvas.toDataURL().split(',')[1];
    });
    await writeFile(image, Buffer.from(png!, 'base64'));
    await app.evaluate(({ dialog }, path: string) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, image);
    // The fixture's append helper names the file row in Chinese; this window reads English now, so the
    // popover's own first row is the file picker.
    await openAppendMenu(page);
    await page.locator('.editor-append-menu button').first().click();
    await page.getByRole('button', { name: 'Image layout', exact: true }).click();
    await expect(inspector.locator('.field-title')).toHaveText('Image actions');
    await expect(inspector.getByLabel('Image horizontal position', { exact: true })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Move the image left', exact: true })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Rotate the image right 90°', exact: true })).toBeVisible();
    await readPanel('image layout');
    await page.screenshot({ path: info.outputPath('inspector-english-layout.png') });

    // The background panel replaces the whole column, disclosures included.
    await page.getByRole('button', { name: 'Image layout', exact: true }).click();
    await page.getByRole('button', { name: 'Background and padding', exact: true }).click();
    await expect(inspector.getByRole('heading', { name: 'Background and padding' })).toBeVisible();
    for (const caption of ['Gradient', 'Wallpaper', 'Colour']) await expect(inspector.getByText(caption, { exact: true })).toBeVisible();
    // The swatch grid reads its names from the shared frame table, so this is the render-time branch.
    for (const name of ['Soft teal', 'Aurora flow', 'Warm dunes', 'Blueprint grid']) {
      await expect(inspector.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(inspector.getByRole('button', { name: 'Import a background image', exact: true })).toBeVisible();
    await expect(inspector.getByRole('slider', { name: 'Canvas padding' })).toBeVisible();
    await expect(inspector.getByRole('combobox', { name: 'Image output ratio' })).toBeVisible();
    await expect(inspector.getByTestId('frame-layout-preview')).toHaveCount(0);
    await expect(inspector.getByRole('button', { name: 'Balance the padding automatically', exact: true })).toHaveCount(0);
    await expect(inspector.getByLabel('Preset name', { exact: true })).toHaveCount(0);
    await expect(inspector.getByLabel('Horizontal content alignment', { exact: true })).toHaveCount(0);
    await expect(inspector.getByLabel('Vertical content alignment', { exact: true })).toHaveCount(0);
    await readPanel('background and padding');
    await page.screenshot({ path: info.outputPath('inspector-english-frame.png') });

    await inspector.getByRole('button', { name: 'Close the background panel', exact: true }).click();
    await expect(inspector.getByRole('heading', { name: 'File export' })).toBeVisible();
    await expect(inspector.getByRole('combobox', { name: 'Export format' })).toBeVisible();
    await expect(inspector.getByLabel('Export width', { exact: true })).toBeVisible();
    await expect(inspector.getByRole('checkbox', { name: 'Keep the export ratio', exact: true })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Restore the original export size', exact: true })).toBeVisible();
    await readPanel('file export and layers');
    expect(openedTips, 'no inspector tooltip was ever opened').toBeGreaterThan(3);
    await page.screenshot({ path: info.outputPath('inspector-english-export.png') });
  } finally { await finish(app, root); }
});

// The redesign replaced the media/audio/text flyouts and the right-hand clip inspector with one panel
// behind four rail tools, so the studio's own copy is those tools, their four panels and the timeline
// chrome. Libraries that still hold Chinese as content data are read by their own batches, not here.
test('the recording studio reads as English: the tools, their panels and the timeline', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await choose(page, 'zh-CN', 'en');
    const notice = page.locator('.notice');
    if (await notice.count()) await notice.getByRole('button', { name: 'Dismiss the notice', exact: true }).click();

    // The studio opens from the clip's library card, addressed by id rather than by translated text.
    await openRecorder(page, clip.id);
    const studio = page.locator('.studio-shell');
    await expect(studio).toBeVisible();

    // The rail reads its labels and hints from a module table, so this is the render-time branch. The
    // export tool is captioned Export but named Export settings, as it is in Chinese.
    const rail = studio.getByRole('navigation', { name: 'Editing tools', exact: true });
    for (const [name, hint] of [
      ['Background', 'Frame, background, crop and picture'],
      ['Zoom', 'Zoom ranges, auto-follow and centre'],
      ['Speed', 'Segment order, loop, reverse and rate'],
      ['Tools', 'Picture, style and audio tools'],
      ['Audio', 'Audio tools'],
      ['Voice','Text to speech and offline voice cloning'],
    ] as const) {
      await expect(rail.getByRole('button', { name, exact: true })).toHaveAttribute('title', hint);
    }
    // All six inspector tabs should fit without scrolling.
    const strayTools = await rail.evaluate((nav: HTMLElement) => {
      const edge = nav.getBoundingClientRect();
      return [...nav.querySelectorAll('button')].filter(button => {
        const box = button.getBoundingClientRect();
        return box.left < edge.left - 1 || box.right > edge.right + 1 || box.top < edge.top - 1 || box.bottom > edge.bottom + 1;
      }).map(button => button.getAttribute('aria-label') ?? '');
    });
    expect(strayTools, 'rail tools outside the rail').toEqual([]);
    expect(await noChinese(rail), 'studio rail').toEqual([]);

    const panel = studio.locator('.studio-panel');
    const openTool = async (name: string) => {
      await rail.getByRole('button', { name, exact: true }).click();
      await expect(panel).toBeVisible();
    };

    await openTool('Voice');
    await expect(panel.getByLabel('Choose voice')).toBeVisible();
    expect(await noChinese(panel),'voice library').toEqual([]);
    await panel.getByLabel('Language & region').selectOption('en-US');
    if(process.env.EASYSHOT_CAPTURE_DIR)await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/edge-en.png'});
    await panel.getByRole('button',{name:'Offline voice clone'}).click();
    await expect(panel.getByLabel('Reference transcript')).toBeVisible();
    expect(await noChinese(panel),'offline clone').toEqual([]);
    if(process.env.EASYSHOT_CAPTURE_DIR)await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/clone-en.png'});
    await openTool('Background');
    await expect(panel).toHaveAttribute('aria-label', 'Editing settings');
    await expect(panel.getByRole('region', { name: 'Current recording media', exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Output framing', exact: true })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Frame', exact: true })).toBeVisible();
    await expect(panel.getByRole('group', { name: 'Frame fit', exact: true })).toBeVisible();
    await expect(panel.getByLabel('Video output frame', { exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Recording background', exact: true })).toBeVisible();
    await expect(panel.locator('.studio-crop-disclosure > summary')).toHaveText('Crop and picture position');
    expect(await noChinese(panel), 'background panel').toEqual([]);
    expect(await clipped(page, '.studio-source-card *, .studio-panel .studio-control-group *'), 'clipped background labels').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-background.png') });

    await openTool('Zoom');
    await expect(panel.getByRole('region', { name: 'Editable zoom ranges', exact: true })).toBeVisible();
    await expect(panel.getByRole('group', { name: 'Zoom suggestions and adding', exact: true })).toBeVisible();
    for (const name of ['Generate zoom suggestions', 'Add zoom range']) {
      await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // This seed keeps the raw screen beside the composited master, so the panel offers the editable
    // screen — the only source zooms may edit — before any range exists.
    await expect(panel.getByRole('button', { name: 'Use the editable screen', exact: true })).toBeVisible();
    expect(await noChinese(panel), 'zoom panel').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-zoom.png') });

    // The speed tool is two sections: the rate that applies by default and the kept segments it rewrites.
    await openTool('Speed');
    await expect(panel.getByRole('region', { name: 'Output speed', exact: true })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Default speed', exact: true })).toBeVisible();
    for (const speed of ['0.25', '1', '2', '4']) {
      await expect(panel.getByRole('button', { name: `Output speed ${speed}×`, exact: true })).toBeVisible();
    }
    await expect(panel.getByRole('region', { name: 'Source playhead and kept segments', exact: true })).toBeVisible();
    await expect(panel.getByText('Kept segments', { exact: true })).toBeVisible();
    await expect(panel.getByLabel('Timeline playhead (s)', { exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Looping', exact: true })).toBeVisible();
    await expect(panel.getByLabel('Loop count', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Reverse the whole timeline', exact: true })).toBeVisible();
    expect(await noChinese(panel), 'speed panel').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-speed.png') });

    // Timeline chrome: toolbar buttons, lanes and the footer are this batch's own copy.
    const timeline = studio.locator('.studio-timeline');
    await expect(timeline).toHaveAttribute('aria-label', 'Timeline');
    for (const name of ['Split', 'Insert Video at Playhead', 'Trim the left side at the playhead', 'Trim the right side at the playhead',
      'Delete the selected segment', 'Reverse the main track', 'Mirror the main track',
      'Rotate the main track 90°', 'Open main track crop', 'Zoom out the timeline', 'Fit timeline', 'Zoom in the timeline',
      'Set the current frame as the cover']) {
      await expect(timeline.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(timeline.getByLabel('Timeline seek (s)')).toBeVisible();
    await expect(timeline.getByLabel('Main track snapping')).toBeVisible();
    await expect(timeline.getByLabel('Segment track')).toBeVisible();
    await expect(timeline.locator('.studio-timeline-tag')).toContainText('segment');
    for (const name of ['Undo edit', 'Redo edit', 'Save timeline edits', 'Generate timeline preview', 'Export settings']) {
      await expect(studio.locator('.studio-header').getByRole('button', { name, exact: true })).toBeVisible();
    }
    expect(await noChinese(timeline), 'studio timeline').toEqual([]);

    // The export tool: the timeline export, the mixed-audio export, the original files, and the source
    // export the disclosure hides until it is opened.
    await studio.locator('.studio-export-button').click();
    await expect(panel.getByRole('region', { name: 'Timeline export', exact: true })).toBeVisible();
    await expect(panel).toContainText('Export timeline');
    await expect(panel).toContainText('Current draft');
    for (const caption of ['Duration', 'Picture', 'Quality', 'Mixed audio', 'Original file']) await expect(panel).toContainText(caption);
    for (const name of ['Export timeline MP4', 'Export timeline GIF', 'Export mixed audio', 'Save WebM', 'Send the source to Quick Access']) {
      await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(panel.getByRole('region', { name: 'Mixed audio export', exact: true })).toBeVisible();
    await expect(panel.getByLabel('Audio export format', { exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Original file', exact: true })).toBeVisible();
    await expect(panel.getByText('Direct source export (without the timeline)', { exact: true })).toBeVisible();
    const original = panel.locator('details.export-original');
    await original.locator('> summary').click();
    await expect(original).toHaveJSProperty('open', true);
    await expect(original.getByRole('region', { name: 'Source export', exact: true })).toBeVisible();
    for (const name of ['Export MP4', 'Export GIF', 'Save recording edits']) {
      await expect(original.getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const label of ['Source export quality', 'GIF start (s)', 'GIF duration (s)']) {
      await expect(original.getByLabel(label, { exact: true })).toBeVisible();
    }
    await expect(original.getByLabel('Trim MP4', { exact: true })).toBeVisible();
    await expect(original.getByText('Trim MP4 (source untouched)', { exact: true })).toBeVisible();
    expect(await noChinese(panel), 'studio export panel').toEqual([]);
    // Every ⓘ in the export flyout is this batch's copy and has to read as English too.
    const tips = panel.locator('.info-tip-trigger').filter({ visible: true });
    for (let index = await tips.count(); index-- > 0;) {
      const tip = tips.nth(index);
      await tip.focus();
      const describedBy = await tip.getAttribute('aria-describedby');
      expect(describedBy, `export tooltip ${index}`).toBeTruthy();
      const bubble = page.locator(`[id="${describedBy}"]`);
      await expect(bubble).toBeVisible();
      expect((await bubble.textContent()) ?? '', `export tooltip ${index}`).not.toMatch(/[一-鿿]/);
    }
    await studio.screenshot({ path: info.outputPath('studio-english-export.png') });

    // Reordering controls only appear when the current selection can be reordered.
    await studio.locator('.studio-progress').fill('0.5');
    await timeline.getByRole('button', { name: 'Split', exact: true }).click();
    for (const name of ['Move the selected segment earlier', 'Move the selected segment later']) {
      await expect(timeline.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await openTool('Tools');
    await panel.getByRole('button', { name: 'Media', exact: true }).click();
    await panel.getByRole('button', { name: 'Stickers 3', exact: true }).click();
    for (const name of ['Move the selected layer up', 'Move the selected layer down']) {
      await expect(timeline.getByRole('button', { name, exact: true })).toBeVisible();
    }
  } finally { await finish(app, root); }
});

// The redesign moved the panel out of a flyout list and into the tool rail, but the quick surfaces beside
// the timeline are still separate: the four bottom drawers, the speed picker on a speed clip, and the
// crop disclosure that now holds the picture controls the old inspector tabs rendered.
test('the studio quick drawers, the speed picker and the crop disclosure read as English', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const { studio } = await openStudio(page);
    const panel = studio.locator('.studio-panel');
    const drawer = studio.locator('.studio-export-drawer');
    await studio.locator('.studio-export-button').click();
    const pills = panel.getByRole('group', { name: 'Export settings', exact: true });
    for (const name of ['Quick quality settings', 'Quick dimension settings', 'Quick audio settings', 'Quick GIF info']) {
      await expect(pills.getByRole('button', { name, exact: true })).toBeVisible();
    }
    const closeDrawer = async () => {
      await drawer.getByRole('button', { name: 'Close quick export drawer', exact: true }).click();
      await expect(drawer).toHaveCount(0);
    };

    await pills.getByRole('button', { name: 'Quick quality settings', exact: true }).click();
    await expect(drawer).toHaveAttribute('aria-label', 'Quick export drawer');
    for (const name of ['Low · 2 Mbps', 'Standard · 6 Mbps', 'High · 12 Mbps']) {
      await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible();
    }
    expect(await noChinese(drawer), 'quality drawer').toEqual([]);
    await closeDrawer();

    // The source clip is the fixture's 320 × 180 canvas, so the native entry names those pixels.
    await pills.getByRole('button', { name: 'Quick dimension settings', exact: true }).click();
    await expect(drawer.getByRole('button', { name: 'Native (320×180)', exact: true })).toBeVisible();
    for (const percent of ['90%', '80%', '60%', '50%', '40%', '30%', '20%']) {
      await expect(drawer.getByRole('button', { name: percent, exact: true })).toBeVisible();
    }
    await expect(drawer.getByRole('button', { name: 'More frame settings', exact: true })).toBeVisible();
    expect(await noChinese(drawer), 'dimension drawer').toEqual([]);
    await closeDrawer();

    await pills.getByRole('button', { name: 'Quick audio settings', exact: true }).click();
    for (const name of ['Keep original audio', 'Mute']) {
      await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(drawer).toContainText('Custom Volume');
    await expect(drawer.getByLabel('Quick original audio volume', { exact: true })).toBeVisible();
    expect(await noChinese(drawer), 'audio drawer').toEqual([]);
    await closeDrawer();

    await pills.getByRole('button', { name: 'Quick GIF info', exact: true }).click();
    await expect(drawer.getByText('GIF Info', { exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Export GIF', exact: true })).toBeVisible();
    expect(await noChinese(drawer), 'GIF drawer').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-gif-drawer.png') });
    await closeDrawer();

    // The Speed tool's add gesture creates a 2× interval; clicking that interval raises the quick
    // picker, whose rate pills and further-settings link are read in the switched language.
    const rail = studio.getByRole('navigation', { name: 'Editing tools', exact: true });
    await rail.getByRole('button', { name: 'Speed', exact: true }).click();
    await panel.getByRole('button', { name: 'Add speed interval', exact: true }).click();
    const speedClip = studio.locator('.studio-speed-clip');
    await expect(speedClip).toHaveCount(1);
    await expect(speedClip).toHaveAttribute('aria-label', 'Speed segment 2×');
    await speedClip.click();
    const picker = studio.locator('.studio-speed-popover');
    await expect(picker).toHaveAttribute('aria-label', 'Speed rate picker');
    for (const rate of ['0.25', '0.5', '0.75', '1', '1.25', '1.5', '2', '4']) {
      await expect(picker.getByRole('button', { name: `Timeline speed ${rate}×`, exact: true })).toBeVisible();
    }
    await expect(picker.getByRole('button', { name: 'More speed settings', exact: true })).toBeVisible();
    expect(await noChinese(picker), 'speed picker').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-speed-picker.png') });
    await picker.getByRole('button', { name: 'Close speed rate picker', exact: true }).click();
    await expect(picker).toHaveCount(0);

    // The crop disclosure is where the picture sub-panels live now; opening it reads every section.
    await studio.getByRole('navigation', { name: 'Editing tools', exact: true })
      .getByRole('button', { name: 'Background', exact: true }).click();
    await expect(panel).toBeVisible();
    const crop = panel.locator('.studio-crop-disclosure');
    await crop.locator('> summary').click();
    await expect(crop).toHaveJSProperty('open', true);
    for (const name of ['Picture orientation', 'Post-crop the picture', 'Picture position and zoom']) {
      await expect(crop.getByRole('region', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Apply the post-crop', 'Restore the full frame']) {
      await expect(crop.getByRole('button', { name, exact: true })).toBeVisible();
    }
    expect(await noChinese(panel), 'crop disclosure').toEqual([]);
    expect(await clipped(page, '.studio-crop-disclosure .studio-control-group *'), 'clipped crop labels').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-crop.png') });
  } finally { await finish(app, root); }
});

// The lanes carry the segment trim handles, the zoom lane and the speed lane, and each lane's header
// carries that track's own controls. The redesign removed the clip inspector, so this gate reads the last
// timeline surface directly: the ruler, the handles and the English rail buttons beside them.
test('the timeline lanes, their handles and track controls read as English', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const { studio } = await openStudio(page);
    const timeline = studio.locator('.studio-timeline');
    const panel = studio.locator('.studio-panel');
    const rail = studio.getByRole('navigation', { name: 'Editing tools', exact: true });

    // Zooms only exist on the editable screen, so the source card's own select raises that lane first.
    await rail.getByRole('button', { name: 'Background', exact: true }).click();
    const source = panel.getByLabel('Timeline picture source', { exact: true });
    await expect(source).toBeVisible();
    await source.selectOption('screen');
    const zoomTrack = timeline.getByRole('group', { name: 'Zoom track', exact: true });

    await expect(timeline.getByRole('slider', { name: 'Timeline ruler', exact: true })).toBeVisible();
    await expect(timeline.getByLabel('Segment track', { exact: true })).toBeVisible();
    await expect(zoomTrack).toContainText('Click empty space or press Z to add a zoom range');
    await expect(timeline.getByRole('group', { name: 'Speed track', exact: true })).toBeVisible();
    for (const name of ['Lock the main track', 'Hide the main track', 'Mute the main track']) {
      await expect(timeline.getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Start handle of segment 1', 'End handle of segment 1']) {
      await expect(timeline.getByRole('slider', { name, exact: true })).toBeVisible();
    }
    await expect(timeline.getByRole('button', { name: 'Set the current frame as the cover', exact: true })).toBeVisible();
    await expect(timeline.locator('.studio-timeline-tag')).toHaveText('1 segment');
    await studio.locator('.studio-export-button').click();
    const footer = studio.locator('.studio-output-info');
    await expect(footer).toContainText(/Estimated size ~\d+\.\d MB/);
    await expect(footer.getByText(/^Source \d{2}:\d{2}$/)).toBeVisible();
    expect(await noChinese(timeline), 'studio timeline lanes').toEqual([]);

    // Clicking the empty zoom lane is the product's own add gesture, so the range it raises is read
    // with its handle labels, the panel it opens and the timeline tag it changes.
    await zoomTrack.click({ position: { x: 80, y: 10 } });
    const zoomClip = studio.locator('.studio-zoom-clip');
    await expect(zoomClip).toHaveCount(1);
    await expect(zoomClip).toHaveAttribute('aria-label', 'Zoom range 1');
    await expect(timeline.getByRole('slider', { name: 'Zoom range 1 start handle', exact: true })).toBeVisible();
    await expect(timeline.getByRole('slider', { name: 'Zoom range 1 end handle', exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Editable zoom ranges', exact: true })).toBeVisible();
    await expect(panel.getByLabel('Zoom 1 scale', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Zoom 1 manual centre', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Zoom 1 follow cursor', exact: true })).toBeVisible();
    expect(await noChinese(timeline), 'zoom lane').toEqual([]);
    expect(await noChinese(panel), 'zoom panel after adding').toEqual([]);
    await studio.screenshot({ path: info.outputPath('studio-english-zoom-lane.png') });
  } finally { await finish(app, root); }
});

test('the language snapshot and save answer the registered main window and persist atomically', async () => {
  const { app, page, root } = await setup();
  try {
    expect(await page.evaluate(() => window.easyshot.localeSnapshot()))
      .toMatchObject({ ok: true, value: { preference: 'system', locale: 'zh-CN' } });
    const saved = await page.evaluate(() => window.easyshot.setLocale('en'));
    expect(saved).toMatchObject({ ok: true, value: { preference: 'en', locale: 'en' } });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect.poll(() => readFile(join(root, 'locale.json'), 'utf8')).toContain('"en"');
    // An invalid choice is refused by the parser instead of being stored and shown as a blank label.
    const refused = await page.evaluate(() => window.easyshot.setLocale('fr' as never));
    expect(refused).toMatchObject({ ok: false });
    expect(await readFile(join(root, 'locale.json'), 'utf8')).toContain('"en"');
    const restored = await page.evaluate(() => window.easyshot.locale());
    expect(restored).toMatchObject({ ok: true, value: { preference: 'en', locale: 'en' } });
  } finally { await finish(app, root); }
});
