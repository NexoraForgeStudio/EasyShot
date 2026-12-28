import { test, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test.skip(true, '工作室文字/字幕面板已移除（2026-11-01 决策：整 spec 先跳过）');

async function setInput(locator: Locator, value: string) {
  await locator.evaluate((element: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}
// The seeded screen is pure red until 0.8 s, so the caption box is the only non-red region in these frames.
const grid = [[140, 143], [160, 143], [180, 143], [140, 153], [160, 153], [180, 153], [140, 163], [160, 163], [180, 163]];

test('a caption burned from the studio covers its window and leaves the rest of the picture untouched', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-text-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    const source = await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'));
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '文字', description: '标题与说明文字烧录' }).click();
    const panel = page.getByLabel('文字图层', { exact: true });
    await expect(panel.getByRole('status').filter({ hasText: '尚未添加文字' })).toBeVisible();
    await panel.getByRole('button', { name: '添加文字', exact: true }).click();
    const inspector = page.getByLabel('属性面板', { exact: true });
    await inspector.getByRole('tablist', { name: '文字属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    // The default layer shows for the whole output; trim its disappearance to 0.500 s.
    await setInput(inspector.getByLabel('图层消失时间（秒）', { exact: true }), '0.500');
    await expect(page.getByLabel('文字字幕轨道', { exact: true })).toContainText('0.500');
    const captioned = join(output, 'captioned.mp4');
    await exportMp4(app, page, captioned);
    const inside = await decodedRecordingPixels(page, captioned, 0.25, grid);
    expect(inside.every(([r, g, b]) => !(r > 150 && g < 90 && b < 90)), 'the caption box replaces the red picture inside its window').toBeTruthy();
    expect(inside.some(([r, g, b]) => r < 60 && g < 60 && b < 60), 'the black box is burned in').toBeTruthy();
    expect(inside.some(([r, g, b]) => r > 180 && g > 180 && b > 180), 'the white glyphs are burned in').toBeTruthy();
    const after = await decodedRecordingPixels(page, captioned, 0.7, grid);
    expect(after.every(([r, g, b]) => r > 200 && g < 60 && b < 60), 'the picture returns to bare red once the caption passes').toBeTruthy();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(20);
    expect(saved.ok && saved.value?.edit.timeline?.texts?.length).toBe(1);
    expect(saved.ok && saved.value?.edit.timeline?.texts?.[0]).toMatchObject({ text: '在此输入文字', start: 0, end: 500, x: 0.5, y: 0.85, size: 48, color: '#ffffff', background: '#000000' });
    // The sources stay byte-identical: captions are rendered, never stitched into the webm.
    expect(await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'))).toEqual(source);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('layer edits, placements and deletion live in the studio state and save only what survives', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '文字', description: '标题与说明文字烧录' }).click();
    const panel = page.getByLabel('文字图层', { exact: true });
    await panel.getByRole('button', { name: '添加文字', exact: true }).click();
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '文字', exact: true }).click();
    await panel.getByRole('button', { name: '添加文字', exact: true }).click();
    const inspector = page.getByLabel('属性面板', { exact: true });
    await expect(page.locator('.studio-overlay-track.text [data-layer-kind="text"]')).toHaveCount(2);
    const content = inspector.getByLabel('图层文字内容', { exact: true });
    await content.fill('标题烧录');
    await setInput(inspector.getByLabel('图层字号'), '120');
    await inspector.getByRole('button', { name: '图层位置：上方左', exact: true }).click();
    await inspector.getByRole('tablist', { name: '文字属性' }).getByRole('tab', { name: '时间', exact: true }).click();
    // A caption longer than the retained window is refused with the parser's own words.
    await setInput(inspector.getByLabel('图层消失时间（秒）'), '99');
    await expect(page.getByRole('alert').filter({ hasText: '0 至' })).toBeVisible();
    await setInput(inspector.getByLabel('图层消失时间（秒）'), '1.200');
    page.once('dialog', dialog => void dialog.accept());
    await inspector.getByRole('button', { name: '删除图层', exact: true }).click();
    await expect(page.getByLabel('文字字幕轨道', { exact: true }).locator('[data-layer-kind="text"]')).toHaveCount(1);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.edit.timeline?.texts?.length).toBe(1);
    expect(saved.ok && saved.value?.edit.timeline?.texts?.[0]).toMatchObject({ text: '在此输入文字', size: 48, x: 0.5, y: 0.85, color: '#ffffff', background: '#000000' });
    expect(saved.ok && saved.value?.edit.timeline?.texts?.[1]).toBeUndefined();
  } finally { await finish(app, root); }
});

