import { acquireRecordingStream, RecordingSession } from '../src/recorder';
import { composeRecording } from '../src/recording-compositor';
import type { DesktopAPI, RecordingClip, RecordingProjectEvent } from '../src/shared/model';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { PermissionHelp } from '../src/components/PermissionHelp';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let permissionRoot: Root | undefined;
export function showPermissionHelp(error: string) {
  permissionRoot?.unmount(); document.getElementById('windows-permission-fixture')?.remove();
  const host = document.createElement('div'); host.id = 'windows-permission-fixture'; document.body.append(host);
  host.style.cssText = 'position:fixed;top:16px;left:16px;z-index:2147483647;width:500px;padding:16px;background:white;';
  permissionRoot = createRoot(host); permissionRoot.render(createElement(PermissionHelp, { error, compact: true }));
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => boolean) {
  const deadline = performance.now() + 8000;
  while (!predicate()) { if (performance.now() > deadline) throw new Error('Recording fixture timed out'); await sleep(30); }
}

function fixtures() {
  const streams: MediaStream[] = [], contexts: AudioContext[] = [], timers: number[] = [];
  function video(camera = false, fps = 30, large = false) {
    const canvas = document.createElement('canvas'); canvas.width = large ? 1920 : camera ? 80 : 320; canvas.height = large ? 1200 : camera ? 60 : 180;
    const context = canvas.getContext('2d')!;
    let frame = 0;
    const draw = () => {
      context.fillStyle = camera ? '#ff00cc' : '#1266cc'; context.fillRect(0, 0, canvas.width, canvas.height);
      if (!camera) { context.fillStyle = '#ffffff'; context.fillRect((frame++ * 3) % 280, 60, 20, 20); }
    };
    draw(); timers.push(window.setInterval(draw, 1000 / fps));
    const stream = canvas.captureStream(fps); streams.push(stream); return stream;
  }
  async function tone(frequency: number) {
    const context = new AudioContext(); contexts.push(context);
    const destination = context.createMediaStreamDestination(), oscillator = context.createOscillator(), gain = context.createGain();
    oscillator.frequency.value = frequency; gain.gain.value = .24;
    oscillator.connect(gain).connect(destination); oscillator.start(); await context.resume();
    // No connection to context.destination: these test tones never play aloud.
    streams.push(destination.stream); return destination.stream;
  }
  return { streams, contexts, video, tone, dispose: async () => {
    timers.forEach(timer => clearInterval(timer)); streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    await Promise.all(contexts.map(context => context.state === 'closed' ? Promise.resolve() : context.close()));
  } };
}

