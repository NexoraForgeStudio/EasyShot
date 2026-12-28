import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, backToLibrary, openAppendMenu, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

async function retain(page: Page, name: string, size: { width: number; height: number; color?: string } = { width: 100, height: 80 }) {
  return page.evaluate(async ({ name, size }) => {
    const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = size.color ?? '#000000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const result = await window.easyshot.retainImage(canvas.toDataURL(), name);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }, { name, size });
}

async function flatRecording(page: Page, bytes: Buffer) {
  return page.evaluate(async bytes => {
    const begin = await window.easyshot.beginRecording();
    if (!begin.ok) throw new Error(begin.error);
    const append = await window.easyshot.appendRecording(begin.value, Uint8Array.from(bytes));
    if (!append.ok) throw new Error(append.error);
    const finish = await window.easyshot.finishRecording(begin.value, 2600);
    if (!finish.ok) throw new Error(finish.error);
    return finish.value;
  }, [...bytes]);
}

const feed = (page: Page) => page.getByLabel('本地历史列表', { exact: true });
const filter = (page: Page, name: string) => page.getByRole('group', { name: '历史类型', exact: true }).getByRole('button', { name: `筛选${name}历史`, exact: true });

test('Finder-style home preserves thumbnail silhouettes and offers views, grouping, sorting and search', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    const samples = [
      { name: 'Z 横向图片', width: 600, height: 120, color: '#476e9f' },
      { name: 'A 竖向图片', width: 120, height: 600, color: '#ba5965' },
      { name: 'M 普通图片', width: 480, height: 320, color: '#9e9254' },
    ];
    for (const sample of samples) await retain(page, sample.name, sample);
    await expect(feed(page).locator('.history-item')).toHaveCount(3);
    for (const sample of samples) {
      const thumbnail = feed(page).getByRole('button', { name: `打开 ${sample.name}`, exact: true }).locator('img');
      const bounds = (await thumbnail.boundingBox())!;
      expect(bounds.width / bounds.height).toBeCloseTo(sample.width / sample.height, 1);
      await expect(thumbnail).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    }
    const views = page.getByRole('group', { name: '图库视图', exact: true });
    await expect(views.getByRole('button', { name: '图标视图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath('finder-icons.png'), animations: 'disabled' });
    await page.getByLabel('排列选项', { exact: true }).click();
    await page.getByLabel('历史排序', { exact: true }).selectOption('name');
    await expect(feed(page).locator('.history-open').first()).toHaveAttribute('aria-label', '打开 A 竖向图片');
    await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await page.getByLabel('历史分组', { exact: true }).selectOption('kind');
    await expect(feed(page).getByRole('heading', { name: '图片', exact: true })).toBeVisible();
    await expect(feed(page).getByRole('heading', { name: '录屏', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('finder-grouped.png'), animations: 'disabled' });
    await page.getByLabel('历史分组', { exact: true }).selectOption('date');
    await expect(feed(page).locator('.library-group-title')).toHaveCount(1);
    await page.getByLabel('历史时间范围', { exact: true }).selectOption('7d');
    await page.getByLabel('历史分组', { exact: true }).selectOption('none');
    await page.keyboard.press('Escape');
    await views.getByRole('button', { name: '列表视图', exact: true }).click();
    await expect(feed(page).locator('.library-list')).toBeVisible();
    await page.screenshot({ path: info.outputPath('finder-list.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '搜索历史', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索历史', exact: true }).fill('竖向');
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await page.getByRole('searchbox', { name: '搜索历史', exact: true }).fill('不存在');
    await expect(feed(page)).toContainText('没有匹配项');
    await page.getByRole('button', { name: '清除历史搜索', exact: true }).click();
    await expect(feed(page).locator('.history-item')).toHaveCount(4);
    await views.getByRole('button', { name: '图标视图', exact: true }).click();
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.style.colorScheme = 'dark'; });
    await page.screenshot({ path: info.outputPath('finder-dark.png'), animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.style.colorScheme = 'light'; });
    const window = await app.browserWindow(page);
    await window.evaluate(value => value.setContentSize(1000, 700));
    await window.dispose();
    await expect(page.getByLabel('排列选项', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByLabel('排列选项', { exact: true }).click();
    await expect(page.getByLabel('历史排序', { exact: true })).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.library-arrange-menu').evaluate(menu => {
      const bounds = menu.getBoundingClientRect();
      return [...document.querySelectorAll('.library-thumb')].every(thumbnail => {
        const image = thumbnail.getBoundingClientRect();
        const left = Math.max(bounds.left, image.left), right = Math.min(bounds.right, image.right);
        const top = Math.max(bounds.top, image.top), bottom = Math.min(bounds.bottom, image.bottom);
        return left >= right || top >= bottom || !!document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest('.library-arrange-menu');
      });
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('finder-arrange.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await page.screenshot({ path: info.outputPath('finder-minimum.png'), animations: 'disabled' });
    await feed(page).getByRole('button', { name: '打开 A 竖向图片', exact: true }).click();
    await expect(page.getByLabel('图片编辑器', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('active time filters stay visible and no matches can reset filters without changing the view', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await retain(page, '可找回的截图');
    await page.getByRole('button', { name: '列表视图', exact: true }).click();
    await page.getByLabel('排列选项', { exact: true }).click();
    await page.getByLabel('历史排序', { exact: true }).selectOption('name');
    await page.getByLabel('历史时间范围', { exact: true }).selectOption('7d');
    await page.keyboard.press('Escape');
    const active = page.getByRole('button', { name: '清除时间筛选：最近 7 天', exact: true });
    await expect(active).toBeVisible();
    await filter(page, '录屏').click();
    await expect(feed(page)).toContainText('没有匹配项');
    await page.getByRole('button', { name: '清除所有历史筛选', exact: true }).click();
    await expect(feed(page).getByRole('button', { name: '打开 可找回的截图', exact: true })).toBeVisible();
    await expect(feed(page).getByRole('button', { name: '打开 可找回的截图', exact: true })).toBeFocused();
    await expect(filter(page, '全部')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '列表视图', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(active).toHaveCount(0);
    await page.getByLabel('排列选项', { exact: true }).click();
    await expect(page.getByLabel('历史排序', { exact: true })).toHaveValue('name');
    await expect(page.getByLabel('历史时间范围', { exact: true })).toHaveValue('all');
  } finally { await finish(app, root); }
});

test('library keyboard navigation searches, restores focus and opens the focused item', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    for (let index = 0; index < 8; index++) await retain(page, `键盘图片 ${index}`);
    const searchButton = page.getByRole('button', { name: '搜索历史', exact: true });
    await page.keyboard.press('ControlOrMeta+f');
    const search = page.getByRole('searchbox', { name: '搜索历史', exact: true });
    await expect(search).toBeFocused();
    await search.fill('键盘');
    await page.keyboard.press('ArrowLeft');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(searchButton).toBeFocused();
    const items = feed(page).locator('.library-open');
    await items.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(items.nth(1)).toBeFocused();
    await expect(items.nth(1).locator('..')).toHaveAttribute('data-selected', 'true');
    await items.first().focus();
    await page.keyboard.press('ArrowDown');
    const gridIndex = await items.evaluateAll(buttons => buttons.indexOf(document.activeElement as HTMLButtonElement));
    expect(gridIndex).toBeGreaterThan(1);
    await page.keyboard.press('ArrowUp');
    await expect(items.first()).toBeFocused();
    await page.getByRole('button', { name: '列表视图', exact: true }).click();
    await items.first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('图片编辑器', { exact: true })).toBeVisible();
  } finally { await finish(app, root); }
});

test('recording posters show real frames for projects and legacy clips with a safe fallback', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    const project = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const flat = await flatRecording(page, await readFile(join(root, 'recordings/projects', project.id, 'master.webm')));
    const posters = feed(page).locator('.library-record-poster');
    await expect(posters).toHaveCount(2);
    for (const poster of await posters.all()) {
      await expect.poll(() => poster.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const size = await poster.boundingBox();
      expect(size!.width / size!.height).toBeCloseTo(320 / 180, 1);
      const pixel = await poster.evaluate(image => {
        const canvas = document.createElement('canvas');canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;context.drawImage(image as HTMLImageElement, 0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      });
      expect(Math.max(...pixel.slice(0, 3))).toBeGreaterThan(100);
    }
    const projectButton = feed(page).locator(`[data-recording-id="${project.id}"] .library-open`);
    await expect(projectButton).not.toHaveAttribute('aria-label', new RegExp(project.id));
    await page.screenshot({ path: info.outputPath('home-recording-posters.png'), animations: 'disabled' });
    await page.reload();
    await expect(posters).toHaveCount(2);
    await page.route(`easyshot-media://recording/${flat.id}`, route => route.abort());
    await filter(page, '图片').click();
    await filter(page, '全部').click();
    await expect(posters).toHaveCount(2);
    await page.reload();
    await expect(feed(page).locator(`[data-recording-id="${flat.id}"] .library-record-thumb`)).toBeVisible();
    await expect(posters).toHaveCount(1);
    await expect(feed(page).locator('.history-item')).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('home-recording-fallback.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('portrait recording posters keep their native silhouette', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');canvas.width = 90;canvas.height = 160;
      const context = canvas.getContext('2d')!;context.fillStyle = '#d84065';context.fillRect(0, 0, 90, 160);
      const stream = canvas.captureStream(10), chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 500_000 });
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.ondataavailable = event => chunks.push(event.data);
      // On Windows a canvas stream only feeds frames while the page keeps painting, so a short take of a
      // static canvas lands as a 110-byte header with no picture at all — the poster would then correctly
      // fall back. The seed therefore paints on a timer for long enough to encode real frames.
      const repaint = setInterval(() => { context.fillStyle = `rgb(${Math.floor(Date.now() / 40) % 255},40,100)`; context.fillRect(0, 0, 90, 160); }, 33);
      try {
        recorder.start(200);
        await new Promise(resolve => setTimeout(resolve, 1200));
        recorder.stop();await stopped;
        const begin = await window.easyshot.beginRecording();
        if (!begin.ok) throw new Error(begin.error);
        const append = await window.easyshot.appendRecording(begin.value, new Uint8Array(await new Blob(chunks).arrayBuffer()));
        if (!append.ok) throw new Error(append.error);
        const finish = await window.easyshot.finishRecording(begin.value, 1200);
        if (!finish.ok) throw new Error(finish.error);
        return finish.value;
      } finally { clearInterval(repaint); stream.getTracks().forEach(track => track.stop()); }
    });
    const poster = feed(page).locator('.library-record-poster');
    await expect(poster).toBeVisible();
    const size = (await poster.boundingBox())!;
    expect(size.width / size.height).toBeCloseTo(90 / 160, 1);
  } finally { await finish(app, root); }
});

test('home deletion uses system trash and preserves the record when trash fails', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    const image = await retain(page, '可恢复截图');
    const index = await readFile(join(root, 'captures/index.json'));
    const original = await readFile(join(root, 'captures', `${image.id}.png`));
    await app.evaluate(({ shell }) => { shell.trashItem = async () => { throw new Error('Trash unavailable'); }; });
    await feed(page).getByRole('button', { name: '删除 可恢复截图', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Trash unavailable');
    await expect(feed(page).getByRole('button', { name: '打开 可恢复截图', exact: true })).toBeVisible();
    expect(await readFile(join(root, 'captures/index.json'))).toEqual(index);
    const trash = join(root, 'recoverable-trash.png');
    await app.evaluate(({ shell }, destination) => {
      shell.trashItem = source => process.getBuiltinModule('fs').promises.rename(source, destination);
    }, trash);
    await feed(page).getByRole('button', { name: '删除 可恢复截图', exact: true }).click();
    await expect(feed(page)).toContainText('还没有本地记录');
    await expect(page.getByRole('status')).toContainText('原始截图已移入系统废纸篓');
    await expect(page.getByRole('button', { name: '搜索历史', exact: true })).toBeFocused();
    expect(await readFile(trash)).toEqual(original);
  } finally { await finish(app, root); }
});

test('home stays within the minimum viewport with long filenames, many records and active filters', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    for (let index = 0; index < 24; index++) await retain(page, `${'LongScreenshotName_'.repeat(5)}${index}`);
    const window = await app.browserWindow(page);
    await window.evaluate(value => value.setContentSize(1000, 700));
    await window.dispose();
    await page.getByLabel('排列选项', { exact: true }).click();
    await page.getByLabel('历史时间范围', { exact: true }).selectOption('7d');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '搜索历史', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索历史', exact: true }).fill('LongScreenshotName');
    await expect(feed(page).locator('.library-card')).toHaveCount(24);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme;document.documentElement.style.colorScheme = theme; }, theme);
      await expect(page.getByRole('button', { name: '设置', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('searchbox', { name: '搜索历史', exact: true })).toBeInViewport({ ratio: 1 });
      expect(await page.locator('.home').evaluate(home => home.scrollWidth <= home.clientWidth)).toBe(true);
      for (const view of ['图标视图', '列表视图']) {
        await page.getByRole('button', { name: view, exact: true }).click();
        expect(await page.locator('.home').evaluate(home => home.scrollWidth <= home.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`home-long-${theme}-${view === '图标视图' ? 'icons' : 'list'}.png`), animations: 'disabled' });
      }
    }
  } finally { await finish(app, root); }
});

