import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

async function openStudio(page: Page, clipId: string) {
  await openRecorder(page, clipId);
  await page.getByLabel('录制预览', { exact: true }).waitFor();
  await page.waitForTimeout(800);
}

test('composition combines output size and percentage presets in one compact selector', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openStudio(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    const presets = page.getByRole('combobox', { name: '视频尺寸预设', exact: true });
    await expect(presets).toBeVisible();
    await expect(page.getByRole('group', { name: '常用导出尺寸', exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: '按比例缩放尺寸预设', exact: true })).toHaveCount(0);
    for (const [preset, aspect, width] of [['720p', '16:9', '1280'], ['1080p', '16:9', '1920'], ['square', '1:1', '1080'], ['portrait', '9:16', '1080']]) {
      await presets.selectOption(preset);
      await expect(page.getByLabel('视频输出画幅', { exact: true })).toHaveValue(aspect);
      await expect(page.getByLabel('构图输出宽度（像素）', { exact: true })).toHaveValue(width);
      await expect(presets).toHaveValue(preset);
    }
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!project.ok || !project.value) throw new Error('Missing project');
    for (const percent of [100, 90, 80, 60, 50, 40, 30, 20]) {
      await presets.selectOption(`scale-${percent}`);
      await expect(page.getByLabel('视频输出画幅', { exact: true })).toHaveValue('native');
      await expect(page.getByLabel('构图输出宽度（像素）', { exact: true })).toHaveValue(String(Math.max(32, Math.round(project.value.video.width * percent / 100 / 2) * 2)));
      await expect(presets).toHaveValue(`scale-${percent}`);
    }
    await page.getByLabel('构图输出宽度（像素）', { exact: true }).fill('444');
    await expect(presets).toHaveValue('');
    await presets.selectOption('720p');
    await page.getByRole('button', { name: '切换画幅横竖向', exact: true }).click();
    await expect(page.getByLabel('视频输出画幅', { exact: true })).toHaveValue('9:16');
    await expect(presets).toHaveValue('');
    await page.screenshot({ path: info.outputPath('compact-size-presets.png') });
  } finally { await finish(app, root); }
});

test('the studio keeps one right inspector, an open canvas tab by default and a working zoom lane', async () => {
  const fixture = await setup();
  const { page } = fixture;
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: true, events: true });
    await openStudio(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    expect(await rail.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))))
      .toEqual(['背景', '缩放', '速度', '工具', '音频']);
    await expect(page.getByLabel('编辑设置')).toBeVisible();

    await rail.getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByLabel('编辑设置')).toBeVisible();
    await expect(page.getByLabel('编辑设置')).toContainText('画幅');
    await expect(page.getByLabel('编辑设置').getByLabel('可编辑缩放区间')).toHaveCount(0);
    await page.getByRole('button', { name: '关闭属性面板' }).click();
    await expect(page.getByLabel('编辑设置')).toHaveCount(0);
    await page.locator('.studio-sidebar-toggle').click();

    await rail.getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByLabel('编辑设置')).toBeVisible();
    const cta = page.getByRole('button', { name: '改用可编辑屏幕', exact: true });
    if (await cta.count()) await cta.click();
    const lane = page.getByLabel('缩放轨道', { exact: true });
    await expect(lane).toBeVisible();
    await page.getByRole('button', { name: '添加缩放区间', exact: true }).click();
    await expect(page.locator('.studio-zoom-clip')).toHaveCount(1);
    const box = (await lane.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
    await expect(page.locator('.studio-zoom-clip')).toHaveCount(2);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openStudio(page, clip.id);
    await expect(page.getByLabel('缩放轨道', { exact: true })).toBeVisible();
    await expect(page.locator('.studio-zoom-clip')).toHaveCount(2);
    await expect(page.getByRole('button', { name: '改用可编辑屏幕', exact: true })).toHaveCount(0);

    await rail.getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('编辑设置')).toContainText('默认速度');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await expect(page.getByLabel('编辑设置')).toContainText('导出');

    // A stop-motion project appends identical screen and master bytes, so zoom is editable immediately.
    page.once('dialog', dialog => void dialog.accept().catch(() => {}));
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '编辑工具' })).toHaveCount(0);
    const plain = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(15), recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' }), chunks: Blob[] = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start(200);
      const timer = setInterval(() => { context.fillStyle = `hsl(${performance.now() / 10 % 360},60%,50%)`;context.fillRect(0, 0, 160, 90); }, 60);
      await new Promise(resolve => setTimeout(resolve, 600));
      clearInterval(timer);recorder.stop();await stopped;stream.getTracks().forEach(track => track.stop());
      const bytes = new Uint8Array(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
      const begin = await window.easyshot.beginRecordingProject({ width: 160, height: 90, fps: 15, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } });
      if (!begin.ok) throw new Error(begin.error);
      for (const role of ['master', 'screen'] as const) {
        const result = await window.easyshot.appendRecordingAsset(begin.value, role, bytes);
        if (!result.ok) throw new Error(result.error);
      }
      const done = await window.easyshot.finishRecordingProject(begin.value, 600, []);
      if (!done.ok) throw new Error(done.error);
      return done.value;
    });
    await openStudio(page, plain.id);
    await expect(page.getByLabel('缩放轨道', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '改用可编辑屏幕', exact: true })).toHaveCount(0);
    const plainBox = (await page.getByLabel('缩放轨道', { exact: true }).boundingBox())!;
    await page.mouse.click(plainBox.x + plainBox.width * 0.5, plainBox.y + plainBox.height / 2);
    await expect(page.locator('.studio-zoom-clip')).toHaveCount(1);
    // Center presets and Remove All Zooms work directly in the zoom panel.
    await expect(page.getByRole('group', { name: '缩放 1 中心预设', exact: true })).toBeVisible();
    await page.getByRole('group', { name: '缩放 1 中心预设', exact: true }).getByRole('button', { name: '左上', exact: true }).click();
    await expect(page.getByLabel('缩放 1 中心 X（%）', { exact: true })).toHaveValue('25');
    await page.getByRole('button', { name: '删除所有缩放', exact: true }).click();
    await expect(page.locator('.studio-zoom-clip')).toHaveCount(0);

    // Speed timeline track and inline rate picker popover.
    await expect(page.getByLabel('速度轨道', { exact: true })).toBeVisible();
    await rail.getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('速度轨道', { exact: true }).click();
    await page.getByRole('button', { name: '速度片段 2 倍', exact: true }).click();
    await expect(page.getByRole('group', { name: '速度倍率选择', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '时间线速率 2 倍', exact: true }).click();
    await expect(page.getByRole('button', { name: '速度片段 2 倍', exact: true })).toBeVisible();

    // Video Details (I) popover and export options.
    await page.getByRole('button', { name: '显示视频信息（I）', exact: true }).click();
    await expect(page.getByRole('region', { name: '视频详情', exact: true })).toContainText('160 × 90');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '快捷尺寸设置', exact: true }).click();
    await expect(page.getByRole('region', { name: '导出快捷抽屉', exact: true })).toBeVisible();
  } finally { await finish(fixture.app, fixture.root); }
});
