import { test, expect } from '@playwright/test';
import { access, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finish, backToLibrary } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('opening a legacy flat recording automatically makes it editable without re-encoding or changing its id', async () => {
  const { app, page, root } = await setup();
  try {
    const source = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const bytes = await readFile(join(root, 'recordings/projects', source.id, 'master.webm'));
    const legacy = await page.evaluate(async ({ bytes, durationMs }) => {
      const begin = await window.easyshot.beginRecording(); if (!begin.ok) throw new Error(begin.error);
      const append = await window.easyshot.appendRecording(begin.value, Uint8Array.from(bytes)); if (!append.ok) throw new Error(append.error);
      const result = await window.easyshot.finishRecording(begin.value, durationMs); if (!result.ok) throw new Error(result.error);
      return result.value;
    }, { bytes: [...bytes], durationMs: source.durationMs });

    await backToLibrary(page);
    await page.locator(`[data-recording-id="${legacy.id}"] .library-open`).click();
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByLabel('当前录制素材', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '升级为可编辑项目', exact: true })).toHaveCount(0);
    await expect(page.getByText('旧式合成录屏：没有独立原始素材', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '保存时间线编辑', exact: true })).toBeVisible();

    const project = await page.evaluate(id => window.easyshot.recordingProject(id), legacy.id);
    expect(project.ok && project.value?.version).toBe(1);
    expect(project.ok && project.value?.video).toMatchObject({ width: 320, height: 180 });
    expect(project.ok && project.value?.edit.timeline).toBeUndefined();
    expect(await readFile(join(root, 'recordings/projects', legacy.id, 'master.webm'))).toEqual(bytes);
    await expect(access(join(root, 'recordings', `${legacy.id}.webm`))).rejects.toThrow();
    await expect(access(join(root, 'recordings', `${legacy.id}.json`))).rejects.toThrow();
    const list = await page.evaluate(() => window.easyshot.recordings()); if (!list.ok) throw new Error(list.error);
    expect(list.value.filter(clip => clip.id === legacy.id)).toHaveLength(1);
    expect(list.value.find(clip => clip.id === legacy.id)?.editable).toBe(true);

    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), legacy.id);
    expect(saved.ok && saved.value?.version).toBe(12);
    expect(saved.ok && saved.value?.edit.timeline?.speed).toBe(2);
    expect(saved.ok && saved.value?.edit.timeline?.segments).toEqual([{ start: 0, end: source.durationMs }]);
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await page.locator(`[data-recording-id="${legacy.id}"] .library-open`).click();
    await rail.getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('输出速率（倍）', { exact: true })).toHaveValue('2');
  } finally { await finish(app, root); }
});

test('a failed automatic project open can retry after the source file is restored', async () => {
  const { app, page, root } = await setup();
  try {
    const source = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const bytes = await readFile(join(root, 'recordings/projects', source.id, 'master.webm'));
    const legacy = await page.evaluate(async ({ bytes, durationMs }) => {
      const begin = await window.easyshot.beginRecording();if (!begin.ok) throw new Error(begin.error);
      const append = await window.easyshot.appendRecording(begin.value, Uint8Array.from(bytes));if (!append.ok) throw new Error(append.error);
      const result = await window.easyshot.finishRecording(begin.value, durationMs);if (!result.ok) throw new Error(result.error);
      return result.value;
    }, { bytes: [...bytes], durationMs: source.durationMs });
    await backToLibrary(page);
    const file = join(root, 'recordings', `${legacy.id}.webm`), backup = `${file}.backup`;
    await rename(file, backup);
    await page.locator(`[data-recording-id="${legacy.id}"] .library-open`).click();
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
    await rename(backup, file);
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByLabel('当前录制素材', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '升级为可编辑项目', exact: true })).toHaveCount(0);
  } finally { await finish(app, root); }
});
