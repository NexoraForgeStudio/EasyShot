import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { OcrLanguage } from '../../src/shared/model';
import { closeOcrViewer, openMoreMenu, openOcrViewer } from './annotation-fixture';

test('Windows real OCR recognizes generated multi-line pixels through isolated IPC and the result viewer', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows installed OCR runtime');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-ocr-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const capabilities = await app.evaluate(async ({ app }) => {
      const path = process.getBuiltinModule('path');
      const require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      const binary = nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'ocr');
      return new Promise<{ engine: string; languages: OcrLanguage[]; maxImageDimension: number }>((resolve, reject) =>
        process.getBuiltinModule('child_process').execFile(binary, ['--capabilities'], { timeout: 10000, windowsHide: true },
          (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
    });
    await writeFile(info.outputPath('ocr-capabilities.json'), JSON.stringify(capabilities, null, 2));
    test.skip(!capabilities.languages.includes('eng'), 'Install the English Windows OCR language pack for this acceptance');
    const saved = await page.evaluate(() => window.easyshot.setRecognitionPreferences({ languages: ['eng'], ocrAction: 'review', qrAction: 'review' }));
    expect(saved.ok).toBe(true);
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 240;
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = 'black'; context.font = '48px Arial';
      context.fillText('LOCAL WINDOWS OCR 2026', 40, 90); context.fillText('SECOND LINE 12345', 40, 180);
      return canvas.toDataURL('image/png');
    });
    const recognized = await page.evaluate(png => window.easyshot.recognizeText(png, ['eng'], true), png);
    expect(recognized.ok, recognized.ok ? '' : recognized.error).toBe(true);
    if (!recognized.ok) throw new Error(recognized.error);
    expect(recognized.value.text).toContain('LOCAL WINDOWS OCR 2026');
    expect(recognized.value.text).toContain('\n');
    expect(recognized.value.text).toContain('SECOND LINE 12345');
    expect(recognized.value.lines).toHaveLength(2);
    for (const line of recognized.value.lines!) {
      expect(line.x).toBeGreaterThanOrEqual(0); expect(line.y).toBeGreaterThanOrEqual(0);
      expect(line.x + line.width).toBeLessThanOrEqual(1000); expect(line.y + line.height).toBeLessThanOrEqual(240);
    }
    const tooWide = await page.evaluate(max => {
      const canvas = document.createElement('canvas'); canvas.width = max + 1; canvas.height = 16;
      const context = canvas.getContext('2d')!; context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height);
      return window.easyshot.recognizeText(canvas.toDataURL('image/png'), ['eng']);
    }, capabilities.maxImageDimension);
    expect(tooWide.ok).toBe(false); if (!tooWide.ok) expect(tooWide.error).toContain('单边最多支持');
    const input = join(root, 'generated-ocr.png'); await writeFile(input, Buffer.from(png.split(',')[1], 'base64'));
    await app.evaluate(({ dialog }, input) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] }); }, input);
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await openMoreMenu(page);
    await page.locator('.editor-header').getByRole('button', { name: '识别文字', exact: true }).click();
    const viewer = await openOcrViewer(app);
    await expect(viewer.locator('.ocr-viewer-text')).toContainText('LOCAL WINDOWS OCR 2026');
    await expect(viewer.locator('.ocr-viewer-text')).toContainText('SECOND LINE 12345');
    await expect(viewer.getByRole('button', { name: '复制', exact: true })).toBeEnabled();
    // Review mode only; deliberately never click Copy or read the clipboard.
    await closeOcrViewer(app);
    const history = await page.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value.length).toBe(1);
    const report: any = { scope: 'generated-image-only', capabilities, english: recognized.value, oversizedImageRejected: true, clipboard: false };
    if (capabilities.languages.includes('chi_sim')) {
      const chinese = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 200;
        const context = canvas.getContext('2d')!;
        context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'black'; context.font = '64px "Microsoft YaHei", sans-serif'; context.fillText('本地文字识别 2026', 40, 120);
        return window.easyshot.recognizeText(canvas.toDataURL('image/png'), ['chi_sim', 'eng'], true);
      });
      report.chinese = chinese;
      await writeFile(info.outputPath('ocr-acceptance.json'), JSON.stringify(report, null, 2));
      expect(chinese.ok, chinese.ok ? '' : chinese.error).toBe(true);
      if (chinese.ok) { expect(chinese.value.text.replace(/\s/g, '')).toContain('本地文字识别2026'); report.chinese = chinese.value; }
    } else { report.chinese = 'Chinese OCR language not installed; not verified'; }
    await writeFile(info.outputPath('ocr-acceptance.json'), JSON.stringify(report, null, 2));
    const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'windows-ocr-acceptance.json'), JSON.stringify(report, null, 2));
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
