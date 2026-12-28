import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
export async function seedTimelineRecording(page: Page, options: { pauseAudio?: boolean; audio?: boolean; camera?: boolean; events?: boolean; spatial?: boolean } = { audio: true, camera: true, events: true }) {
  const clip = await page.evaluate(async options => {
    const raw = document.createElement('canvas'), master = document.createElement('canvas'), camera = document.createElement('canvas');
    raw.width = master.width = 320;raw.height = master.height = 180;camera.width = 80;camera.height = 60;
    const c = raw.getContext('2d')!, m = master.getContext('2d')!, face = camera.getContext('2d')!;
    const context = options.audio ? new AudioContext() : undefined;
    const output = context?.createMediaStreamDestination();
    let oscillator: OscillatorNode | undefined, began = 0;
    if (context && output) {
      oscillator = context.createOscillator();const gain = context.createGain();
      gain.gain.value = 0.2;
      if (options.pauseAudio) {
        gain.gain.setValueAtTime(0, context.currentTime + .45);
        gain.gain.setValueAtTime(.2, context.currentTime + 1.65);
      }
      oscillator.connect(gain).connect(output);oscillator.start();await context.resume();
    }
    began = context?.currentTime ?? performance.now() / 1000;
    const elapsed = () => (context?.currentTime ?? performance.now() / 1000) - began;
    // Colour follows the encoded frame count, not the wall clock: MediaRecorder start-up latency pushes the
    // first captured frame away from PTS zero on Windows, which would stretch red to ~1.05 s of a 2 s cut.
    // At 30 fps, frames 0–23 stay red, 24–47 green and the rest blue regardless of when capture begins.
    let frame = 0;
    const draw = () => {
      const time = frame++ / 30;c.fillStyle = time < 0.8 ? '#ff0000' : time < 1.6 ? '#00ff00' : '#0000ff';c.fillRect(0, 0, 320, 180);
      c.fillStyle = `rgb(${Math.floor(time * 30) % 100},30,30)`;c.fillRect(0, 0, 5, 5);
      if (options.spatial) { c.fillStyle = '#202020';c.fillRect(0, 0, 320, 180);c.fillStyle = '#ffffff';c.fillRect(60, 40, 40, 40); }
      face.fillStyle = '#00ffff';face.fillRect(0, 0, 80, 60);
      m.drawImage(raw, 0, 0);
      if (options.camera) m.drawImage(camera, 250, 120, 60, 45);
      m.fillStyle = '#ffffff';m.fillRect(15, 15, 10, 10);
    };
    draw();const timer = setInterval(draw, 1000 / 30);
    const audio = output?.stream.getAudioTracks() ?? [];
    const inputs = [
      { role: 'master' as const, stream: new MediaStream([...master.captureStream(30).getVideoTracks(), ...audio]) },
      { role: 'screen' as const, stream: new MediaStream([...raw.captureStream(30).getVideoTracks(), ...audio]) },
      ...(options.camera ? [{ role: 'camera' as const, stream: camera.captureStream(30) }] : []),
    ];
    const encoders = inputs.map(input => {
      const recorder = new MediaRecorder(input.stream, { mimeType: 'video/webm;codecs=vp9,opus' }), chunks: Blob[] = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      return { ...input, recorder, chunks, stopped };
    });
    for (const encoder of encoders) encoder.recorder.start(200);
    // Anchor the tone schedule to the recorders too, so 440 Hz gives way at 0.8 s of the captured stream
    // rather than however long Windows spent starting three VP9 encoders.
    began = context?.currentTime ?? performance.now() / 1000;
    if (oscillator) {
      oscillator.frequency.cancelScheduledValues(0);
      oscillator.frequency.setValueAtTime(440, began);
      oscillator.frequency.setValueAtTime(880, began + 0.8);
      oscillator.frequency.setValueAtTime(1320, began + 1.6);
    }
    while (elapsed() < 2.6) await new Promise(resolve => setTimeout(resolve, 20));
    const duration = Math.round(elapsed() * 1000);
    encoders.forEach(encoder => encoder.recorder.stop());await Promise.all(encoders.map(encoder => encoder.stopped));
    clearInterval(timer);inputs.forEach(input => input.stream.getTracks().forEach(track => track.stop()));await context?.close();
    const begin = await window.easyshot.beginRecordingProject({ width: 320, height: 180, fps: 30, effects: { camera: options.camera === true, cameraCorner: 'right', clicks: options.events === true, shortcuts: false, zoom: false } });
    if (!begin.ok) throw new Error(begin.error);
    for (const encoder of encoders) {
      const bytes = new Uint8Array(await new Blob(encoder.chunks).arrayBuffer());
      const result = await window.easyshot.appendRecordingAsset(begin.value, encoder.role, bytes);if (!result.ok) throw new Error(result.error);
    }
    const result = await window.easyshot.finishRecordingProject(begin.value, duration, options.events ? [
      { at: 100, type: 'pointer', x: 0.25, y: 0.5 }, { at: 300, type: 'click', x: 0.25, y: 0.5 },
      { at: 1000, type: 'pointer', x: 0.75, y: 0.5 }, { at: 1800, type: 'click', x: 0.75, y: 0.5 }, { at: 2200, type: 'pointer-leave' },
    ] : []);
    if (!result.ok) throw new Error(result.error);return result.value;
  }, options);
  return clip;
}

