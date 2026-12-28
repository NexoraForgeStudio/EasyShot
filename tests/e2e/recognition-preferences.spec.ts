import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import QRCode from 'qrcode';
import { nativeHelperPath } from '../../electron/native-platform';
import { backToLibrary, finish, openHomeDrawer, openMoreMenu, openSettings, closeSettings, ocrViewerWindow, openOcrViewer, openQrViewer, closeOcrViewer, setup } from './annotation-fixture';
import { dragRegion } from './region-selection';

// One source of truth for the helper location, so a wrong path can never be read back
// as an engine failure.
const ocrHelper = nativeHelperPath(resolve('vendor'), false, 'ocr');
// Windows uses the OS OCR engine, whose language packs are per-machine; macOS bundles tessdata for all
// five choices. The helper reports what this host can actually load, so an uninstalled pack is skipped
// rather than mistaken for a product regression.
const windowsOcrLanguages = process.platform === 'win32'
  ? new Set<string>((JSON.parse(execFileSync(ocrHelper, ['--capabilities'], { encoding: 'utf8' })) as { languages: string[] }).languages)
  : undefined;

const defaults = { languages: ['eng', 'chi_sim'], ocrAction: 'review', qrAction: 'review' } as const;

async function settings(page: Page) {
  await openSettings(page, 'recognition');
  await expect(page.getByRole('button', { name: '保存识别偏好', exact: true })).toBeEnabled();
}
async function closeSettingsPanel(page: Page) {
  await closeSettings(page.getByRole('dialog', { name: '设置' }));
}
async function captureFixture(app: ElectronApplication, png: string, width: number, height: number) {
  await app.evaluate(({ desktopCapturer, systemPreferences, screen, nativeImage }, { png, width, height }) => {
    systemPreferences.getMediaAccessStatus = () => 'granted';
    const original = screen.getAllDisplays()[0];
    screen.getAllDisplays = () => [{ ...original, bounds: { x: 0, y: 0, width, height }, size: { width, height }, scaleFactor: 1 }];
    desktopCapturer.getSources = async () => [{ id: 'screen:recognition:0', display_id: String(original.id), name: 'Recognition fixture', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
  }, { png, width, height });
}
async function select(app: ElectronApplication, page: Page, width: number, height: number) {
  await expect.poll(() => app.windows().length).toBe(2);
  const overlay = app.windows().find(w => w !== page)!;
  await dragRegion(overlay, { x: 0, y: 0, width, height });
}



test('recognition preference UI preserves defaults, persists selected actions/languages and survives restart without copying data', async ({}, testInfo) => {
  let { app, page, root } = await setup();
  try {
    await app.evaluate(({ clipboard }) => clipboard.writeText('KEEP CLIPBOARD'));
    await settings(page);
    await expect(page.getByRole('checkbox', { name: 'English', exact: true })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '简体中文', exact: true })).toBeChecked();
    await page.getByRole('checkbox', { name: '日语', exact: true }).check();
    await page.getByLabel('文字识别后动作', { exact: true }).selectOption('copy');
    await page.getByRole('button', { name: '保存识别偏好', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '设置', exact: true }).getByRole('status')).toContainText('已保存识别偏好');
    const main = await app.browserWindow(page); await main.evaluate(w => w.setContentSize(1000, 700)); await main.dispose();
    const saveBox = await page.getByRole('button', { name: '保存识别偏好', exact: true }).boundingBox();
    const dialogBox = await page.getByRole('dialog', { name: '设置', exact: true }).boundingBox();
    expect(saveBox && dialogBox).toBeTruthy();
    expect(saveBox!.y + saveBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height - 14);
    await expect(page.getByRole('dialog', { name: '设置', exact: true }).getByRole('status')).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('recognition-preferences.png') });
    await closeSettingsPanel(page);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP CLIPBOARD');
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await settings(page);
    await expect(page.getByRole('checkbox', { name: '日语', exact: true })).toBeChecked();
    await expect(page.getByLabel('文字识别后动作', { exact: true })).toHaveValue('copy');
    await page.getByRole('checkbox', { name: '韩语', exact: true }).check();
    await closeSettingsPanel(page);
    const saved = await page.evaluate(() => window.easyshot.recognitionPreferences());
    expect(saved.ok && saved.value.languages.includes('kor')).toBe(false);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP CLIPBOARD');
  } finally { await finish(app, root); }
});

