import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Windows generated native PNG passes scrolling-preview IPC, manual capture lifecycle and image persistence without OS capture', async () => {
  test.skip(process.platform !== 'win32', 'Windows cursor-free PNG pipeline');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-window-frame-synthetic-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  try {
    const main = await app.firstWindow();
    await expect(main.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    await app.evaluate(async ({ app }) => {
      const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      const { WindowFrames } = require(path.join(app.getAppPath(), 'dist-electron/electron/window-frames.js'));
      const { ScrollInput } = require(path.join(app.getAppPath(), 'dist-electron/electron/scroll-input.js'));
      const value = await new Promise<any>((resolve, reject) => process.getBuiltinModule('child_process').execFile(
        nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'desktop'), ['--window-frame-self-test'],
        { timeout: 10000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
      const png = Buffer.from(value.png, 'base64'), bounds = { x: 0, y: 0, width: 64, height: 43 };
      WindowFrames.prototype.frame = async sourceId => {
        if (sourceId !== 'window:123:0') throw new Error('Synthetic source mismatch');
        return { png, width: 96, height: 64, target: { bounds, physical: { x: 0, y: 0, width: 96, height: 64 }, displays: 'synthetic' } };
      };
      ScrollInput.prototype.bounds = async () => bounds;
      ScrollInput.prototype.start = async () => { throw new Error('Synthetic manual test must not send native input'); };
    });
    const preview = await main.evaluate(() => window.easyshot.captureFrame('window:123:0', true));
    expect(preview.ok).toBe(true); if (!preview.ok) throw new Error(preview.error);
    expect(preview.value).toMatchObject({ width: 96, height: 64 });
    const manual = await main.evaluate(() => window.easyshot.startManualScroll('window:123:0', { x: 0, y: 0, width: 96, height: 64 }, { width: 96, height: 64 }));
    expect(manual.ok, manual.ok ? '' : manual.error).toBe(true);
    expect((await main.evaluate(() => window.easyshot.autoScrollFrame()))).toMatchObject({ ok: true, value: { width: 96, height: 64 } });
    expect((await main.evaluate(() => window.easyshot.stepAutoScroll())).ok).toBe(false);
    expect(await main.evaluate(() => window.easyshot.stopAutoScroll())).toMatchObject({ ok: true });
    const stored = await main.evaluate(dataUrl => window.easyshot.retainImage(dataUrl, 'Synthetic native window', true), preview.value.dataUrl);
    expect(stored.ok).toBe(true);
    const decoded = await app.evaluate(({ nativeImage }, dataUrl) => {
      const image = nativeImage.createFromDataURL(dataUrl); return { size: image.getSize(), pixel: [...image.toBitmap().subarray(0, 4)] };
    }, preview.value.dataUrl);
    expect(decoded).toEqual({ size: { width: 96, height: 64 }, pixel: [51, 102, 204, 255] });
    const history = await main.evaluate(() => window.easyshot.history());
    expect(history.ok && history.value.length).toBe(1);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