export async function recordGenerated(mode: 'silent' | 'system' | 'microphone' | 'both', fps: 15 | 30 | 60 = 30) {
  const source = fixtures(), desktop = source.video(false, fps), camera = mode === 'both' ? source.video(true, fps) : undefined;
  const system = mode === 'system' || mode === 'both' ? await source.tone(440) : undefined;
  const mic = mode === 'microphone' || mode === 'both' ? await source.tone(880) : undefined;
  if (system) desktop.addTrack(system.getAudioTracks()[0]);
  const oldDisplay = navigator.mediaDevices.getDisplayMedia, oldUser = navigator.mediaDevices.getUserMedia;
  const calls: string[] = [];
  navigator.mediaDevices.getDisplayMedia = async constraints => { check(constraints?.audio === Boolean(system), 'system audio request mismatch'); calls.push('display'); return desktop; };
  navigator.mediaDevices.getUserMedia = async constraints => {
    if (constraints.audio) { check(mic, 'unexpected microphone acquisition'); calls.push('microphone'); return mic; }
    check(camera, 'unexpected camera acquisition'); calls.push('camera'); return camera;
  };
  let acquired: Awaited<ReturnType<typeof acquireRecordingStream>> | undefined;
  let composition: Awaited<ReturnType<typeof composeRecording>> | undefined;
  let completed = 0, failures = 0;
  const states: string[] = [];
  try {
    acquired = await acquireRecordingStream(Boolean(system), Boolean(mic), Boolean(camera), fps);
    const effects = { camera: Boolean(camera), cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false };
    composition = await composeRecording(acquired.stream, acquired.camera, effects, error => { throw error; }, { fps }, undefined, true);
    check(composition.rawStream, 'missing raw recording stream');
    const events: RecordingProjectEvent[] = [];
    const session = new RecordingSession(window.easyshot, state => states.push(state), () => { completed++; }, () => { failures++; });
    await session.start(composition.stream, { setup: { width: 320, height: 180, fps, effects }, screen: composition.rawStream, camera: acquired.camera, events });
    await sleep(1100); session.pause(); const paused = session.elapsed(); await sleep(250);
    check(Math.abs(session.elapsed() - paused) < 1, 'paused elapsed time advanced');
    session.resume(); await sleep(850);
    const [clip, same] = await Promise.all([session.stop(), session.stop()]);
    check(clip.id === same.id && completed === 1 && failures === 0, 'recording finalization repeated or failed');
    check(session.state === 'finished', 'recording did not finish');
    return { clip, calls, states, audioTracks: acquired.stream.getAudioTracks().length, camera: Boolean(acquired.camera), completed, failures };
  } finally {
    composition?.dispose(); await acquired?.dispose(); await source.dispose();
    navigator.mediaDevices.getDisplayMedia = oldDisplay; navigator.mediaDevices.getUserMedia = oldUser;
    check(source.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')), 'generated tracks were not released');
    check(source.contexts.every(context => context.state === 'closed'), 'generated audio context remained open');
  }
}

export async function runStartupFailures() {
  const NativeRecorder = MediaRecorder, results: { mode: string; error: string; endCalls: number; stopped: boolean }[] = [];
  for (const mode of ['codec', 'begin', 'constructor', 'partial-start', 'canceled'] as const) {
    const source = fixtures(), stream = source.video();
    let endCalls = 0, created = 0;
    const api: DesktopAPI = {
      ...window.easyshot,
      endRecordingCapture: async () => { endCalls++; return window.easyshot.endRecordingCapture(); },
      ...(mode === 'begin' ? { beginRecording: async () => ({ ok: false as const, error: 'Synthetic begin failure' }) } : {}),
    };
    window.MediaRecorder = new Proxy(NativeRecorder, {
      get(target, property) { return mode === 'codec' && property === 'isTypeSupported' ? () => false : Reflect.get(target, property); },
      construct(target, args) {
        if (mode === 'constructor') throw new Error('Synthetic constructor failure');
        const recorder = Reflect.construct(target, args) as MediaRecorder;
        if (mode === 'partial-start' && ++created === 2) recorder.start = () => { throw new Error('Synthetic start failure'); };
        return recorder;
      },
    });
    const session = new RecordingSession(api, () => {}, () => check(false, 'failed startup completed'), () => check(false, 'startup must reject its own promise'));
    let message = '';
    try {
      const project = mode === 'partial-start' ? { setup: { width: 320, height: 180, fps: 30 as const, effects: { camera: false, cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false } }, screen: stream, events: [] } : undefined;
      const started = await session.start(stream, project, () => mode === 'canceled');
      check(mode === 'canceled' && started === false, 'startup should not succeed');
    } catch (error) { message = error instanceof Error ? error.message : String(error); }
    finally { window.MediaRecorder = NativeRecorder; await source.dispose(); }
    check(endCalls === 1 && session.state === 'finished', `startup cleanup failed: ${mode}`);
    check(stream.getTracks().every(track => track.readyState === 'ended'), 'startup left tracks live');
    results.push({ mode, error: message, endCalls, stopped: true });
  }
  return results;
}

export async function runWriteFailure(closeFailure: boolean) {
  const source = fixtures(), stream = source.video();
  let appends = 0, persistedBytes = 0, failures = 0, failure: Error | undefined, id = '';
  const api: DesktopAPI = {
    ...window.easyshot,
    beginRecording: async () => { const result = await window.easyshot.beginRecording(); if (result.ok) id = result.value; return result; },
    appendRecording: async (id, bytes) => {
      // Chrome can split the EBML header into a one-byte first chunk. This
      // fixture tests preservation of an established file, so inject failure
      // only after actual complete header/payload bytes have been persisted.
      appends++;
      if (appends >= 2 && persistedBytes > 4) return { ok: false, error: 'Synthetic disk write failure' };
      const result = await window.easyshot.appendRecording(id, bytes);
      if (result.ok) persistedBytes += bytes.length;
      return result;
    },
    interruptRecording: async id => {
      const result = await window.easyshot.interruptRecording(id);
      if (closeFailure) throw new Error('Synthetic close failure');
      return result;
    },
  };
  const session = new RecordingSession(api, () => {}, () => check(false, 'failed write was published'), error => { failures++; failure = error; });
  try {
    await session.start(stream); await until(() => Boolean(failure));
    check(session.state === 'finished' && failures === 1, 'write failure did not settle exactly once');
    check(failure?.message.includes('Synthetic disk write failure'), 'original write failure was lost');
    if (closeFailure) check(failure?.message.includes('Synthetic close failure'), 'cleanup failure was lost');
    check(stream.getTracks().every(track => track.readyState === 'ended'), 'failed writer left media live');
    return { id, failures, persistedBytes, appends, error: failure!.message };
  } finally { await source.dispose(); }
}

export async function runAcquisitionFailures() {
  const results: string[] = [];
  for (const mode of ['system-missing', 'microphone-missing', 'camera-missing', 'camera-denied'] as const) {
    const source = fixtures(), desktop = source.video(), microphone = new MediaStream();
    const oldDisplay = navigator.mediaDevices.getDisplayMedia, oldUser = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getDisplayMedia = async () => desktop;
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.audio) return microphone;
      if (mode === 'camera-denied') throw new Error('Synthetic camera denial');
      return new MediaStream();
    };
    try {
      await acquireRecordingStream(mode === 'system-missing', mode === 'microphone-missing', mode.startsWith('camera'));
      check(false, `missing requested media silently accepted: ${mode}`);
    } catch (error) {
      check(desktop.getTracks().every(track => track.readyState === 'ended'), 'acquisition failure left desktop media live');
      results.push(error instanceof Error ? error.message : String(error));
    } finally {
      navigator.mediaDevices.getDisplayMedia = oldDisplay; navigator.mediaDevices.getUserMedia = oldUser; await source.dispose();
    }
  }
  return results;
}

