import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickSource, setDevice, openRecordBar, startRecording, stopRecording } from './recorder-fixture';

type AudioFixtureWindow = Window & { audioFixtureClocks: AudioContext[] };

test('mixed recording retains independent system and microphone tones at balanced gains', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mixed-audio-'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  try {
    const page = await app.firstWindow();
    // The bar resolves its own target, so the display and its source have to match one another the way a
    // real desktop's do. Only the acquisition boundary stays stubbed: the mixer, not the OS tap, is under test.
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
      canvas.getContext('2d')!.fillRect(0, 0, 320, 200); return canvas.toDataURL();
    });
    await app.evaluate(({ app, desktopCapturer, ipcMain, nativeImage, screen, systemPreferences }, png) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      systemPreferences.askForMediaAccess = async () => true;
      const display = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...display, id: 1, bounds: { x: 0, y: 0, width: 320, height: 200 }, workArea: { x: 0, y: 0, width: 320, height: 200 }, size: { width: 320, height: 200 }, scaleFactor: 1 }];
      desktopCapturer.getSources = async () => [{ id: 'screen:mix:0', name: 'Mix fixture', display_id: '1', appIcon: null, thumbnail: nativeImage.createFromDataURL(png) }];
      // macOS gates system audio behind packaging, so the run declares itself packaged to reach one rule on
      // both hosts; Windows reports system audio available from an unpackaged build already.
      Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
      ipcMain.removeHandler('easyshot:audio-capabilities');
      ipcMain.handle('easyshot:audio-capabilities', () => ({ ok: true, value: { systemAudio: true, reason: 'Synthetic acquisition boundary' } }));
    }, png);
    await page.evaluate(async () => {
      const clocks: AudioContext[] = [];
      (window as AudioFixtureWindow).audioFixtureClocks = clocks;
      const tone = async (frequency: number) => {
        const context = new AudioContext();
        clocks.push(context);
        const oscillator = context.createOscillator(), gain = context.createGain(), output = context.createMediaStreamDestination();
        oscillator.frequency.value = frequency; gain.gain.value = 0.2;
        oscillator.connect(gain).connect(output); oscillator.start(); await context.resume();
        return output.stream;
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
        canvas.getContext('2d')!.fillRect(0, 0, 320, 200);
        return new MediaStream([...canvas.captureStream(12).getVideoTracks(), ...(await tone(440)).getAudioTracks()]);
      };
      navigator.mediaDevices.getUserMedia = async () => tone(880);
      const current = await window.easyshot.recordingPreferences();
      if (!current.ok) throw new Error(current.error);
      const saved = await window.easyshot.setRecordingPreferences({ ...current.value, countdownSeconds: 0 });
      if (!saved.ok) throw new Error(saved.error);
    });
    const bar = await openRecordBar(app, page);
    await pickSource(bar, 'Mix fixture');
    await setDevice(bar, '系统音频', true);
    await setDevice(bar, '麦克风', true);
    const controls = await startRecording(app, bar);
    const start = await page.evaluate(() => (window as AudioFixtureWindow).audioFixtureClocks.map(context => context.currentTime));
    expect(start).toHaveLength(2);
    await expect.poll(() => page.evaluate(start => Math.min(...(window as AudioFixtureWindow).audioFixtureClocks.map((context, index) => context.currentTime - start[index])), start)).toBeGreaterThanOrEqual(1.8);
    await stopRecording(app, page, controls);
    const clip = await page.evaluate(async () => {
      const list = await window.easyshot.recordings(); if (!list.ok) throw new Error(list.error); return list.value[0];
    });
    const bytes = await readFile(join(root, 'recordings', `${clip.id}.webm`));
    const levels = await page.evaluate(async bytes => {
      const context = new OfflineAudioContext(1, 48000, 48000);
      const audio = await context.decodeAudioData(Uint8Array.from(bytes).buffer);
      const samples = audio.getChannelData(0);
      const segment = samples.subarray(Math.round(audio.sampleRate * 0.4), Math.round(audio.sampleRate * 1.4));
      function amplitude(frequency: number) {
        let real = 0, imaginary = 0;
        for (let i = 0; i < segment.length; i++) {
          const phase = 2 * Math.PI * frequency * i / audio.sampleRate;
          real += segment[i] * Math.cos(phase); imaginary += segment[i] * Math.sin(phase);
        }
        return 2 * Math.hypot(real, imaginary) / segment.length;
      }
      return { system: amplitude(440), microphone: amplitude(880), peak: Math.max(...segment.map(Math.abs)), decodedSeconds:samples.length/audio.sampleRate, measuredSamples:segment.length };
    }, [...bytes]);
    expect(levels.measuredSamples,`Decoded ${levels.decodedSeconds} seconds of mixer audio`).toBeGreaterThan(40000);
    expect(levels.system).toBeGreaterThan(0.07);
    expect(levels.system).toBeLessThan(0.13);
    expect(levels.microphone).toBeGreaterThan(0.07);
    expect(levels.microphone).toBeLessThan(0.13);
    expect(levels.peak).toBeLessThan(0.3);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