for (const fixture of [
  { language: 'jpn', label: '日语', text: 'こんにちは世界', font: 'Hiragino Sans' },
  { language: 'kor', label: '韩语', text: '안녕하세요 세계', font: 'AppleGothic' },
  { language: 'chi_tra', label: '繁體中文', text: '歡迎使用繁體中文', font: 'Songti TC' },
]) {
  test(`bundled ${fixture.language} recognizes actual Unicode offline and copies exact text`, async () => {
    test.skip(windowsOcrLanguages !== undefined && !windowsOcrLanguages.has(fixture.language),
      `Windows 未安装 ${fixture.language} 的文字识别语言包，Windows.Media.Ocr 无法加载该语言`);
    const { app, page, root } = await setup();
    try {
      await page.context().setOffline(true);
      await settings(page);
      await page.getByRole('checkbox', { name: 'English', exact: true }).uncheck();
      await page.getByRole('checkbox', { name: '简体中文', exact: true }).uncheck();
      await page.getByRole('checkbox', { name: fixture.label, exact: true }).check();
      await page.getByRole('button', { name: '保存识别偏好', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '设置', exact: true }).getByRole('status')).toContainText('已保存识别偏好');
      await closeSettingsPanel(page);
      const png = await page.evaluate(({ text, font }) => {
        const c = document.createElement('canvas'); c.width = 1100; c.height = 240;
        const context = c.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, c.width, c.height);
        context.fillStyle = '#000'; context.font = `64px "${font}"`; context.fillText(text, 60, 150); return c.toDataURL();
      }, fixture);
      const path = join(root, 'unicode.png'); await writeFile(path, Buffer.from(png.split(',')[1], 'base64'));
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
      // A fresh capture replaces the document, and Import image lives in the sidebar the editor hides.
      await backToLibrary(page);
      await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
      await openMoreMenu(page);
      await page.locator('.editor-header').getByRole('button', { name: '识别文字', exact: true }).click();
      const viewer = await openOcrViewer(app);
      const actual = await viewer.locator('.ocr-viewer-text').innerText();
      expect(actual.replace(/\s/g, '')).toBe(fixture.text.replace(/\s/g, ''));
      await viewer.getByRole('button', { name: '复制', exact: true }).click();
      await expect(viewer.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(actual);
      const engine = await app.evaluate(({ app }, { binary }) => {
        const path = process.getBuiltinModule('path');
        const fs = process.getBuiltinModule('fs');
        return { exists: fs.existsSync(binary), tesseract: fs.existsSync(path.join(app.getAppPath(), 'node_modules/tesseract.js')) };
      }, { binary: ocrHelper });
      expect(engine.exists).toBe(true);
      expect(engine.tesseract).toBe(false);
      await closeOcrViewer(app);
    } finally { await finish(app, root); }
  });
}

test('recognition menu actions auto-copy actual OCR and Unicode QR without opening URLs, retaining pixels or replacing dirty edits', async () => {
  const { app, page, root } = await setup();
  try {
    const saved = await page.evaluate(() => window.easyshot.setRecognitionPreferences({ languages: ['eng'], ocrAction: 'copy', qrAction: 'copy' }));
    expect(saved.ok).toBe(true);
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    const before = await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL());
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 800; c.height = 240;
      const context = c.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 800, 240);
      context.fillStyle = '#000'; context.font = '52px Arial'; context.fillText('SHORTCUT OCR 2026', 40, 120); return c.toDataURL();
    });

    await captureFixture(app, png, 800, 240);
    await app.evaluate(({ Menu }) => { const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('recognize-ocr')!; item.click(item, menu, { triggeredByAccelerator: false }); });
    await select(app, page, 800, 240);
    const viewer = await openOcrViewer(app);
    await expect(viewer.locator('.ocr-viewer-text')).toHaveText('SHORTCUT OCR 2026');
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('SHORTCUT OCR 2026');
    await closeOcrViewer(app);
    const payload = 'https://example.invalid/?文字=日本語한국어繁體中文';
    await captureFixture(app, await QRCode.toDataURL(payload, { width: 360, margin: 4 }), 360, 360);
    await app.evaluate(({ Menu, shell }) => {
      shell.openExternal = async () => { throw new Error('Recognition must never open URLs'); };
      const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('recognize-qr')!; item.click(item, menu, { triggeredByAccelerator: false });
    });
    await select(app, page, 360, 360);
    const qrViewer = await openQrViewer(app);
    await expect(qrViewer.getByLabel('二维码内容', { exact: true })).toHaveText(payload);
    await expect(qrViewer.getByRole('status')).toContainText('已自动复制二维码内容到剪贴板');
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(payload);
    await closeOcrViewer(app);
    expect(await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).toBe(before);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    expect(await page.evaluate(async () => { const r = await window.easyshot.history(); if (!r.ok) throw new Error(r.error); return r.value.length; })).toBe(0);
  } finally { await finish(app, root); }
});

