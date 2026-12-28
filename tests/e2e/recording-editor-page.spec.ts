import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('recording preview opens as a full editor page with a working playbar and reachable settings', async () => {
  const fixture = await setup();
  const { page } = fixture;
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: true, events: true });
    await openRecorder(page, clip.id);
    const video = page.getByLabel('录制预览', { exact: true });
    await expect(video).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveClass(/editor-page-dialog/);

    const frame = await page.evaluate(() => ({ viewport: { width: innerWidth, height: innerHeight }, dialog: document.querySelector('dialog[open]')!.getBoundingClientRect().toJSON() }));
    expect(frame.dialog.width).toBeGreaterThan(frame.viewport.width - 40);
    expect(frame.dialog.height).toBeGreaterThan(frame.viewport.height - 40);

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    const stage = await page.getByLabel('视频预览工作区', { exact: true }).boundingBox();
    const inspector = await page.getByLabel('编辑设置', { exact: true }).boundingBox();
    expect(stage!.x + stage!.width).toBeLessThanOrEqual(inspector!.x + 1);
    await expect(page.getByLabel('编辑工具', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '导出设置', exact: true })).toBeVisible();
    await expect(page.getByLabel('查看录屏素材', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '放大预览', exact: true }).click();
    await expect(page.locator('.studio-timeline')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.studio-timeline')).toBeVisible();
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.2);
    await page.getByRole('button', { name: '暂停录制预览', exact: true }).click();
    await page.getByLabel('录制预览进度', { exact: true }).fill('1.5');
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(1.4);
    await expect(video).toHaveJSProperty('paused', true);

    await page.getByRole('button', { name: '静音录制预览', exact: true }).click();
    await expect(video).toHaveJSProperty('muted', true);
    await expect(page.getByRole('button', { name: '取消静音录制预览', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '取消静音录制预览', exact: true }).click();
    await expect(video).toHaveJSProperty('muted', false);

    await expect(page.getByRole('button', { name: '撤销编辑', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '重做编辑', exact: true })).toBeVisible();
    await page.locator('[data-studio-tab=audio]').click();
    await expect(page.getByLabel('快捷原声音量', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存 WebM', exact: true })).toBeVisible();
  } finally { await finish(fixture.app, fixture.root); }
});
