import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';

test.skip(true, '工作室独立光标面板已移除（2026-11-01 决策：整 spec 先跳过）');

test('legacy recordings explicitly disable real smoothing and cannot claim cursor-free provenance over IPC', async () => {
  const { app, page, root } = await setup();
  try {
    const result = await page.evaluate(() => window.easyshot.beginRecordingProject({ width: 320, height: 180, fps: 30, cursorCapture: 'independent',
      effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } }));
    expect(result.ok).toBe(false);
    const clip = await seedTimelineRecording(page, { events: true });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('光标平滑（毫秒）', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('光标外观', { exact: true })).toBeDisabled();
    // While the info tooltip is closed, check that its text remains in the DOM.
    await expect(page.getByText('此素材已包含系统光标或未记录独立轨迹，不能进行真正的光标外观替换。', { exact: true })).toBeAttached();
  } finally { await finish(app, root); }
});

test('cursor appearance survives source changes and a complete application restart in a v6 project', async () => {
  const fixture = await setup(); let { app, page } = fixture; const { root } = fixture;
  try {
    const clip = await seedTimelineRecording(page, { events: true });
    const path = join(root, 'recordings/projects', clip.id, 'project.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...manifest, version: 5, cursorCapture: 'independent' }));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('光标外观', { exact: true })).toHaveValue('arrow');
    await page.getByLabel('光标外观', { exact: true }).selectOption('crosshair');
    await page.getByLabel('独立光标尺寸（像素）', { exact: true }).fill('32');
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('master');
    await expect(page.getByLabel('光标外观', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('光标外观', { exact: true })).toHaveValue('crosshair');
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await expect(page.getByLabel('光标外观', { exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(path, 'utf8')).version).toBe(6);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('光标外观', { exact: true })).toHaveValue('crosshair');
    await expect(page.getByLabel('独立光标尺寸（像素）', { exact: true })).toHaveValue('32');
    await page.getByLabel('显示独立光标', { exact: true }).uncheck();
    await expect(page.getByLabel('光标外观', { exact: true })).toBeDisabled();
    await page.getByLabel('显示独立光标', { exact: true }).check();
    await expect(page.getByLabel('光标外观', { exact: true })).toHaveValue('crosshair');
  } finally { await finish(app, root); }
});

test('cursor-free project edits persist v5 smoothing and preview/export share actual arrow pixels', async () => {
  const { app, page, root } = await setup();
  const output = await mkdtemp(join(tmpdir(), 'easyshot-cursor-export-'));
  try {
    // The fixture's raw Canvas contains no cursor; no physical screen-capture claim is made here.
    const clip = await seedTimelineRecording(page, { events: true });
    const path = join(root, 'recordings/projects', clip.id, 'project.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...manifest, version: 5, cursorCapture: 'independent' }));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('时间线画面来源', { exact: true })).toHaveValue('screen');
    await expect(page.getByLabel('光标平滑（毫秒）', { exact: true })).toHaveValue('120');
    await page.getByLabel('光标平滑（毫秒）', { exact: true }).fill('0');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    expect(JSON.parse(await readFile(path, 'utf8')).edit.timeline.cursor.smoothing).toBe(0);
    await page.getByLabel('光标平滑（毫秒）', { exact: true }).fill('120');
    await page.getByLabel('显示独立点击提示', { exact: true }).uncheck();
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(path, 'utf8')).edit.timeline.cursor.smoothing).toBe(120);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    const preview = page.getByLabel('时间线渲染预览', { exact: true });
    await expect(preview).toBeVisible();
    const sample = await preview.evaluate(async element => {
      const video = element as HTMLVideoElement;
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .4; });
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
      return [[80, 96], [82, 96], [16, 16]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
    });
    expect(sample[0][0]).toBeLessThan(100);
    expect(sample[1][1]).toBeGreaterThan(200);
    expect(sample[2][1]).toBeLessThan(100);
    const exported = join(output, 'smooth.mp4');
    // Exports deliberately live outside the managed recording assets.
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, exported);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    expect(await decodedRecordingPixels(page, exported, .4, [[80, 96], [82, 96], [16, 16]])).toEqual(sample);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
