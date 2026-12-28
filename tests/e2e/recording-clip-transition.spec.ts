import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test('a dip-to-black transition darkens the cut boundary in the exported MP4', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-transition-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false }), mp4 = join(output, 'transition.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    const result = await page.evaluate(async id => {
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error('Missing recording');
      const cut = Math.round(project.value.durationMs / 2);
      const timeline = { source: 'master' as const, segments: [
        { start: 0, end: cut, animation: { fadeIn: false, fadeOut: true, duration: 200 } },
        { start: cut, end: project.value.durationMs, animation: { fadeIn: true, fadeOut: false, duration: 200 } },
      ], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' } };
      const saved = await window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, project.value.revision);
      if (!saved.ok) throw new Error(saved.error);
      return { cut, saved: saved.value.edit.timeline, exported: await window.easyshot.exportRecordingTimeline(id, timeline, saved.value.revision, 'mp4') };
    }, clip.id);
    expect(result.exported.ok).toBe(true);
    expect(result.saved?.segments[0].animation?.fadeOut).toBe(true);
    expect(result.saved?.segments[1].animation?.fadeIn).toBe(true);
    const [boundary] = await decodedRecordingPixels(page, mp4, result.cut / 1000 - 0.01, [[160, 90]]);
    expect(Math.max(boundary[0], boundary[1], boundary[2])).toBeLessThan(80);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
