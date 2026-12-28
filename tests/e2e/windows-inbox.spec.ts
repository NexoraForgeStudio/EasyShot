import { test, expect, _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Windows system screenshot intake uses the real inbox service, preserves sources and stops on disable', async () => {
  test.skip(process.platform !== 'win32', 'Windows screenshot intake');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-windows-inbox-e2e-'));
  const screenshots = join(root, 'Screenshots');
  await mkdir(screenshots);
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: join(root, 'app-data') } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'EasyShot', exact: true })).toBeVisible();
    const png = async (color: string) => Buffer.from(await page.evaluate(color => {
      const canvas = document.createElement('canvas'); canvas.width = 72; canvas.height = 48;
      const context = canvas.getContext('2d')!;
      context.fillStyle = color; context.fillRect(0, 0, 72, 48);
      return canvas.toDataURL('image/png').split(',')[1];
    }, color), 'base64');
    await writeFile(join(screenshots, 'before-enabling.png'), await png('#000000'));

    // Only replace the OS folder lookup and delivery sink. The actual Inbox,
    // watcher, preference persistence, isolated preload and settings UI run.
    await app.evaluate(async ({ app, ipcMain }, params) => {
      const { join } = process.getBuiltinModule('path');
      const require = process.getBuiltinModule('module').createRequire(join(app.getAppPath(), 'package.json'));
      const { Inbox } = require(join(app.getAppPath(), 'dist-electron/electron/inbox.js'));
      const received: { name: string; bytes: string }[] = [];
      let screenshotFolder = params.screenshots;
      const inbox = new Inbox({
        root: params.root, desktop: params.root,
        systemScreenshotFolder: async () => screenshotFolder,
        ingest: async (bytes: Buffer, name: string) => { received.push({ name, bytes: bytes.toString('base64') }); },
      });
      await inbox.initialize();
      Object.assign(globalThis, { windowsInboxFixture: { inbox, received, setFolder: (path: string) => { screenshotFolder = path; } } });
      for (const channel of ['easyshot:inbox-preferences', 'easyshot:inbox-system-status', 'easyshot:inbox-preferences-set']) {
        ipcMain.removeHandler(channel);
      }
      ipcMain.handle('easyshot:inbox-preferences', () => ({ ok: true, value: inbox.current }));
      ipcMain.handle('easyshot:inbox-system-status', async () => ({ ok: true, value: await inbox.systemStatus() }));
      ipcMain.handle('easyshot:inbox-preferences-set', async (_event, value) => {
        try { return { ok: true, value: await inbox.setPreferences(value) }; }
        catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
      });
    }, { root: join(root, 'fixture-data'), screenshots });

    const received = () => app.evaluate(() => (globalThis as any).windowsInboxFixture.received as { name: string; bytes: string }[]);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '设置' });
    await dialog.getByRole('tab', { name: '收件箱', exact: true }).click();
    const panel = dialog.getByRole('tabpanel');
    const automatic = panel.getByLabel('自动导入系统截图', { exact: true });
    const save = panel.getByRole('button', { name: '保存收件箱设置', exact: true });
    await expect(automatic).toBeEnabled();
    await expect(panel.getByLabel('监听桌面截图', { exact: true })).toBeDisabled();
    await expect(panel.getByText(`系统截图目录：${screenshots}`, { exact: true })).toBeVisible();
    await automatic.check(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    expect(await received()).toEqual([]);

    const first = await png('#3399ff');
    await writeFile(join(screenshots, '系统截图 (1).png'), first);
    await expect.poll(async () => (await received()).length).toBe(1);
    expect(await app.evaluate(({ nativeImage }, images) => {
      const original = nativeImage.createFromBuffer(Buffer.from(images.original, 'base64'));
      const imported = nativeImage.createFromBuffer(Buffer.from(images.imported, 'base64'));
      return imported.toBitmap().equals(original.toBitmap()) && imported.getSize().width === 72 && imported.getSize().height === 48;
    }, { original: first.toString('base64'), imported: (await received())[0].bytes })).toBe(true);
    expect(await readFile(join(screenshots, '系统截图 (1).png'))).toEqual(first);

    // Selecting the automatic source as a custom folder must not double-import.
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, screenshots);
    await panel.getByRole('button', { name: '添加文件夹', exact: true }).click(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await writeFile(join(screenshots, 'renamed.png'), await png('#ff6633'));
    await expect.poll(async () => (await received()).length).toBe(2);
    await page.waitForTimeout(1800);
    expect((await received()).length).toBe(2);

    const own = join(screenshots, 'own-export.png');
    await app.evaluate((_, path) => { (globalThis as any).windowsInboxFixture.inbox.markOwnWrite(path.toUpperCase()); }, own);
    await writeFile(own, await png('#44aa77'));
    await page.waitForTimeout(2200);
    expect((await received()).length).toBe(2);

    await panel.getByRole('button', { name: `移除文件夹 ${screenshots}`, exact: true }).click();
    await automatic.uncheck(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await writeFile(join(screenshots, 'while-disabled.png'), await png('#aa77dd'));
    await page.waitForTimeout(2000);
    expect((await received()).length).toBe(2);
    await automatic.check(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await writeFile(join(screenshots, 'after-reenabling.png'), await png('#dddd44'));
    await expect.poll(async () => (await received()).length).toBe(3);
    expect((await received()).map(value => value.name)).toEqual(['系统截图 (1)', 'renamed', 'after-reenabling']);
    const stored = JSON.parse(await readFile(join(root, 'fixture-data', 'inbox.json'), 'utf8'));
    expect(stored.preferences).toMatchObject({ systemCapture: true, watchDesktop: false, clipboard: false, folders: [] });
    expect(await readFile(join(screenshots, 'before-enabling.png'))).not.toHaveLength(0);

    // A folder that has not been created yet is a supported waiting state.
    await automatic.uncheck(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    const future = join(root, 'not-created-yet');
    await app.evaluate((_, path) => { (globalThis as any).windowsInboxFixture.setFolder(path); }, future);
    await dialog.getByRole('tab', { name: '通用', exact: true }).click();
    await dialog.getByRole('tab', { name: '收件箱', exact: true }).click();
    await expect(panel.getByText('目录尚未创建；系统首次保存截图后会自动开始接收', { exact: true })).toBeVisible();
    await automatic.check(); await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await mkdir(future);
    await writeFile(join(future, 'first-save.png'), await png('#22aacc'));
    await expect.poll(async () => (await received()).length).toBe(4);
    expect((await received())[3].name).toBe('first-save');
    await panel.getByRole('button', { name: '刷新截图目录', exact: true }).click();
    await expect(panel.getByText('目录尚未创建；系统首次保存截图后会自动开始接收', { exact: true })).toBeHidden();
    await writeFile(join(future, 'during-unchanged-save.png'), await png('#dd4499'));
    await save.click();
    await expect(panel.getByRole('status')).toContainText('已保存收件箱设置');
    await expect.poll(async () => (await received()).length).toBe(5);
    expect(await page.evaluate(() => window.easyshot.setLocale('en'))).toMatchObject({ ok: true });
    await expect(page.getByLabel('Automatically import system screenshots', { exact: true })).toBeChecked();
    await expect(page.getByText(`System screenshot folder: ${future}`, { exact: true })).toBeVisible();
  } finally {
    await app.evaluate(async ({ dialog }) => {
      await (globalThis as any).windowsInboxFixture?.inbox.dispose();
      dialog.showMessageBoxSync = () => 1;
    });
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
