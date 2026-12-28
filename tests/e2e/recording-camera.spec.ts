import { test, expect } from '@playwright/test';
import { setup, finish } from './annotation-fixture';
import { closeRecordingOptions, deviceToggle, noCountdown, openRecordBar, openRecordingSettings, returnedBar, setDevice, startRecording, stopRecording, useCameraOnly } from './recorder-fixture';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// The bar lists devices and the app window acquires them, so both pages need the same synthetic camera set.
async function stubCameraInputs(target) {
  await target.evaluate(() => {
    const streams: MediaStream[] = [], requests: MediaStreamConstraints[] = [];
    Object.assign(window, { cameraInputs: streams, cameraRequests: requests });
    navigator.mediaDevices.enumerateDevices = async () => [
      { deviceId: 'camera-one', groupId: '', kind: 'videoinput', label: 'Camera one', toJSON() {} },
      { deviceId: 'camera-two', groupId: '', kind: 'videoinput', label: 'Camera two', toJSON() {} },
    ];
    navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('Unexpected screen capture'); };
    navigator.mediaDevices.getUserMedia = async constraints => {
      requests.push(constraints);
      const c = document.createElement('canvas');c.width = 320;c.height = 240;
      const ctx = c.getContext('2d')!;ctx.fillStyle = '#00ff00';ctx.fillRect(0, 0, 320, 240);
      let stream: MediaStream;
      if (constraints.video) stream = c.captureStream(30);
      else {
        const audio = new AudioContext(), oscillator = audio.createOscillator(), out = audio.createMediaStreamDestination();
        oscillator.connect(out);oscillator.start();await audio.resume();stream = out.stream;
      }
      streams.push(stream);return stream;
    };
  });
}

test('camera-only recording uses the selected camera and microphone without screen access, releases every input and stops at a flat clip', async () => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ systemPreferences, desktopCapturer }) => {
      // The refusal this spec measures belongs to the screen: Camera only must prepare without one. Mic and camera
      // read as granted because main.ts asserts them separately on Windows (assertWindowsRecordingPermissions) and
      // asks for them interactively on macOS, so a blanket denial would test the permission gate, not acquisition.
      systemPreferences.getMediaAccessStatus = media => media === 'screen' ? 'denied' : 'granted';
      systemPreferences.askForMediaAccess = async () => true;
      desktopCapturer.getSources = async () => { throw new Error('Camera-only must not acquire a screen'); };
    });
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await stubCameraInputs(page);
    await stubCameraInputs(bar);
    await useCameraOnly(bar);
    await openRecordingSettings(bar);
    await bar.getByRole('button', { name: '刷新摄像头列表', exact: true }).click();
    await bar.getByLabel('录制摄像头', { exact: true }).selectOption('camera-two');
    await expect(deviceToggle(bar, '系统音频')).toBeDisabled();
    await expect(bar.getByLabel('显示鼠标点击', { exact: true })).toBeDisabled();
    // The redesign lets Camera only record but never hold raw tracks — the row is disabled there — so the take lands as a
    // flat clip, and the assertions below read that shape instead of a project.
    await expect(bar.getByLabel('保留可编辑素材', { exact: true })).toBeDisabled();
    await setDevice(bar, '麦克风', true);
    await closeRecordingOptions(bar);
    const controls = await startRecording(app, bar);
    await page.waitForTimeout(1100);
    await stopRecording(app, page, controls);
    expect(await page.evaluate(() => {
      const w = window as Window & { cameraInputs: MediaStream[]; cameraRequests: MediaStreamConstraints[] };
      return { stopped: w.cameraInputs.every(s => s.getTracks().every(t => t.readyState === 'ended')), selected: w.cameraRequests.some(r => typeof r.video === 'object' && JSON.stringify(r.video.deviceId) === '{"exact":"camera-two"}') };
    })).toEqual({ stopped: true, selected: true });
    const list = await page.evaluate(async () => window.easyshot.recordings());
    if (!list.ok) throw new Error(list.error);
    const clip = list.value[0];
    expect(clip.editable).not.toBe(true);
    expect(await page.evaluate(id => window.easyshot.recordingProject(id), clip.id)).toEqual({ ok: true, value: null });
    const bytes = await readFile(join(root, 'recordings', `${clip.id}.webm`));
    const frame = await page.evaluate(async bytes => {
      const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/webm' }));
      try {
        video.src = url;video.muted = true;await video.play();await new Promise(resolve => video.requestVideoFrameCallback(resolve));video.pause();
        const canvas = document.createElement('canvas');canvas.width = video.videoWidth;canvas.height = video.videoHeight;
        canvas.getContext('2d')!.drawImage(video, 0, 0);
        return { size: [video.videoWidth, video.videoHeight], green: canvas.getContext('2d')!.getImageData(160, 120, 1, 1).data[1] };
      } finally { video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url); }
    }, [...bytes]);
    expect(frame.size).toEqual([320, 240]);
    expect(frame.green).toBeGreaterThan(200);
  } finally { await finish(app, root); }
});

test('a missing selected camera stops already acquired microphone tracks and reports failure without creating a recording', async () => {
  const { app, page, root } = await setup();
  try {
    await app.evaluate(({ systemPreferences }) => { systemPreferences.askForMediaAccess = async () => true; });
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints.video) throw new DOMException('Selected camera disconnected', 'NotFoundError');
        const stream = new AudioContext().createMediaStreamDestination().stream;Object.assign(window, { failedMic: stream });return stream;
      };
    });
    await noCountdown(page);
    const bar = await openRecordBar(app, page);
    await useCameraOnly(bar);
    await setDevice(bar, '麦克风', true);
    await bar.getByRole('button', { name: '开始录制视频', exact: true }).click();
    const refused = await returnedBar(app);
    await expect(refused.getByRole('alert')).toContainText('Selected camera disconnected');
    expect(await page.evaluate(() => (window as Window & { failedMic: MediaStream }).failedMic.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
    expect(await page.evaluate(() => window.easyshot.recordings())).toEqual({ ok: true, value: [] });
  } finally { await finish(app, root); }
});