test('invalid language drafts remain editable and focus an explicit save error without overwriting preferences', async () => {
  const { app, page, root } = await setup();
  try {
    await settings(page);
    await page.getByRole('checkbox', { name: 'English', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: '简体中文', exact: true }).uncheck();
    await page.getByLabel('文字识别后动作', { exact: true }).selectOption('copy');
    await expect(page.getByLabel('文字识别后动作', { exact: true })).toHaveValue('copy');
    await page.getByRole('button', { name: '保存识别偏好', exact: true }).click();
    const error = page.getByRole('dialog', { name: '设置', exact: true }).getByRole('alert');
    await expect(error).toContainText('语言');
    await expect(error).toBeFocused();
    const saved = await page.evaluate(() => window.easyshot.recognitionPreferences());
    expect(saved).toEqual({ ok: true, value: defaults });
    await page.getByRole('checkbox', { name: '日语', exact: true }).check();
    await page.getByRole('button', { name: '保存识别偏好', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '设置', exact: true }).getByRole('status')).toContainText('已保存识别偏好');
  } finally { await finish(app, root); }
});

test('real recognition results survive clipboard failures and can be copied again without rerunning OCR or QR', async () => {
  const { app, page, root } = await setup();
  try {
    expect((await page.evaluate(() => window.easyshot.setRecognitionPreferences({ languages: ['eng'], ocrAction: 'copy', qrAction: 'copy' }))).ok).toBe(true);
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText('KEEP ON COPY ERROR');
      const original = clipboard.writeText.bind(clipboard);
      clipboard.writeText = text => { if (text !== 'RESTORE COPY') throw new Error('fixture clipboard denied'); clipboard.writeText = original; };
    });
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 800; c.height = 240; const x = c.getContext('2d')!;
      x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 240); x.fillStyle = '#000'; x.font = '52px Arial'; x.fillText('COPY RETRY 2026', 40, 120); return c.toDataURL();
    });
    await captureFixture(app, png, 800, 240);
    // Recognize selection is a capture action on the sidebar the editor hides, so the overlay starts from the library.
    await backToLibrary(page);
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '框选识别文字', exact: true }).click(); await select(app, page, 800, 240);
    const viewer = await openOcrViewer(app);
    await expect(viewer.getByRole('alert')).toContainText('clipboard denied');
    await expect(viewer.locator('.ocr-viewer-text')).toHaveText('COPY RETRY 2026');
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP ON COPY ERROR');
    await app.evaluate(({ clipboard }) => clipboard.writeText('RESTORE COPY'));
    await viewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('COPY RETRY 2026');
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    await closeOcrViewer(app);
    await app.evaluate(({ clipboard }) => {
      const original = clipboard.writeText.bind(clipboard);
      clipboard.writeText = text => { if (text !== 'RESTORE COPY') throw new Error('fixture clipboard denied'); clipboard.writeText = original; };
    });
    const payload = '二维码复制失败后仍可核对';
    await captureFixture(app, await QRCode.toDataURL(payload, { width: 360, margin: 4 }), 360, 360);
    await openHomeDrawer(page);
    await page.getByRole('button', { name: '框选识别二维码', exact: true }).click(); await select(app, page, 360, 360);
    const qrViewer = await openQrViewer(app);
    await expect(qrViewer.getByRole('alert')).toContainText('clipboard denied');
    await expect(qrViewer.getByLabel('二维码内容', { exact: true })).toHaveText(payload);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('COPY RETRY 2026');
    await app.evaluate(({ clipboard }) => clipboard.writeText('RESTORE COPY'));
    await qrViewer.getByRole('button', { name: '复制', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(payload);
    await expect(qrViewer.getByRole('alert')).toHaveCount(0);
    await closeOcrViewer(app);
  } finally { await finish(app, root); }
});