export async function recordAudioDisconnect() {
  const source = fixtures(), desktop = source.video(), system = await source.tone(440), mic = await source.tone(880);
  desktop.addTrack(system.getAudioTracks()[0]);
  const oldDisplay = navigator.mediaDevices.getDisplayMedia, oldUser = navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getDisplayMedia = async () => desktop; navigator.mediaDevices.getUserMedia = async () => mic;
  let acquired: Awaited<ReturnType<typeof acquireRecordingStream>> | undefined, clip: RecordingClip | undefined, notices = 0;
  try {
    acquired = await acquireRecordingStream(true, true, false, 30, { audioEnded: () => { notices++; } });
    const session = new RecordingSession(window.easyshot, () => {}, value => { clip = value; }, error => { throw error; });
    await session.start(acquired.stream); await sleep(1300);
    // Simulate a hardware-ended event; never stop an actual input device.
    system.getAudioTracks()[0].dispatchEvent(new Event('ended'));
    mic.getAudioTracks()[0].dispatchEvent(new Event('ended'));
    await until(() => Boolean(clip));
    check(notices === 1 && session.state === 'finished', 'mixer input loss was not propagated exactly once');
    return { clip: clip!, notices };
  } finally {
    await acquired?.dispose(); await source.dispose();
    navigator.mediaDevices.getDisplayMedia = oldDisplay; navigator.mediaDevices.getUserMedia = oldUser;
  }
}

export async function recordStaticContent() {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
  const context = canvas.getContext('2d')!; context.fillStyle = '#cc7722'; context.fillRect(0, 0, 320, 180);
  const input = canvas.captureStream(0);
  const initial = setTimeout(() => {
    context.fillRect(0, 0, 320, 180);
    (input.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack).requestFrame();
  }, 50);
  let composed: Awaited<ReturnType<typeof composeRecording>> | undefined;
  try {
    composed = await composeRecording(input, undefined,
      { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false }, error => { throw error; });
    const session = new RecordingSession(window.easyshot, () => {}, () => {}, error => { throw error; });
    await session.start(composed.stream); await sleep(1600);
    return await session.stop();
  } finally { clearTimeout(initial); composed?.dispose(); input.getTracks().forEach(track => track.stop()); }
}

export async function recordHiddenLargeContent() {
  const source = fixtures(), input = source.video(false, 30, true);
  let composed: Awaited<ReturnType<typeof composeRecording>> | undefined;
  try {
    composed = await composeRecording(input, undefined,
      { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false }, error => { throw error; });
    const session = new RecordingSession(window.easyshot, () => {}, () => {}, error => { throw error; });
    // Give CPU-backed full-size canvas recording enough observation time;
    // the E2E also checks timestamps span the active clock, not just count.
    await session.start(composed.stream); await sleep(2800);
    return await session.stop();
  } finally { composed?.dispose(); await source.dispose(); }
}
