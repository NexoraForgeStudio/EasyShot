import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSettings, openHomeDrawer, openSettings, stubDirectScroll, stubWindowFrame } from './annotation-fixture';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-source-picker-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  await stubDirectScroll(app);
  await stubWindowFrame(app);
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }, module) => {
    const { ScrollInput } = process.getBuiltinModule('module').createRequire(module)(process.getBuiltinModule('url').fileURLToPath(module));
    ScrollInput.prototype.bounds = async () => ({ x: 0, y: 0, width: 400, height: 300 });
    systemPreferences.getMediaAccessStatus = () => 'granted';
    const image = nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, 240), { width: 400, height: 300 });
    const icon = image.resize({ width: 24, height: 24 });
    process.env.EASYSHOT_PICKER_READS = '0';
    desktopCapturer.getSources = async () => {
      process.env.EASYSHOT_PICKER_READS = String(Number(process.env.EASYSHOT_PICKER_READS) + 1);
      const browser = process.env.EASYSHOT_PICKER_BROWSER;
      const fail = process.env.EASYSHOT_PICKER_FAIL;
      const delay = Number(process.env.EASYSHOT_PICKER_DELAY ?? 0);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (fail) throw new Error('无法刷新来源：测试桌面会话已断开');
      return [
        { id: 'screen:1:0', name: '内建显示器', thumbnail: image, display_id: '1', appIcon: null },
        { id: 'window:11:0', name: '编辑器', thumbnail: image, display_id: '', appIcon: icon },
        ...(browser ? [{ id: 'window:12:0', name: '项目看板 · Chrome', thumbnail: image, display_id: '', appIcon: icon }] : []),
      ];
    };
  }, new URL('../../dist-electron/electron/scroll-input.js', import.meta.url).href);
  // The rail folds Scrolling capture under More actions, so the picker is reached through the drawer it now lives in.
  await openHomeDrawer(page);
  await page.getByRole('button', { name: '滚动截图', exact: true }).click();
  await page.getByRole('button', { name: '更多来源', exact: true }).click();
  return { app, page, root };
}
async function cleanup(fixture: Awaited<ReturnType<typeof setup>>) {
  await fixture.app.close(); await rm(fixture.root, { recursive: true, force: true });
}

test('release label distinguishes the categorized source picker from the previous installed version', async () => {
  const fixture = await setup();
  try {
    // The build used to stamp its version on the sidebar footer the redesign deleted; the app keeps one
    // release label now, in the about panel, so that is where the installed version is read. The
    // 2026-11-09 release moved 0.32.0 to 1.0.0, so the label follows package.json instead of a
    // hard-coded number that goes stale with every release.
    const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    const dialog = await openSettings(fixture.page, 'about');
    await expect(dialog.getByText(`版本 ${version}`, { exact: true })).toBeVisible();
    await closeSettings(dialog);
  } finally { await cleanup(fixture); }
});

test('source API includes application icons so browser windows are identifiable beside their page titles', async () => {
  const fixture = await setup(), { app, page } = fixture;
  try {
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_BROWSER = '1'; });
    const result = await page.evaluate(() => window.easyshot.sources());
    expect(result.ok && result.value.find(source => source.id === 'window:12:0')).toMatchObject({
      name: '项目看板 · Chrome', appIcon: expect.stringContaining('data:image/png;base64,'),
    });
  } finally { await cleanup(fixture); }
});

test('scroll picker groups windows, screens and webpage addresses without pretending browser tabs are available', async ({}, info) => {
  const fixture = await setup(), { page } = fixture;
  try {
    await expect(page.getByRole('tab', { name: '窗口', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择 内建显示器', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '选择 编辑器', exact: true }).click();
    await page.getByRole('tab', { name: '屏幕', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择 内建显示器', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '选择跨显示器桌面', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择截图区域', exact: true })).toBeDisabled();
    await page.getByRole('tab', { name: '网页地址', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '网页地址', exact: true })).toBeVisible();
    await expect(page.getByText(/不继承浏览器登录状态/)).toBeVisible();
    await expect(page.getByRole('tab', { name: /标签页/ })).toHaveCount(0);
    await page.getByRole('tab', { name: '窗口', exact: true }).click();
    await page.screenshot({ path: info.outputPath('categorized-sources.png') });
  } finally { await cleanup(fixture); }
});

test('refresh discovers a browser opened after the dialog and search finds it by webpage title', async () => {
  const fixture = await setup(), { app, page } = fixture;
  try {
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true })).toHaveCount(0);
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_BROWSER = '1'; });
    await page.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: '搜索截图来源', exact: true }).fill('项目看板');
    await expect(page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择截图区域', exact: true })).toBeEnabled();
    const sources = await page.evaluate(() => window.easyshot.sources());
    expect(sources.ok && sources.value.find(source => source.id === 'window:12:0')).toMatchObject({ appIcon: expect.stringContaining('data:image/png;base64,') });
  } finally { await cleanup(fixture); }
});

