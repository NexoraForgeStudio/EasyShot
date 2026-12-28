import { acquireRecordingStream, RecordingSession } from '../src/recorder';
import { composeRecording } from '../src/recording-compositor';
import type { RecordingClip } from '../src/shared/model';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

// No media API replacement or canvas.captureStream source in this fixture:
// the desktop stream is acquired from the real OS window capture backend.
export async function recordOwnWindow(sourceId: string, expected: { width: number; height: number }) {
  check(/^window:\d+:\d+$/.test(sourceId), 'Live acceptance permits only an explicit test-window source');
  const prepared = await window.easyshot.prepareRecording({
    sourceId, microphone: false, systemAudio: false, camera: false, video: { fps: 30 },
  });
  check(prepared.ok, prepared.ok ? '' : prepared.error);
  let acquired: Awaited<ReturnType<typeof acquireRecordingStream>> | undefined;
  let composition: Awaited<ReturnType<typeof composeRecording>> | undefined;
  let probe: HTMLVideoElement | undefined;
  let session: RecordingSession | undefined;
  const states: string[] = [], failures: string[] = [];
  let completed = 0;
  try {
    acquired = await acquireRecordingStream(false, false, false, 30);
    check(acquired.stream.getAudioTracks().length === 0 && !acquired.camera, 'Live test must not acquire audio or camera');
    const track = acquired.stream.getVideoTracks()[0];
    const initial = track.getSettings();
    check(!initial.displaySurface || initial.displaySurface === 'window', `Capture backend did not identify a window source (${initial.displaySurface})`);
    // Chromium can expose its initial capture-format dimensions before the
    // first window frame arrives. Do not persist anything until decoded frame
    // dimensions match the authorised HWND.
    probe = document.createElement('video'); probe.muted = true; probe.playsInline = true; probe.srcObject = acquired.stream;
    await probe.play();
    const initialDecoded = { width: probe.videoWidth, height: probe.videoHeight };
    const deadline = performance.now() + 5000;
    while (Math.abs(probe.videoWidth - expected.width) > 4 || Math.abs(probe.videoHeight - expected.height) > 4) {
      if (performance.now() > deadline) throw new Error(`Decoded capture dimensions ${probe.videoWidth}x${probe.videoHeight} do not match the authorised window ${expected.width}x${expected.height}`);
      await sleep(50);
    }
    const settings = { ...track.getSettings(), width: probe.videoWidth, height: probe.videoHeight };
    probe.pause(); probe.srcObject = null; probe = undefined;
    check(!settings.displaySurface || settings.displaySurface === 'window', `Capture backend did not identify a window source (${settings.displaySurface})`);
    check(typeof settings.width === 'number' && typeof settings.height === 'number'
      && Math.abs(settings.width - expected.width) <= 4 && Math.abs(settings.height - expected.height) <= 4,
    `Captured dimensions ${settings.width}x${settings.height} do not match the authorised window ${expected.width}x${expected.height}`);
    const effects = { camera: false, cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false };
    composition = await composeRecording(acquired.stream, undefined, effects, error => failures.push(error.message), { fps: 30 });
    session = new RecordingSession(window.easyshot, state => states.push(state), () => { completed++; }, error => failures.push(error.message));
    await session.start(composition.stream);
    await sleep(5000);
    check(session.state === 'recording', 'Live source stopped before pause');
    session.pause(); const paused = session.elapsed();
    await sleep(800); check(Math.abs(session.elapsed() - paused) <= 1, 'Paused elapsed time advanced');
    session.resume(); await sleep(5000);
    const [clip, duplicate] = await Promise.all([session.stop(), session.stop()]);
    check(clip.id === duplicate.id && completed === 1 && failures.length === 0, 'Live recording failed or was finalized more than once');
    composition.dispose(); composition = undefined;
    await acquired.dispose();
    check(acquired.stream.getTracks().every(track => track.readyState === 'ended'), 'Live OS capture tracks were not released');
    return {
      clip, states, completed, failures,
      capture: { width: settings.width, height: settings.height, displaySurface: settings.displaySurface, frameRate: settings.frameRate,
        initialWidth: initial.width, initialHeight: initial.height },
      initialDecoded,
      tracksStopped: acquired.stream.getTracks().every(track => track.readyState === 'ended'),
    };
  } finally {
    if (session && ['recording', 'paused'].includes(session.state)) await session.stop().catch(() => {});
    probe?.pause(); if (probe) probe.srcObject = null;
    composition?.dispose(); await acquired?.dispose();
    await window.easyshot.endRecordingCapture();
  }
}