test('home uses an icon toolbar without a sidebar and retains settings and the full library', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await expect(page.locator('.sidebar')).toHaveCount(0);
    for (const name of ['新建截图', '框选截图', '录屏', '导入图片', '设置']) {
      const button = page.locator('.home').getByRole('button', { name, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toHaveText('');
      await expect(button).toHaveAttribute('title', /.+/);
    }
    await expect(page.getByRole('button', { name: '新建截图', exact: true })).toHaveAttribute('title', '选择截图方式 (⌘/Ctrl N)');
    await expect(page.getByRole('button', { name: '框选截图', exact: true })).toHaveAttribute('title', '直接框选截图');
    for (let index = 0; index < 13; index++) await retain(page, `作品 ${index + 1}`);
    await expect(page.locator('.library-card')).toHaveCount(13);
    await filter(page, '录屏').click();
    await expect(page.locator('.library-card')).toHaveCount(0);
    await filter(page, '图片').click();
    await expect(page.locator('.library-card')).toHaveCount(13);
    await page.mouse.move(1, 1);
    await expect(filter(page, '图片')).toHaveCSS('color', 'rgb(29, 29, 31)');
    const palette = await page.evaluate(() => {
      const home = document.querySelector('.home')!;
      return {
        brand: getComputedStyle(home.querySelector('.brand-mark')!).color,
        selected: getComputedStyle(home.querySelector('[aria-pressed="true"]')!).color,
      };
    });
    expect(palette.brand).toBe('rgb(29, 29, 31)');
    expect(palette.selected).toBe('rgb(29, 29, 31)');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.screenshot({ path: info.outputPath('home-desktop.png'), animations: 'disabled' });
    const window = await app.browserWindow(page);
    await window.evaluate(value => value.setContentSize(1000, 700));
    await window.dispose();
    await expect(page.locator('.home')).toHaveCSS('padding', '0px');
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('home-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});

test('mixed history sorts real image/project/flat recordings, filters without persistence changes and reloads from disk', async () => {
  const initial = await setup(); let { app, page } = initial;
  const { root } = initial;
  await backToLibrary(page);
  try {
    const first = await retain(page, '录屏.mp4');
    const project = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const second = await retain(page, '第二张图片');
    const flat = await flatRecording(page, await readFile(join(root, 'recordings/projects', project.id, 'master.webm')));
    await expect(feed(page).locator('.history-item')).toHaveCount(4);
    await expect(filter(page, '全部')).toHaveAttribute('aria-pressed', 'true');
    const labels = await feed(page).locator('.history-open').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
    expect(labels[0]).toMatch(/^打开录屏 /);
    expect(labels[0]).not.toContain(flat.id);
    expect(labels[1]).toBe(`打开 ${second.name}`);
    expect(labels[2]).toMatch(/^打开录屏 /);
    expect(labels[2]).not.toContain(project.id);
    expect(labels[3]).toBe(`打开 ${first.name}`);
    const index = await readFile(join(root, 'captures/index.json'));
    await filter(page, '图片').click();
    await expect(feed(page).locator('.history-item')).toHaveCount(2);
    await expect(feed(page).getByRole('button', { name: '打开 录屏.mp4', exact: true })).toBeVisible();
    await filter(page, '录屏').focus(); await page.keyboard.press('Space');
    await expect(filter(page, '录屏')).toHaveAttribute('aria-pressed', 'true');
    await expect(feed(page).locator('.history-item')).toHaveCount(2);
    await expect(feed(page).locator('[draggable="true"]')).toHaveCount(0);
    // A recording row does carry its own Delete recording action; what must stay absent here are the image-only
    // affordances — the named Delete {file} button and Add to canvas — that would make a clip look editable.
    await expect(feed(page).getByRole('button', { name: /^(删除 \S|添加 \S)/ })).toHaveCount(0);
    await feed(page).locator(`[data-recording-id="${flat.id}"] .library-open`).click();
    const recorder = page.getByRole('dialog', { name: '录屏', exact: true });
    await expect(recorder.getByLabel('录制预览', { exact: true })).toHaveAttribute('src', `easyshot-media://recording/${flat.id}`);
    await expect.poll(() => recorder.locator('video').last().evaluate(v => v.videoWidth)).toBe(320);
    await recorder.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    expect(await readFile(join(root, 'captures/index.json'))).toEqual(index);
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }); await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await expect(filter(page, '全部')).toHaveAttribute('aria-pressed', 'true');
    await expect(feed(page).locator('.history-item')).toHaveCount(4);
    await expect(page.getByLabel('历史结果数量', { exact: true })).toHaveText('4 / 4');
  } finally { await finish(app, root); }
});

test('the append popover adds and drags mid-edit without prompts, and leaving a dirty document still confirms', async () => {
  const { app, page, root } = await setup();
  try {
    await retain(page, '可添加图片');
    await page.getByRole('button', { name: '选择标注 1', exact: true }).click();
    await page.getByRole('button', { name: '右移标注', exact: true }).click();
    const bitmap = await page.getByLabel('截图编辑画布').evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 400, 300).data]);
    let prompts = 0;
    page.on('dialog', async dialog => { prompts++; await dialog.dismiss(); });
    // The library list is behind the hidden sidebar mid-edit, so only the popover reaches history.
    await expect(feed(page)).toBeHidden();
    await openAppendMenu(page);
    await page.getByRole('button', { name: '添加 可添加图片 到画布', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect(prompts).toBe(0);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
    // Undo commits through React's timeline state and the canvas repaints in the following effect, so poll for
    // the exact restored pixels instead of sampling while the append is still painted.
    await expect.poll(() => page.getByLabel('截图编辑画布').evaluate(c => [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 400, 300).data])).toEqual(bitmap);
    await openAppendMenu(page);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await page.getByRole('button', { name: '添加 可添加图片 到画布', exact: true }).dispatchEvent('dragstart', { dataTransfer: transfer });
    expect(await transfer.evaluate(value => value.getData('application/x-easyshot-history-id'))).not.toBe('');
    const canvas = await page.getByLabel('截图编辑画布').boundingBox();
    if (!canvas) throw new Error('Missing canvas');
    await page.getByLabel('截图编辑画布').dispatchEvent('drop', { dataTransfer: transfer, clientX: canvas.x + canvas.width / 2, clientY: canvas.y + canvas.height / 2 });
    await transfer.dispose();
    await expect(page.getByRole('button', { name: '选择图片 2', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '返回图库', exact: true }).click();
    expect(prompts).toBe(1);
    await expect(page.getByText('未保存', { exact: true })).toBeVisible();
  } finally { page.removeAllListeners('dialog'); await finish(app, root); }
});

test('recording publication/deletion update every filter and recording edits retain their existing discard guard', async () => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    const image = await retain(page, '保留图片');
    await filter(page, '录屏').click();
    await expect(feed(page)).toContainText('还没有录屏记录');
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await feed(page).locator(`[data-recording-id="${clip.id}"] .library-open`).click();
    const recorder = page.getByRole('dialog', { name: '录屏', exact: true });
    await recorder.getByRole('button', { name: '导出设置', exact: true }).click();
    await recorder.locator('details.export-original summary').click();
    await recorder.getByRole('checkbox', { name: '剪辑 MP4', exact: true }).check();
    await recorder.getByLabel('剪辑终点（秒）', { exact: true }).fill('1.5');
    await expect(recorder.getByText('剪辑信息尚未保存', { exact: true })).toBeVisible();
    page.once('dialog', dialog => dialog.dismiss());
    await recorder.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(recorder).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await recorder.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await backToLibrary(page);
    await expect(recorder).toBeHidden();
    page.once('dialog', dialog => dialog.accept());
    // The card carries the delete action the removed Assets panel used to own, and the same confirm text.
    await feed(page).locator(`[data-recording-id="${clip.id}"] .library-card-delete`).click();
    await expect(feed(page).locator(`[data-recording-id="${clip.id}"]`)).toHaveCount(0);
    await expect(feed(page)).toContainText('还没有录屏记录');
    await filter(page, '全部').click();
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await feed(page).getByRole('button', { name: '删除 保留图片', exact: true }).click();
    await expect(feed(page)).toContainText('还没有本地记录');
    expect(await page.evaluate(id => window.easyshot.openCapture(id), image.id)).toMatchObject({ ok: false });
  } finally { await finish(app, root); }
});

