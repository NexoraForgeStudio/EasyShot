import { test, expect } from '@playwright/test';
import { setup, finish } from './annotation-fixture';
import { closeRecordingOptions, noCountdown, openRecordBar, openRecordingSettings, startRecording, stopRecording, useCameraOnly } from './recorder-fixture';

test('interval camera stop motion creates one editable recording with held frames', async () => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      systemPreferences.askForMediaAccess = async () => true;
    });
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
        const context = canvas.getContext('2d')!;let frame = 0;
        const timer = setInterval(() => { context.fillStyle = frame++ % 2 ? '#ff0000' : '#0000ff';context.fillRect(0, 0, 160, 90); }, 40);
        const stream = canvas.captureStream(10);
        stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
        return stream;
      };
    });
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await useCameraOnly(bar);
    await openRecordingSettings(bar);
    await bar.getByLabel('定格相机', { exact: true }).check();
    // Freeze interval (ms) commits on blur, so the value is written and then left.
    const interval = bar.getByLabel('定格间隔（毫秒）', { exact: true });
    await interval.fill('100');
    await interval.blur();
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(650);
    await stopRecording(app, page, controls);
    await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible({ timeout: 20000 });
    const clips = await page.evaluate(() => window.easyshot.recordings());
    if (!clips.ok) throw new Error(clips.error);
    expect(clips.value).toHaveLength(1);
    expect(clips.value[0].durationMs).toBeGreaterThan(500);
    const id = clips.value[0].id;
    // The studio adopts a plain take into an editable project while it opens (RecordingStudio.tsx:374), so the
    // metadata is polled; that project is what carries the held-frame sample stream this spec measures.
    let project: { video?: { width: number; height: number; fps: number } } | null | undefined;
    await expect.poll(async () => {
      const result = await page.evaluate(id => window.easyshot.recordingProject(id), id);
      if (!result.ok) throw new Error(result.error);
      project = result.value;
      return Boolean(project);
    }, { message: `定格录制 ${id} 没有成为可编辑项目`, timeout: 20000 }).toBe(true);
    expect(project!.video).toMatchObject({ width: 160, height: 90, fps: 15 });
  } finally { await finish(app, root); }
});
