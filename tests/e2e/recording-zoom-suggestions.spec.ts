import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('zoom suggestions are opt-in previews, append without replacing manual edits, and persist as editable v3 intervals', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page), manifest = join(root, 'recordings/projects', clip.id, 'project.json'), original = await readFile(manifest);
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByRole('button', { name: '生成缩放建议', exact: true })).toBeDisabled();
    await rail.getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByRole('button', { name: '追加全部缩放建议', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).focus();await page.keyboard.press('Enter');
    await expect(page.getByLabel('缩放建议预览', { exact: true })).toContainText('2 条');
    expect(await readFile(manifest)).toEqual(original);
    await page.getByRole('button', { name: '追加全部缩放建议', exact: true }).click();
    await page.getByRole('button', { name: /^区间 1 · / }).click();
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('2');
    await page.getByLabel('缩放 1 倍率', { exact: true }).fill('3');
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).click();await expect(page.getByLabel('缩放建议预览', { exact: true })).toContainText('没有可追加');
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('3');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();await openRecorder(page, clip.id);await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await page.getByRole('button', { name: /^区间 1 · / }).click();
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('3');
    await expect(page.getByRole('button', { name: '追加全部缩放建议', exact: true })).toHaveCount(0);
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(3);expect(saved.ok && saved.value?.edit.timeline?.composition?.zooms).toHaveLength(2);
  } finally { await finish(app, root); }
});

test('recordings without click events keep manual zoom usable and do not invent suggestions from pointer positions', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByRole('button', { name: '生成缩放建议', exact: true })).toBeDisabled();
    await rail.getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveValue('2');
  } finally { await finish(app, root); }
});

test('accepted click-derived suggestions render real zoom pixels while original media and manual controls remain intact', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s4-render-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true, spatial: true }), file = join(output, 'suggested.mp4');
    const originals = await Promise.all(['master', 'screen'].map(role => readFile(join(root, 'recordings/projects', clip.id, `${role}.webm`))));
    await page.evaluate(async id => {
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error('Missing recording');
      const timeline = { source: 'master' as const, segments: [{ start: 0, end: project.value.durationMs }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' } };
      const saved = await window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, project.value.revision);
      if (!saved.ok) throw new Error(saved.error);
    }, clip.id);
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).click();
    await page.getByRole('button', { name: '追加全部缩放建议', exact: true }).click();
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const widths = [];
    for (const at of [0.7, 1.5, 2.2]) widths.push((await decodedRecordingPixels(page, file, at, Array.from({ length: 320 }, (_, x) => [x, 60]))).filter(p => Math.min(...p.slice(0, 3)) > 220).length);
    expect(Math.abs(widths[0] - 80)).toBeLessThanOrEqual(4);expect(Math.abs(widths[1] - 40)).toBeLessThanOrEqual(4);expect(widths[2]).toBe(0);
    expect(await Promise.all(['master', 'screen'].map(role => readFile(join(root, 'recordings/projects', clip.id, `${role}.webm`))))).toEqual(originals);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('invalid draft ranges focus validation errors and later edits invalidate pending suggestions without applying them', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '背景', exact: true }).click();await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await rail.getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('0.05');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('100');await expect(page.getByRole('alert')).toBeFocused();
    await expect(page.getByRole('button', { name: '追加全部缩放建议', exact: true })).toHaveCount(0);
    // The banner stays until dismissed and physically overlaps the panel header at this width, so close it
    // before retrying the same control, exactly as the user must.
    await page.getByRole('button', { name: '关闭错误提示', exact: true }).click();
    await rail.getByRole('button', { name: '速度', exact: true }).click();await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('2.5');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();await page.getByRole('button', { name: '生成缩放建议', exact: true }).click();
    await expect(page.getByRole('button', { name: '追加全部缩放建议', exact: true })).toBeVisible();
    await rail.getByRole('button', { name: '速度', exact: true }).click();await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('1');
    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByLabel('缩放建议预览', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('缩放 1 倍率', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).click();await page.getByRole('button', { name: '追加全部缩放建议', exact: true }).click();
    await page.getByRole('button', { name: '缩放区间 1', exact: true }).click();
    await expect(page.getByLabel('缩放 1 终点（秒）', { exact: true })).toHaveValue('1');
    const browserWindow = await app.browserWindow(page);await browserWindow.evaluate(window => window.setContentSize(1000, 700));
    await page.getByRole('button', { name: '生成缩放建议', exact: true }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  } finally { await finish(app, root); }
});