test('a corrupt recording index is an explicit partial-load error, not an empty history, and retry recovers', async () => {
  const { app, page, root } = await setup();
  try {
    await retain(page, '健康图片');
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const indexPath = join(root, 'recordings/projects', clip.id, 'project.json');
    const before = await readFile(indexPath);
    await writeFile(indexPath, 'broken');
    await page.reload();
    await expect(feed(page).getByRole('button', { name: '打开 健康图片', exact: true })).toBeVisible();
    await expect(page.getByLabel('录屏历史读取错误', { exact: true })).toContainText('录屏历史读取失败');
    await filter(page, '录屏').click();
    await expect(feed(page)).not.toContainText('还没有录屏记录');
    await expect(page.getByLabel('历史结果数量', { exact: true })).toHaveText('0 / …');
    await writeFile(indexPath, before);
    await page.getByRole('button', { name: '重试读取录屏历史', exact: true }).click();
    await expect(page.getByLabel('录屏历史读取错误', { exact: true })).toHaveCount(0);
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await expect(page.getByLabel('历史结果数量', { exact: true })).toHaveText('1 / 2');
  } finally { await finish(app, root); }
});

test('a corrupt image index leaves recordings accessible and image retry restores the current filter', async () => {
  const { app, page, root } = await setup();
  try {
    await retain(page, '恢复图片');
    await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const indexPath = join(root, 'captures/index.json'), before = await readFile(indexPath);
    await writeFile(indexPath, 'broken');
    await page.reload();
    await expect(page.getByLabel('图片历史读取错误', { exact: true })).toContainText('图片历史读取失败');
    await filter(page, '录屏').click();
    await expect(feed(page).locator('.history-item')).toHaveCount(1);
    await filter(page, '图片').click();
    await expect(feed(page)).not.toContainText('还没有截图记录');
    await writeFile(indexPath, before);
    await page.getByRole('button', { name: '重试读取图片历史', exact: true }).click();
    await expect(feed(page).getByRole('button', { name: '打开 恢复图片', exact: true })).toBeVisible();
    await expect(filter(page, '图片')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('alert').filter({ hasText: '损坏' })).toHaveCount(0);
  } finally { await finish(app, root); }
});

test('all filter controls are fully visible at the minimum main-window size', async ({}, info) => {
  const { app, page, root } = await setup();
  await backToLibrary(page);
  try {
    await retain(page, '最小窗口图片');
    await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const window = await app.browserWindow(page); await window.evaluate(w => w.setContentSize(1000, 700)); await window.dispose();
    for (const name of ['全部', '图片', '录屏']) await expect(filter(page, name)).toBeInViewport({ ratio: 1 });
    await filter(page, '录屏').click();
    await expect(feed(page).locator('.history-open')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('media-history-minimum.png'), animations: 'disabled' });
  } finally { await finish(app, root); }
});