export async function decodedRecordingPixels(page: Page, file: string, at: number, points: number[][]) {
  return page.evaluate(async ({ bytes, at, points }) => {
    const video = document.createElement('video'), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' }));
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve();video.onerror = () => reject(new Error('Cannot decode exported video'));video.src = url; });
      if (at > 0) await new Promise<void>(resolve => { video.onseeked = () => resolve();video.currentTime = at; });
      const canvas = document.createElement('canvas');canvas.width = video.videoWidth;canvas.height = video.videoHeight;
      const context = canvas.getContext('2d')!;context.drawImage(video, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
    } finally { video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url); }
  }, { bytes: [...await readFile(file)], at, points });
}

export async function recordingToneAmplitudes(page: Page, file: string, samples: { at: number; frequency: number }[]) {
  return page.evaluate(async ({ bytes, samples }) => {
    const context = new OfflineAudioContext(1, 48000, 48000);
    const audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer), data = audio.getChannelData(0);
    return samples.map(sample => {
      // Chromium trims the final partial AAC frame (a 2 s track decodes to 95928 of 96000 samples), so a
      // window that ends on the nominal duration would read past the buffer as NaN. Measure what exists.
      const count = Math.min(Math.floor(audio.sampleRate * 0.2), data.length - Math.floor(sample.at * audio.sampleRate));
      if (count <= 0) throw new Error('Audio sample starts beyond the decoded track');
      const start = Math.floor(sample.at * audio.sampleRate);let re = 0, im = 0;
      for (let i = 0; i < count; i++) { const angle = 2 * Math.PI * sample.frequency * i / audio.sampleRate;re += data[start + i] * Math.cos(angle);im += data[start + i] * Math.sin(angle); }
      return 2 * Math.hypot(re, im) / count;
    });
  }, { bytes: [...await readFile(file)], samples });
}

/**
 * Tone energy across a ±10 Hz band of orthogonal 5 Hz bins (0.2 s makes neighbouring bins
 * independent). The Windows capture path mixes system and microphone through an AudioContext;
 * drift compensation between those devices occasionally slips a tone's phase inside one
 * window, which cancels a single-bin projection while the tone keeps its full amplitude.
 */
export async function recordingToneBandAmplitudes(page: Page, file: string, samples: { at: number; frequency: number }[]) {
  return page.evaluate(async ({ bytes, samples }) => {
    const context = new OfflineAudioContext(1, 48000, 48000);
    const audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer), data = audio.getChannelData(0);
    return samples.map(sample => {
      const count = Math.min(Math.floor(audio.sampleRate * 0.2), data.length - Math.floor(sample.at * audio.sampleRate));
      if (count <= 0) throw new Error('Audio sample starts beyond the decoded track');
      const start = Math.floor(sample.at * audio.sampleRate);
      let energy = 0;
      for (let offset = -10; offset <= 10; offset += 5) {
        let re = 0, im = 0;
        for (let i = 0; i < count; i++) {
          const angle = 2 * Math.PI * (sample.frequency + offset) * i / audio.sampleRate;
          re += data[start + i] * Math.cos(angle);im += data[start + i] * Math.sin(angle);
        }
        energy += (2 * Math.hypot(re, im) / count) ** 2;
      }
      return Math.sqrt(energy);
    });
  }, { bytes: [...await readFile(file)], samples });
}

/** Broadband RMS over a 0.2 s window, for speech that carries no single test tone. */
export async function recordingLoudness(page: Page, file: string, times: number[]) {
  return page.evaluate(async ({ bytes, times }) => {
    const context = new OfflineAudioContext(1, 48000, 48000);
    const audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer), data = audio.getChannelData(0);
    return times.map(at => {
      const count = Math.floor(audio.sampleRate * 0.2), start = Math.floor(at * audio.sampleRate);let sum = 0;
      for (let i = 0; i < count; i++) sum += data[start + i] * data[start + i];
      return Math.sqrt(sum / count);
    });
  }, { bytes: [...await readFile(file)], times });
}
