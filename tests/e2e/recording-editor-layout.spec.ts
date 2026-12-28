import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('the editor shell keeps every tool reachable and gives the video a real aspect box', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
    await page.waitForTimeout(250);
    // The inspector opens to the canvas and remains open when reselected.
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.waitForTimeout(200);
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, top: box.top, bottom: box.bottom, left: box.left, right: box.right };
      };
      const rail = rect('.studio-rail');
      const tabs = [...document.querySelectorAll<HTMLElement>('.studio-rail-item')].map(element => {
        const box = element.getBoundingClientRect();
        return { label: element.textContent?.trim() ?? '', top: box.top, bottom: box.bottom, hidden: box.top < rail.top || box.bottom > rail.bottom };
      });
      return { rail, panel: rect('.studio-panel'), video: rect('.studio-canvas video'), tabs, header: rect('.studio-header'), actions: rect('.studio-header-actions') };
    });
    expect(layout.tabs).toHaveLength(6);
    expect(layout.tabs.map(tab => tab.label)).toEqual(['画布', '缩放', '速度', '工具', '音频', '配音']);
    expect(layout.tabs.filter(tab => tab.hidden)).toEqual([]);
    expect(layout.panel.width).toBeGreaterThanOrEqual(320);
    expect(layout.video.width / layout.video.height).toBeCloseTo(16 / 9, 1);
    expect(layout.header.right).toBeGreaterThanOrEqual(layout.actions.right);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.EASYSHOT_CAPTURE_DIR}/editor-layout-v14a.png`, fullPage: true });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800));
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.querySelectorAll('.studio-rail-item').length)).toBe(6);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1000, 700));
    await page.waitForTimeout(150);
    const active = page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true });
    await active.click();
    await expect(active).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => {
      const rail = document.querySelector('.studio-rail')!.getBoundingClientRect();
      const item = document.querySelector('.studio-rail-item[aria-pressed="true"]')!.getBoundingClientRect();
      return item.top >= rail.top - 0.5 && item.bottom <= rail.bottom + 0.5;
    })).toBe(true);
    const header = await page.evaluate(() => {
      const h = document.querySelector('.studio-header')!.getBoundingClientRect(), a = document.querySelector('.studio-header-actions')!.getBoundingClientRect();
      return { headerRight: h.right, actionsRight: a.right, actionsLeft: a.left };
    });
    expect(header.actionsRight).toBeLessThanOrEqual(header.headerRight);
    expect(header.actionsLeft).toBeGreaterThan(0);
    const lanes = await page.evaluate(() => {
      const timeline = document.querySelector('.studio-timeline')!.getBoundingClientRect();
      const lane = document.querySelector('[aria-label="片段轨道"]')!.getBoundingClientRect();
      return {
        text: document.querySelectorAll('[aria-label="文字字幕轨道"]').length,
        element: document.querySelectorAll('[aria-label="元素轨道"]').length,
        source: { visible: lane.height > 0, inside: lane.top >= timeline.top && lane.bottom <= timeline.bottom },
      };
    });
    expect(lanes).toEqual({ text: 0, element: 0, source: { visible: true, inside: true } });

    const toolbar = page.locator('.studio-timeline-toolbar');
    const zoom = toolbar.getByRole('slider', { name: '时间线缩放比例' });
    await expect(page.locator('.studio-header .studio-timeline-output')).toBeVisible();
    await expect(toolbar.locator('.studio-timeline-output')).toHaveCount(0);
    const tickCount = await page.locator('.timeline-ticks span').count();
    await zoom.fill('4');
    await expect.poll(() => page.locator('.timeline-ticks span').count()).toBeGreaterThan(tickCount);
    await toolbar.getByRole('button', { name: '适合时间线' }).click();
    await expect(zoom).toHaveValue('1');

    const exportButton = page.locator('.studio-export-button');
    await exportButton.click();
    await exportButton.click();
    const panel = page.getByRole('complementary', { name: '编辑设置' });
    await expect(panel.getByRole('region', { name: '时间线导出', exact: true })).toBeVisible();
    await panel.getByRole('button', { name: '关闭属性面板' }).click();
    await expect(panel.locator('.studio-rail')).toBeVisible();
    await expect(page.locator('.studio-rail-label')).toHaveText(['画布', '缩放', '速度', '工具', '音频', '配音']);
  } finally { await finish(app, root); }
});

test('cover contrast, hover hints and independent text and audio lanes', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: true });
    await openRecorder(page, clip.id);
    const cover = page.getByRole('button', {name:'设置当前帧为封面'});
    const idleColor = await cover.evaluate(button => getComputedStyle(button).backgroundColor);
    await cover.click();
    await expect(cover).toHaveAttribute('aria-pressed','true');
    await expect(cover).not.toHaveCSS('background-color', idleColor);
    await expect(cover).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.getByRole('button',{name:'添加文字',exact:true}).click();
    await page.locator('.studio-text-form textarea').fill('标题示例');
    await page.locator('[data-studio-tab=tools]').click();
    await expect(page.locator('.studio-overlay-track.text')).toContainText('标题示例');
    await page.getByRole('button',{name:'播放头截图'}).hover();
    await expect(page.getByRole('tooltip')).toHaveText('复制当前画面并保存到截图库');
    await page.mouse.move(20,20);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.locator('.studio-shell').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/new-tracks.png'});
    await expect(page.getByRole('button',{name:'添加配乐'})).toBeVisible();
    await page.locator('.studio-overlay-clip-name').filter({hasText:'标题示例'}).click();
    await page.getByRole('button',{name:'删除文字'}).click();
    await expect(page.locator('.studio-overlay-track.text')).toHaveCount(0);
    const undo=page.getByRole('button',{name:'撤销编辑'});
    const redo=page.getByRole('button',{name:'重做编辑'});
    await expect(undo).toHaveText('撤销');
    await expect(redo).toHaveText('重做');
    await undo.click();
    await expect(page.locator('.studio-overlay-track.text')).toContainText('标题示例');
    await page.keyboard.press('Control+y');
    await expect(page.locator('.studio-overlay-track.text')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.studio-overlay-track.text')).toContainText('标题示例');
  } finally { await finish(app, root); }
});