test('returning focus refreshes windows and an old pending response cannot hide a newly opened browser', async () => {
  const fixture = await setup(), { app, page } = fixture;
  try {
    await expect(page.getByRole('button', { name: '刷新来源', exact: true })).toBeEnabled();
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_DELAY = '800'; });
    const reads = await app.evaluate(() => Number(process.env.EASYSHOT_PICKER_READS));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => app.evaluate(() => Number(process.env.EASYSHOT_PICKER_READS))).toBeGreaterThan(reads);
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_DELAY = '0'; process.env.EASYSHOT_PICKER_BROWSER = '1'; });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true })).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true })).toBeVisible();
  } finally { await cleanup(fixture); }
});

test('refresh invalidates a closed selected browser instead of leaving capture enabled', async () => {
  const fixture = await setup(), { app, page } = fixture;
  try {
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_BROWSER = '1'; });
    await page.getByRole('button', { name: '刷新来源', exact: true }).click();
    await page.getByRole('button', { name: '选择 项目看板 · Chrome', exact: true }).click();
    await app.evaluate(() => { delete process.env.EASYSHOT_PICKER_BROWSER; });
    await page.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择截图区域', exact: true })).toBeDisabled();
    await expect(page.getByText(/来源已关闭|来源已不可用/)).toBeVisible();
  } finally { await cleanup(fixture); }
});

test('source refresh failures clear stale selection and report the real error', async () => {
  const fixture = await setup(), { app, page } = fixture;
  try {
    await page.getByRole('button', { name: '选择 编辑器', exact: true }).click();
    await app.evaluate(() => { process.env.EASYSHOT_PICKER_FAIL = '1'; });
    await page.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('桌面会话已断开');
    await expect(page.getByRole('button', { name: '选择截图区域', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toHaveCount(0);
    await app.evaluate(() => { delete process.env.EASYSHOT_PICKER_FAIL; });
    await page.getByRole('button', { name: '刷新来源', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择 编辑器', exact: true })).toBeVisible();
  } finally { await cleanup(fixture); }
});

test('scroll setup offers one primary action and hides alternate modes and numeric crop settings in advanced options', async ({}, info) => {
  const fixture = await setup(), { page } = fixture;
  try {
    await page.getByRole('button', { name: '选择 编辑器', exact: true }).click();
    await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
    await expect(page.getByRole('button', { name: '开始滚动截图', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '开始自动滚动', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('拼接区域width', { exact: true })).not.toBeVisible();
    await page.screenshot({ path: info.outputPath('simplified-scroll-region.png') });
    await page.getByText('高级选项', { exact: true }).click();
    await expect(page.getByLabel('拼接区域width', { exact: true })).toBeVisible();
    await page.getByLabel('采集方式', { exact: true }).selectOption('frames');
    await expect(page.getByRole('button', { name: '开始拼接', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '开始滚动截图', exact: true })).toHaveCount(0);
    await page.getByLabel('采集方式', { exact: true }).selectOption('automatic');
    await expect(page.getByRole('button', { name: '开始自动滚动', exact: true })).toBeVisible();
  } finally { await cleanup(fixture); }
});

test('source categories support arrow keys and keep tab focus aligned with the selected panel', async () => {
  const fixture = await setup(), { page } = fixture;
  try {
    await page.getByRole('tab', { name: '窗口', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: '屏幕', exact: true })).toBeFocused();
    await expect(page.getByRole('tab', { name: '屏幕', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'scroll-source-web');
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab', { name: '窗口', exact: true })).toBeFocused();
  } finally { await cleanup(fixture); }
});

test('long capture guides source and region steps and lets users reset a drawn region without reopening the picker', async ({}, info) => {
  const fixture = await setup(), { page } = fixture;
  try {
    const steps = page.getByRole('list', { name: '长截图步骤', exact: true }).getByRole('listitem');
    await expect(steps.nth(0)).toHaveAttribute('aria-current', 'step');
    await page.getByRole('button', { name: '选择 编辑器', exact: true }).click();
    await page.getByRole('button', { name: '选择截图区域', exact: true }).click();
    await expect(steps.nth(1)).toHaveAttribute('aria-current', 'step');
    await expect(page.getByText('当前窗口：编辑器', { exact: true })).toBeVisible();
    const image = page.getByRole('img', { name: '拖动选择滚动内容区域', exact: true });
    const bounds = (await image.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.7, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByText('已选区域：240 × 150 px', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '使用整个窗口', exact: true }).click();
    await expect(page.getByText('已选区域：400 × 300 px', { exact: true })).toBeVisible();
    await expect(page.getByLabel('拼接区域width', { exact: true })).not.toBeVisible();
    await page.screenshot({ path: info.outputPath('guided-scroll-region.png') });
    await page.getByRole('button', { name: '重选来源', exact: true }).click();
    await expect(steps.nth(0)).toHaveAttribute('aria-current', 'step');
    await page.getByRole('tab', { name: '网页地址', exact: true }).click();
    await expect(page.getByRole('list', { name: '长截图步骤', exact: true })).toHaveCount(0);
  } finally { await cleanup(fixture); }
});
