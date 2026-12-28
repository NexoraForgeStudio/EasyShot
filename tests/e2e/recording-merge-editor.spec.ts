import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室合并编辑器已移除（2026-11-01 决策：整 spec 先跳过）');

test('the full-page editor authors, reorders and removes merge members, then previews every member of the compound', async () => {
  const fixture = await setup();
  const { page } = fixture;
  try {
    await openRecorder(page);
    const first = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const second = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await page.getByRole('button', { name: `预览录制 ${first.id}`, exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveClass(/editor-page-dialog/);
    await page.locator('details.media-secondary summary').click();
    const add = async (id: string) => page.getByRole('button', { name: `加入合并草稿 ${id}`, exact: true }).first().click();
    await expect(page.getByRole('button', { name: `加入合并草稿 ${second.id}`, exact: true }).first()).toBeVisible();

    await add(first.id);
    await add(second.id);
    const draft = page.getByLabel('合并草稿成员', { exact: true });
    await expect(draft.locator('li')).toHaveCount(2);
    await expect(draft.locator('li').nth(0)).toHaveAttribute('data-clip-id', first.id);
    await expect(draft.locator('li').nth(1)).toHaveAttribute('data-clip-id', second.id);
    await expect(page.getByText('草稿 2 条 · 合计', { exact: false })).toBeVisible();

    await page.getByRole('button', { name: '前移合并成员 2', exact: true }).click();
    await expect(draft.locator('li').nth(0)).toHaveAttribute('data-clip-id', second.id);
    await expect(draft.locator('li').nth(1)).toHaveAttribute('data-clip-id', first.id);
    await page.getByRole('button', { name: '后移合并成员 1', exact: true }).click();
    await expect(draft.locator('li').nth(0)).toHaveAttribute('data-clip-id', first.id);
    await page.getByRole('button', { name: '移除合并成员 2', exact: true }).click();
    await expect(draft.locator('li')).toHaveCount(1);
    await add(second.id);
    await expect(draft.locator('li')).toHaveCount(2);
    await expect(draft.locator('li').nth(1)).toHaveAttribute('data-clip-id', second.id);
    await expect(page.getByRole('button', { name: `移出合并草稿 ${second.id}`, exact: true }).first()).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('button', { name: '创建合并项目', exact: true }).click();
    const member = page.locator('.editor-member');
    await expect(member).toContainText('第 1 / 2 条');
    const pinned = page.getByLabel('合并成员顺序', { exact: true });
    await expect(pinned.locator('li')).toHaveCount(2);
    await expect(pinned.locator('li').nth(0)).toHaveAttribute('data-clip-id', first.id);
    await expect(pinned.locator('li').nth(1)).toHaveAttribute('data-clip-id', second.id);
    await expect(page.getByLabel('当前录制素材', { exact: true })).toContainText('合并成片');
    await expect(page.getByLabel('当前录制素材', { exact: true })).toContainText('成员 2 条');
    await expect(page.getByRole('button', { name: '保存 WebM', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '发送原片到快捷浮窗', exact: true })).toHaveCount(0);
    await expect(page.locator('.editor-footer-note')).toContainText('无自己的原片文件');

    const compound = await page.evaluate(async () => {
      const result = await window.easyshot.recordings();
      if (!result.ok) throw new Error(result.error);
      const clip = result.value.find(value => value.compound);
      if (!clip) throw new Error('compound clip is missing from history');
      return clip;
    });
    expect(compound.members).toBe(2);
    const sources = await page.evaluate(async id => {
      const result = await window.easyshot.recordingProject(id);
      if (!result.ok || !result.value) throw new Error(result.ok ? 'compound project is missing' : result.error);
      return result.value.sources;
    }, compound.id);
    expect(sources?.map(source => source.id)).toEqual([first.id, second.id]);
    await expect(page.getByRole('button', { name: `预览录制 ${compound.id}`, exact: true })).toContainText('合并 2 条');

    const video = page.getByLabel('录制预览', { exact: true });
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(1);
    await page.getByLabel('录制预览进度', { exact: true }).fill(String(Math.round((sources![0].durationMs + 300) / 100) / 10));
    await expect(member).toContainText('第 2 / 2 条');
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('时间线画面来源', { exact: true })).toBeDisabled();
    await expect(page.getByText('合并项目固定使用合成成片轨道', { exact: false })).toHaveCount(0);
    await expect(page.getByLabel('合并成员时间边界', { exact: true }).locator('li')).toHaveCount(2);
    await expect(page.getByRole('button', { name: '添加或替换本地配乐', exact: true })).toHaveCount(0);
    await expect(page.getByText('合并项目暂不支持本地配乐', { exact: false })).toBeVisible();
    await expect(page.locator('.timeline-thumbnails button').first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByText('合并 2 条 · 保留 1 段', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    await expect(page.getByLabel('时间线渲染预览', { exact: true })).toBeVisible({ timeout: 30000 });
    await expect(page.getByText('时间线预览已生成', { exact: false })).toBeVisible();

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '素材', exact: true }).click();
    await page.getByRole('button', { name: '新建录制', exact: true }).click();
    await expect(page.getByRole('button', { name: '从列表选择', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `预览录制 ${first.id}`, exact: true })).toBeVisible();
  } finally { await finish(fixture.app, fixture.root); }
});
