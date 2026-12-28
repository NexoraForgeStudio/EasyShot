import { acquireRecordingStream, RecordingSession } from '../src/recorder';
import { composeRecording } from '../src/recording-compositor';
import type { RecordingClip, RecordingRegion } from '../src/shared/model';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
let session: RecordingSession | undefined;
let acquired: Awaited<ReturnType<typeof acquireRecordingStream>> | undefined;
let composition: Awaited<ReturnType<typeof composeRecording>> | undefined;
let stopControls: (() => void) | undefined;
let stopAnnotations: (() => void) | undefined;
let tick: ReturnType<typeof setInterval> | undefined;
let clip: RecordingClip | undefined;
let states: string[] = [];
let failures: string[] = [];
let annotationPhases: string[] = [];
let dimensions: { width: number; height: number } | undefined;
let capture: { width: number; height: number; displaySurface?: string } | undefined;

function update() {
  if (!session || !['recording', 'paused', 'finishing'].includes(session.state)) return;
  void window.easyshot.updateRecordingDesktop({
    state: session.state as 'recording' | 'paused' | 'finishing',
    elapsedMs: Math.min(30 * 60 * 1000, Math.round(session.elapsed())),
  }).then(result => { if (!result.ok) failures.push(result.error); });
}

export async function startPrimaryScreen(target: {
  sourceId: string; width: number; height: number; region?: RecordingRegion;
}) {
  check(/^screen:[\w:-]+$/.test(target.sourceId), 'Only the explicitly selected primary screen is permitted');
  states = []; failures = []; annotationPhases = []; clip = undefined;
  try {
    const prepared = await window.easyshot.prepareRecording({
      sourceId: target.sourceId, microphone: false, systemAudio: false, camera: false,
      video: { fps: 30 }, region: target.region,
    });
    check(prepared.ok, prepared.ok ? '' : prepared.error);
    const desktop = await window.easyshot.beginRecordingDesktop(target.sourceId, false, false);
    check(desktop.ok && desktop.value, desktop.ok ? 'Desktop start canceled' : desktop.error);
    acquired = await acquireRecordingStream(false, false, false, 30);
    check(acquired.stream.getAudioTracks().length === 0 && !acquired.camera, 'Live screen test must not acquire audio or camera');
    const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = acquired.stream;
    try {
      await video.play();
      const deadline = performance.now() + 5000;
      while (Math.abs(video.videoWidth - target.width) > 2 || Math.abs(video.videoHeight - target.height) > 2) {
        if (performance.now() > deadline) throw new Error('Screen frame does not match the selected primary monitor');
        await sleep(50);
      }
      const settings = acquired.stream.getVideoTracks()[0].getSettings();
      check(!settings.displaySurface || settings.displaySurface === 'monitor', 'Capture backend did not identify a monitor');
      capture = { width: video.videoWidth, height: video.videoHeight, displaySurface: settings.displaySurface };
    } finally { video.pause(); video.srcObject = null; }
    composition = await composeRecording(acquired.stream, undefined,
      { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
      error => failures.push(error.message), { fps: 30 }, target.region);
    dimensions = { width: composition.width, height: composition.height };
    stopAnnotations = window.easyshot.onRecordingAnnotation(input => {
      annotationPhases.push(input.phase);
      composition?.annotate(input);
    });
    session = new RecordingSession(window.easyshot, state => { states.push(state); update(); },
      value => { clip = value; clearInterval(tick); }, error => { failures.push(error.message); clearInterval(tick); });
    stopControls = window.easyshot.onRecordingControl(action => {
      try {
        if (action === 'pause') session?.pause();
        else if (action === 'resume') session?.resume();
        else if (action === 'stop' || action === 'cancel') void session?.stop().catch(error => failures.push(String(error)));
      } catch (error) { failures.push(String(error)); }
    });
    await session.start(composition.stream);
    tick = setInterval(update, 200);
    return { capture, dimensions };
  } catch (error) { await releasePrimaryScreen(); throw error; }
}

export function snapshotPrimaryScreen() {
  return { state: session?.state, elapsed: session?.elapsed() ?? 0, clip, states: [...states], failures: [...failures],
    annotationPhases: [...annotationPhases], dimensions, capture };
}

export async function releasePrimaryScreen() {
  clearInterval(tick); stopControls?.(); stopControls = undefined;
  stopAnnotations?.(); stopAnnotations = undefined;
  if (session && ['recording', 'paused', 'finishing'].includes(session.state)) await session.stop().catch(() => {});
  composition?.dispose(); composition = undefined;
  await acquired?.dispose();
  const tracksStopped = acquired?.stream.getTracks().every(track => track.readyState === 'ended') ?? true;
  acquired = undefined;
  await window.easyshot.endRecordingCapture();
  await window.easyshot.endRecordingDesktop();
  return { ...snapshotPrimaryScreen(), tracksStopped };
}
