import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('opt-in Windows native wheel scrolls only the owned target, restores the cursor and stops on target movement', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.EASYSHOT_LIVE_WINDOWS_SCROLL !== 'owned-window-only',
    'Separate native mouse/wheel consent required; ordinary regression posts no OS input');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-live-scroll-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'data') } });
  let target: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    target = await electron.launch({ args: [resolve('tests/e2e/windows-scroll-target.cjs')],
      env: { ...process.env, EASYSHOT_SCROLL_TARGET_DATA: join(root, 'target-data') } });
    const targetPage = await target.firstWindow();
    await expect(targetPage.locator('section')).toHaveCount(80);
    const geometry = await target.evaluate(({ screen }) => {
      const window = (globalThis as any).ownedScrollWindow, display = screen.getPrimaryDisplay(), bounds = window.getBounds();
      if (bounds.x < display.bounds.x || bounds.y < display.bounds.y || bounds.x + bounds.width > display.bounds.x + display.bounds.width
        || bounds.y + bounds.height > display.bounds.y + display.bounds.height) throw new Error('Owned target must fit the primary display');
      const handle = window.getNativeWindowHandle();
      return { id: handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE()),
        bounds, physical: screen.dipToScreenRect(window, bounds), scaleFactor: display.scaleFactor };
    });
    await app.evaluate(({ BrowserWindow, app }) => {
      BrowserWindow.getAllWindows().forEach(window => window.hide());
      const path = process.getBuiltinModule('path'), require = process.getBuiltinModule('module').createRequire(path.join(app.getAppPath(), 'package.json'));
      const { nativeHelperPath } = require(path.join(app.getAppPath(), 'dist-electron/electron/native-platform.js'));
      const { ScrollInput } = require(path.join(app.getAppPath(), 'dist-electron/electron/scroll-input.js'));
      const binary = nativeHelperPath(path.join(app.getAppPath(), 'vendor'), false, 'input');
      Object.assign(globalThis, { ownedScrollController: new ScrollInput(binary), ownedScrollBinary: binary });
    });
    const cursor = () => app.evaluate(() => new Promise<{ x: number; y: number }>((resolve, reject) =>
      process.getBuiltinModule('child_process').execFile((globalThis as any).ownedScrollBinary, ['--pointer-position'],
        { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout)))));
    const original = await cursor();
    await app.evaluate(async (_electron, id) => { await (globalThis as any).ownedScrollController.start(id, { x: .1, y: .1, width: .8, height: .8 }); }, geometry.id);
    const parked = await cursor();
    expect(Math.abs(parked.x - (geometry.physical.x + geometry.physical.width / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs(parked.y - (geometry.physical.y + geometry.physical.height / 2))).toBeLessThanOrEqual(2);
    const offsets = [await targetPage.evaluate(() => scrollY)];
    for (let step = 0; step < 3; step++) {
      await app.evaluate(async () => { await (globalThis as any).ownedScrollController.step(); });
      await expect.poll(() => targetPage.evaluate(() => (globalThis as any).nativeWheelStats.count)).toBe(step + 1);
      // Native ACK means SendInput succeeded, not that browser smooth scrolling
      // finished. Follow the production settle delay and sample a stable offset.
      const settled = await targetPage.evaluate(async () => {
        await new Promise(resolve => setTimeout(resolve, 250));
        let last = scrollY, stable = 0;
        const deadline = performance.now() + 3000;
        while (stable < 5) {
          if (performance.now() > deadline) throw new Error('Owned target scrolling did not settle');
          await new Promise(resolve => requestAnimationFrame(resolve));
          const current = scrollY; stable = Math.abs(current - last) < .1 ? stable + 1 : 0; last = current;
        }
        return { offset: scrollY, height: innerHeight };
      });
      await expect.poll(() => targetPage.evaluate(() => scrollY)).toBeGreaterThan(offsets.at(-1)!);
      const { offset: next, height } = settled;
      expect(next - offsets.at(-1)!, 'The current wheel settings must leave overlap for stitching').toBeLessThan(height);
      offsets.push(next);
    }
    await app.evaluate(async () => { const controller = (globalThis as any).ownedScrollController; await Promise.all([controller.stop(), controller.stop()]); });
    const restored = await cursor();
    expect(restored).toEqual(original);
    const beforeGuard = await targetPage.evaluate(() => (globalThis as any).nativeWheelStats.count);
    await app.evaluate(async (_electron, id) => { await (globalThis as any).ownedScrollController.start(id, { x: .1, y: .1, width: .8, height: .8 }); }, geometry.id);
    await target.evaluate(() => {
      const window = (globalThis as any).ownedScrollWindow, bounds = window.getBounds();
      window.setBounds({ ...bounds, x: bounds.x + 16 });
    });
    const movementError = await app.evaluate(async () => {
      try { await (globalThis as any).ownedScrollController.step(); return ''; }
      catch (error) { return String(error); }
    });
    expect(movementError).toMatch(/移动|遮挡|关闭/);
    expect(await targetPage.evaluate(() => (globalThis as any).nativeWheelStats.count)).toBe(beforeGuard);
    expect(await cursor()).toEqual(original);
    const report = { scope: 'owned-window-native-input-only', osPixelsCaptured: false, clipboard: false,
      target: { width: geometry.bounds.width, height: geometry.bounds.height, scaleFactor: geometry.scaleFactor },
      offsets, cursorRestored: true, movementGuard: movementError,
      wheel: await targetPage.evaluate(() => (globalThis as any).nativeWheelStats),
      productionWindowAcquisitionAndStitchingVerified: false };
    await writeFile(info.outputPath('native-scroll-acceptance.json'), JSON.stringify(report, null, 2));
    const artifacts = resolve('artifacts/windows-live-recording'); await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'native-scroll-acceptance.json'), JSON.stringify(report, null, 2));
  } finally {
    await app.evaluate(async () => { await (globalThis as any).ownedScrollController?.stop(); }).catch(() => {});
    await target?.close().catch(() => {});
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close(); await rm(root, { recursive: true, force: true });
  }
});
