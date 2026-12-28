import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const shots = '/tmp/easyshot-history-shots';

function openHistoryPanel(app: Awaited<ReturnType<typeof electron.launch>>) {
  return app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()!, item = menu.getMenuItemById('history')!;
    item.click(item, menu, { triggeredByAccelerator: false });
  });
}
async function panelWindow(app: Awaited<ReturnType<typeof electron.launch>>, page: Page) {
  await expect.poll(() => app.windows().length).toBe(2);
  const panel = app.windows().find(window => window !== page);
  if (!panel) throw new Error('Missing history panel window');
  await expect(panel.locator('.history-panel')).toBeVisible();
  return panel;
}

test('the history menu row opens a floating panel that filters, expands, selects and deletes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-history-panel-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    const images = await page.evaluate(() => {
      const definitions = [
        { name: '登录页 深色模式', hue: 168, ageHours: 2 }, { name: '登录页 浅色模式', hue: 196, ageHours: 2 },
        { name: '登录页 验证码', hue: 214, ageHours: 2 }, { name: '登录页 错误提示', hue: 6, ageHours: 2 },
        { name: '仪表盘 概览', hue: 282, ageHours: 50 }, { name: '仪表盘 报表', hue: 312, ageHours: 50 },
        { name: '仪表盘 告警', hue: 28, ageHours: 50 }, { name: '仪表盘 趋势', hue: 148, ageHours: 50 },
        { name: '设置 外观', hue: 240, ageHours: 240 }, { name: '设置 快捷键', hue: 100, ageHours: 240 },
        { name: '设置 历史', hue: 330, ageHours: 240 }, { name: '设置 识别', hue: 60, ageHours: 240 },
      ];
      return definitions.map(({ name, hue, ageHours }) => {
        const canvas = document.createElement('canvas');
        canvas.width = 480; canvas.height = 300;
        const context = canvas.getContext('2d')!;
        const gradient = context.createLinearGradient(0, 0, 480, 300);
        gradient.addColorStop(0, `hsl(${hue} 55% 42%)`);
        gradient.addColorStop(1, `hsl(${(hue + 48) % 360} 62% 24%)`);
        context.fillStyle = gradient; context.fillRect(0, 0, 480, 300);
        context.fillStyle = 'rgba(255,255,255,.92)';
        context.font = '600 30px -apple-system, system-ui, sans-serif';
        context.fillText(name, 32, 264);
        context.fillStyle = 'rgba(255,255,255,.38)';
        context.fillRect(32, 44, 180, 10); context.fillRect(32, 64, 120, 10);
        return { name, ageHours, data: canvas.toDataURL('image/png').split(',')[1]! };
      });
    });
    // Seed the two stores the panel reads, exactly as a finished capture and recording would sit on disk.
    await app.evaluate(async ({ app }, images) => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const path = process.getBuiltinModule('node:path');
      const crypto = process.getBuiltinModule('node:crypto');
      const root = app.getPath('userData'), captures = path.join(root, 'captures'), recordings = path.join(root, 'recordings');
      await fs.mkdir(captures, { recursive: true, mode: 0o700 });
      await fs.mkdir(recordings, { recursive: true, mode: 0o700 });
      const now = Date.now(), entries = [];
      for (const image of images) {
        const id = crypto.randomUUID();
        await fs.writeFile(path.join(captures, `${id}.png`), Buffer.from(image.data, 'base64'), { mode: 0o600 });
        entries.push({ id, name: image.name, createdAt: new Date(now - image.ageHours * 3_600_000).toISOString(), width: 480, height: 300 });
      }
      await fs.writeFile(path.join(captures, 'index.json'), JSON.stringify({
        version: 2,
        preferences: { capture: { delaySeconds: 0, aspect: 'free', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 0 } },
        entries,
        pendingDeletion: [],
      }));
      const clip = { id: crypto.randomUUID(), bytes: 80, durationMs: 42_000, createdAt: new Date(now - 3_600_000).toISOString(), name: '产品演示 01' };
      await fs.writeFile(path.join(recordings, `${clip.id}.webm`), Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(clip.bytes - 4)]));
      await fs.writeFile(path.join(recordings, `${clip.id}.json`), JSON.stringify(clip));
    }, images);

    await openHistoryPanel(app);
    const panel = await panelWindow(app, page);
    await mkdir(shots, { recursive: true });

    // Compact: ten newest cards in one horizontal strip, with the type pills beside the title.
    await expect(panel.locator('.history-card')).toHaveCount(10);
    await expect(panel.locator('.history-panel-count')).toHaveText('13 项');
    await expect(panel.locator('.history-strip')).toBeVisible();
    await panel.screenshot({ path: join(shots, 'compact-light.png') });

    const kinds = panel.getByRole('group', { name: '历史类型' });
    await kinds.getByRole('button', { name: '录屏', exact: true }).click();
    await expect(panel.locator('.history-panel-count')).toHaveText('1 项');
    await expect(panel.locator('.history-card')).toHaveCount(1);
    await kinds.getByRole('button', { name: '图片', exact: true }).click();
    await expect(panel.locator('.history-panel-count')).toHaveText('12 项');
    await kinds.getByRole('button', { name: '全部', exact: true }).click();

    // Expanding resizes the window to the four-column sheet instead of scrolling the strip.
    await panel.getByRole('button', { name: '打开完整历史', exact: true }).click();
    await expect.poll(() => panel.evaluate(() => [innerWidth, innerHeight])).toEqual([960, 600]);
    await expect(panel.locator('.history-grid')).toBeVisible();
    await expect(panel.locator('.history-card')).toHaveCount(13);
    // An unpinned sheet dismisses itself on any OS blur, so pin it before the long interaction pass;
    // the dismiss-on-blur rule keeps its own deterministic check at the end.
    await panel.getByRole('button', { name: '固定', exact: true }).click();
    await expect(panel.getByRole('button', { name: '取消固定', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=history'))?.emit('blur');
    });
    await panel.waitForTimeout(150);
    expect(app.windows()).toHaveLength(2);

    const search = panel.getByRole('textbox', { name: '搜索截图与录屏名称' });
    await search.fill('登录');
    await expect(panel.locator('.history-panel-count')).toHaveText('4 项');
    await search.fill('');
    const spans = panel.getByRole('group', { name: '时间范围' });
    await spans.getByRole('button', { name: '24 小时内', exact: true }).click();
    await expect(panel.locator('.history-panel-count')).toHaveText('5 项');
    await spans.getByRole('button', { name: '7 天内', exact: true }).click();
    await expect(panel.locator('.history-panel-count')).toHaveText('9 项');
    await spans.getByRole('button', { name: '30 天内', exact: true }).click();
    await expect(panel.locator('.history-panel-count')).toHaveText('13 项');
    await spans.getByRole('button', { name: '全部', exact: true }).click();
    await panel.screenshot({ path: join(shots, 'expanded-light.png') });

    // Selection: click, shift-range, ⌘A, ⌘C — the bar reports what the keyboard and pointer chose.
    await panel.locator('.history-card').first().click();
    await expect(panel.locator('.history-selected')).toHaveText('已选 1 项');
    await panel.locator('.history-card').nth(3).click({ modifiers: ['Shift'] });
    await expect(panel.locator('.history-selected')).toHaveText('已选 4 项');
    await panel.keyboard.press('Meta+a');
    await expect(panel.locator('.history-selected')).toHaveText('已选 13 项');
    await panel.screenshot({ path: join(shots, 'expanded-selection.png') });
    await panel.keyboard.press('Meta+c');
    await expect(panel.locator('.history-toast')).toHaveText('已复制 12 项');

    await page.evaluate(() => window.easyshot.setAppearance('dark'));
    await expect(panel.locator('html')).toHaveAttribute('data-theme', 'dark');
    await panel.screenshot({ path: join(shots, 'expanded-dark.png') });
    await page.evaluate(() => window.easyshot.setAppearance('light'));
    await expect(panel.locator('html')).toHaveAttribute('data-theme', 'light');

    // ⌫ removes the whole selection; the sheet falls back to the first-run empty state.
    await panel.keyboard.press('Backspace');
    await expect(panel.locator('.history-toast')).toHaveText('已删除 13 项');
    await expect(panel.locator('.history-panel-empty')).toContainText('还没有捕捉内容');
    await expect(panel.locator('.history-card')).toHaveCount(0);
    expect(await page.evaluate(async () => { const result = await window.easyshot.history(); if (!result.ok) throw new Error(result.error); return result.value.length; })).toBe(0);

    // Escape collapses the sheet; Escape again dismisses the panel. The dismiss destroys the page
    // while the key is still being delivered, so that press cannot report back.
    await panel.keyboard.press('Escape');
    await expect(panel.locator('.history-panel')).toHaveClass(/compact/);
    await panel.keyboard.press('Escape').catch(() => undefined);
    await expect.poll(() => app.windows().length).toBe(1);

    // An unpinned panel closes when it loses focus; a pinned one stays until its close button.
    await openHistoryPanel(app);
    const reopened = await panelWindow(app, page);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=history'))?.emit('blur');
    });
    await expect.poll(() => app.windows().length).toBe(1);
    await openHistoryPanel(app);
    const pinned = await panelWindow(app, page);
    await pinned.getByRole('button', { name: '固定', exact: true }).click();
    await expect(pinned.getByRole('button', { name: '取消固定', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=history'))?.emit('blur');
    });
    await pinned.waitForTimeout(300);
    expect(app.windows()).toHaveLength(2);
    await pinned.getByRole('button', { name: '关闭历史浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test('a panel drag cancels Chromium\'s drag and keeps the window alive for the native session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-history-drag-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    await page.evaluate(async () => {
      const off = await window.easyshot.setQuickAccessEnabled(false);
      if (!off.ok) throw new Error(off.error);
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#3366aa'; context.fillRect(0, 0, 64, 48);
      const saved = await window.easyshot.retainImage(canvas.toDataURL(), '面板拖拽');
      if (!saved.ok) throw new Error(saved.error);
    });
    await openHistoryPanel(app);
    const panel = await panelWindow(app, page);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tool=history'))!.webContents;
      (globalThis as typeof globalThis & { panelDrags: number }).panelDrags = 0;
      contents.startDrag = () => { (globalThis as typeof globalThis & { panelDrags: number }).panelDrags += 1; };
    });
    const prevented = await panel.evaluate(() => {
      const card = document.querySelector<HTMLElement>('.history-card')!;
      const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      card.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { panelDrags: number }).panelDrags)).toBe(1);
    // macOS startDrag returns before the drop; restoring the panel during that call would destroy the
    // sender while the synchronous IPC reply is still outstanding. The window must still be here.
    expect(app.windows()).toHaveLength(2);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