test('empty recognition and cancelled real workers never auto-copy; a broken engine and invalid IPC fail explicitly', async () => {
  const { app, page, root } = await setup();
  try {
    expect((await page.evaluate(() => window.easyshot.setRecognitionPreferences({ languages: ['eng'], ocrAction: 'copy', qrAction: 'copy' }))).ok).toBe(true);
    await app.evaluate(({ clipboard }) => clipboard.writeText('KEEP EMPTY CANCEL'));
    const blank = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 800; c.height = 240; const x = c.getContext('2d')!;
      x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 240); return c.toDataURL();
    });
    await captureFixture(app, blank, 800, 240);
    // Recognize text is a capture action the editor hides with the sidebar, so the overlay is started with
    // the exact call that rail button makes — which also keeps this document open for the menu below.
    await page.evaluate(() => { void window.easyshot.captureRecognitionRegion('ocr'); });
    await select(app, page, 800, 240);
    const viewer = await openOcrViewer(app);
    await expect(viewer.getByText('未识别到文字。请检查图片清晰度，或裁剪到需要识别的区域。', { exact: true })).toBeVisible();
    await expect(viewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP EMPTY CANCEL');
    await closeOcrViewer(app);
    const invalid = await page.evaluate(png => window.easyshot.recognizeText(png, ['../eng']), blank);
    expect(invalid.ok).toBe(false); if (!invalid.ok) expect(invalid.error).toContain('不支持的识别语言');
    const failure = await app.evaluate(async ({ app }, { binary }) => {
      const path = process.getBuiltinModule('path');
      const module = path.join(app.getAppPath(), 'dist-electron/electron/ocr.js');
      const { OcrService } = process.getBuiltinModule('module').createRequire(module)(module);
      // Windows validates the installed language pack before decoding, so the probe uses one this host has
      // (eng) to reach the decode failure the assertion describes; macOS bundles the less common jpn.
      try { await new OcrService().recognize(Buffer.from('not an image'), binary, () => {}, [process.platform === 'win32' ? 'eng' : 'jpn']); return ''; }
      catch (error) { return error.message; }
    }, { binary: ocrHelper });
    expect(failure).toContain('无法解析图片数据');
    const paths = await app.evaluate(({ app }) => ({ module: process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/electron/ocr.js') }));
    const started = join(root, 'slow-ocr-started');
    // The slow worker has to be spawnable on every host, so it is a Node script run by the
    // test runner's own interpreter rather than a POSIX shell script.
    const slow = join(root, 'slow-ocr.cjs');
    await writeFile(slow, [
      'const fs = require("fs");',
      'let bytes = 0;',
      'process.stdin.on("data", chunk => { bytes += chunk.length; });',
      `process.stdin.on("end", () => {`,
      `  fs.writeFileSync(${JSON.stringify(started)}, String(bytes));`,
      `  setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'result', text: 'SLOW OCR', confidence: 99 }) + '\n')}), 5000);`,
      '});',
    ].join('\n'));
    await app.evaluate(({ }, { paths, slow, node }) => {
      const { OcrService } = process.getBuiltinModule('module').createRequire(paths.module)(paths.module);
      const original = OcrService.prototype.recognize;
      OcrService.prototype.recognize = function (image, _binary, progress, languages, layout) {
        this.prefixArgs = [slow];
        return original.call(this, image, node, progress, languages, layout);
      };
    }, { paths, slow, node: process.execPath });
    // Recognizing the edited document is a header action, and the menu that carries it starts closed.
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '识别文字', exact: true }).click();
    const slowViewer = await openOcrViewer(app);
    await expect.poll(() => existsSync(started)).toBe(true);
    await slowViewer.getByRole('button', { name: '取消识别', exact: true }).click();
    await expect(slowViewer.getByRole('status')).toContainText('已取消文字识别');
    await expect(slowViewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP EMPTY CANCEL');
    await closeOcrViewer(app);
    expect(ocrViewerWindow(app)).toBeUndefined();
    await app.context().addInitScript(() => {
      const Original = window.Worker;
      window.Worker = class extends Original {
        postMessage(message: unknown, options?: StructuredSerializeOptions) { setTimeout(() => super.postMessage(message, options), 1000); }
      };
    });
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '识别二维码', exact: true }).click();
    const qrViewer = await openQrViewer(app);
    await qrViewer.getByRole('button', { name: '取消二维码识别', exact: true }).click();
    await expect(qrViewer.getByRole('status')).toContainText('已取消二维码识别');
    await expect(qrViewer.getByRole('button', { name: '复制', exact: true })).toBeDisabled();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('KEEP EMPTY CANCEL');
    await closeOcrViewer(app);
  } finally { await finish(app, root); }
});

test('corrupt startup preferences remain visible, retryable and unmodified rather than silently resetting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recognition-startup-'));
  const path = join(root, 'recognition-preferences.json'), bytes = '{"version":9,"preferences":{}}';
  await writeFile(path, bytes);
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const dialog = await openSettings(page);
    await expect(dialog.getByText('识别偏好加载失败')).toBeVisible();
    await dialog.getByRole('tab', { name: '识别', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('版本');
    await expect(dialog.getByRole('button', { name: '保存识别偏好', exact: true })).toBeDisabled();
    expect((await page.evaluate(() => window.easyshot.setRecognitionPreferences({ languages: ['eng'], ocrAction: 'review', qrAction: 'review' }))).ok).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(bytes);
    await writeFile(path, JSON.stringify({ version: 1, preferences: defaults }));
    await dialog.getByRole('button', { name: '重新加载识别偏好', exact: true }).click();
    await dialog.getByRole('button', { name: '保存识别偏好', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('已保存识别偏好');
  } finally { await finish(app, root); }
});