test('text presets insert styled copy with optional entrance animation', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '文字', description: '标题与说明文字烧录' }).click();
    const panel = page.getByLabel('文字图层', { exact: true }), rail = page.getByRole('navigation', { name: '编辑工具' });
    await panel.getByRole('button', { name: '添加引言文字', exact: true }).click();
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await panel.getByRole('button', { name: '添加大标题文字', exact: true }).click();
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await expect(page.locator('.studio-overlay-track.text [data-layer-kind="text"]')).toHaveCount(2);
    await expect(panel.getByRole('button', { name: /^1\. 「把重点留在这一句」/, exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^2\. 在这里输入标题/, exact: true })).toBeVisible();

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    const texts = saved.ok ? saved.value?.edit.timeline?.texts ?? [] : [];
    expect(texts[0]).toMatchObject({ text: '「把重点留在这一句」', size: 40, font: 'serif', italic: true });
    expect(texts[0].background).toBeUndefined();
    expect(texts[1]).toMatchObject({ text: '在这里输入标题', size: 64, weight: 'bold', animation: { enter: 'bottom', fadeIn: true } });
  } finally { await finish(app, root); }
});

test('a VTT file becomes timed layers and one caption style can be applied to every cue', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '字幕', description: 'SRT/VTT 字幕' }).click();
    const panel = page.getByLabel('字幕图层', { exact: true });
    const subtitles = [
      'WEBVTT',
      '',
      '00:00.000 --> 00:00.400 align:start position:10%',
      '<v Narrator>First subtitle</v>',
      '',
      '00:00.600 --> 00:01.000',
      'Second &amp; last',
      '',
    ].join('\n');
    const subtitleInput = panel.getByLabel('导入 SRT 或 VTT 字幕文件', { exact: true });
    await expect(subtitleInput).toBeHidden();
    await subtitleInput.setInputFiles({
      name: 'captions.vtt', mimeType: 'text/vtt', buffer: Buffer.from(subtitles),
    });
    await expect(panel.getByRole('status').filter({ hasText: '已导入 2 条字幕' })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^1\. First subtitle/, exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^2\. Second & last/, exact: true })).toBeVisible();
    await expect(panel.getByText('0.000–0.400 秒', { exact: true })).toBeVisible();
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'subtitle-import.png'), fullPage: true });
    }

    await setInput(panel.getByLabel('字幕字号', { exact: true }), '36');
    await panel.getByRole('button', { name: '应用到全部文字图层', exact: true }).click();
    await expect(panel.getByRole('button', { name: /^2\. Second & last/, exact: true })).toBeVisible();
    await panel.getByRole('button', { name: /^1\. First subtitle/, exact: true }).click();
    await expect(page.getByLabel('属性面板', { exact: true }).getByLabel('图层字号', { exact: true })).toHaveValue('36');

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(20);
    expect(saved.ok && saved.value?.edit.timeline?.texts).toHaveLength(2);
    expect(saved.ok && saved.value?.edit.timeline?.texts?.map(layer => ({
      text: layer.text, start: layer.start, end: layer.end, size: layer.size, x: layer.x, y: layer.y,
      align: layer.align, color: layer.color, background: layer.background,
    }))).toEqual([
      { text: 'First subtitle', start: 0, end: 400, size: 36, x: 0.5, y: 0.85, align: 'center', color: '#ffffff', background: '#000000' },
      { text: 'Second & last', start: 600, end: 1000, size: 36, x: 0.5, y: 0.85, align: 'center', color: '#ffffff', background: '#000000' },
    ]);
  } finally { await finish(app, root); }
});
