import { composeRecording } from '../src/recording-compositor';
import { RecordingSession } from '../src/recorder';
import type { RecordingCameraShape, RecordingProjectEvent, RecordingQuality, RecordingShortcutAppearance } from '../src/shared/model';

function check(value: unknown, label: string) { if (!value) throw new Error(label); }
function source(width = 640, height = 360, color = '#182028') {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!; context.fillStyle = color; context.fillRect(0, 0, width, height);
  const stream = canvas.captureStream(30), timer = setInterval(() => context.drawImage(canvas, 0, 0), 1000 / 30);
  return { canvas, context, stream, dispose: () => { clearInterval(timer); stream.getTracks().forEach(track => track.stop()); } };
}
async function attach(stream: MediaStream) {
  const video = document.createElement('video'); video.muted = true; video.srcObject = stream; await video.play();
  return video;
}
async function pixels(video: HTMLVideoElement) {
  for (let i = 0; i < 3; i++) await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
  const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  const c = canvas.getContext('2d')!; c.drawImage(video, 0, 0); return c.getImageData(0, 0, canvas.width, canvas.height).data;
}
export async function runShortcuts() {
  const raw = source(), originalNow = performance.now.bind(performance); let time = 1000;
  performance.now = () => time;
  const results: string[] = [];
  try {
    for (const position of ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const) for (const theme of ['dark', 'light'] as const) {
      const shortcutAppearance: RecordingShortcutAppearance = { position, theme, size: 24 };
      const composed = await composeRecording(raw.stream, undefined, { camera: false, cameraCorner: 'right', clicks: false, shortcuts: true, zoom: false, shortcutAppearance }, error => { throw error; });
      const video = await attach(composed.stream);
      try {
        const before = await pixels(video);
        composed.push({ type: 'shortcut', label: 'Cmd+S' }, 100);
        const after = await pixels(video);
        const changed: number[][] = [];
        for (let y = 0; y < 360; y++) for (let x = 0; x < 640; x++) {
          const at = (y * 640 + x) * 4;
          if ([0, 1, 2].some(channel => Math.abs(after[at + channel] - before[at + channel]) > 5)) changed.push([x, y]);
        }
        check(changed.length > 200, 'A real shortcut badge must be drawn');
        const left = Math.min(...changed.map(point => point[0])), right = Math.max(...changed.map(point => point[0]));
        const top = Math.min(...changed.map(point => point[1])), bottom = Math.max(...changed.map(point => point[1]));
        if (position.endsWith('left')) check(Math.abs(left - 13) <= 1, `Left anchor ${left}`);
        if (position.endsWith('right')) check(Math.abs(right - 626) <= 1, `Right anchor ${right}`);
        if (position.endsWith('center')) check(Math.abs((left + right) / 2 - 319.5) <= 1, 'Centered anchor');
        check(position.startsWith('top') ? top <= 14 && bottom <= 57 : top >= 303 && bottom >= 345, `Vertical anchor ${top},${bottom}`);
        const bg = after[((top + 8) * 640 + left + 8) * 4 + 1];
        check(theme === 'light' ? bg > 210 : bg < 80, 'Independent light/dark background');
        composed.clearEffects();
        check((await pixels(video)).every((value, i) => value === before[i]), 'Pause removes every styled shortcut pixel');
        composed.push({ type: 'shortcut', label: 'Alt+Tab' }, 200);
        time += 1600;
        check((await pixels(video)).every((value, i) => value === before[i]), 'Shortcut expires at the half-open 1600ms boundary');
        results.push(`${position}/${theme}`);
      } finally { video.pause(); video.srcObject = null; composed.dispose(); }
    }
    return results;
  } finally { performance.now = originalNow; raw.dispose(); }
}
export async function runCamera() {
  const raw = source(), camera = source(160, 90, '#00ff00');
  camera.context.fillStyle = '#ff0000'; camera.context.fillRect(60, 25, 40, 40);
  const results: RecordingCameraShape[] = [];
  try {
    for (const cameraShape of ['rectangle', 'rounded', 'circle'] as const) {
      const composed = await composeRecording(raw.stream, camera.stream, { camera: true, cameraCorner: 'left', clicks: false, shortcuts: false, zoom: false, cameraShape }, error => { throw error; });
      const video = await attach(composed.stream);
      try {
        const image = await pixels(video), y = cameraShape === 'circle' ? 232 : 264, size = cameraShape === 'circle' ? 115 : 147;
        const pixel = (x: number, y: number) => [...image.slice((y * 640 + x) * 4, (y * 640 + x + 1) * 4)];
        const corner = pixel(14, y + 1), center = pixel(13 + Math.floor(size / 2), y + (cameraShape === 'circle' ? 57 : 41));
        check(cameraShape === 'rectangle' ? corner[1] > 220 : corner[1] < 45, `${cameraShape} camera corner ${corner}`);
        check(center[0] > 220 && center[1] < 30, `${cameraShape} preserves centered source pixels without stretching: ${center}`);
        results.push(cameraShape);
      } finally { video.pause(); video.srcObject = null; composed.dispose(); }
    }
    return results;
  } finally { raw.dispose(); camera.dispose(); }
}
export async function runQuality() {
  const NativeRecorder = MediaRecorder, observed: number[] = [], result: number[] = [];
  window.MediaRecorder = new Proxy(NativeRecorder, { construct(target, args) {
    const recorder = Reflect.construct(target, args) as MediaRecorder; observed.push(recorder.videoBitsPerSecond); return recorder;
  } });
  try {
    for (const quality of ['low', 'standard', 'high'] as const) {
      const raw = source(), video = await attach(raw.stream), session = new RecordingSession(window.easyshot, () => {}, () => {}, error => { throw error; });
      await session.start(raw.stream, undefined, undefined, quality);
      await pixels(video);
      // MediaRecorder slices at 1000 ms (src/recorder.ts:112); Windows emits no chunk before the first
      // slice, so a stop inside it would be refused for having no WebM header. Record past one slice.
      await new Promise(resolve => setTimeout(resolve, 1200));
      const clip = await session.stop();
      const removed = await window.easyshot.deleteRecording(clip.id); if (!removed.ok) throw new Error(removed.error);
      video.pause(); video.srcObject = null; raw.dispose(); result.push(observed.at(-1)!);
      check(observed.at(-1) === ({ low: 2_000_000, standard: 6_000_000, high: 12_000_000 })[quality], `${quality} must configure the actual native encoder bitrate; observed ${observed.at(-1)}`);
    }
    const raw = source(), video = await attach(raw.stream), events: RecordingProjectEvent[] = [];
    const session = new RecordingSession(window.easyshot, () => {}, () => {}, error => { throw error; });
    await session.start(raw.stream, { setup: { width: 640, height: 360, fps: 30, quality: 'high',
      effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: true, zoom: false,
        shortcutAppearance: { position: 'bottom-center', theme: 'dark', size: 24 } } }, screen: raw.stream, events }, undefined, 'low');
    await pixels(video);
    await new Promise(resolve => setTimeout(resolve, 1200));
    session.pause();
    check(events.length === 1 && events[0].type === 'pause', 'Styled shortcut recording persists a distinct pause fence without collecting pointer data');
    session.resume(); await pixels(video);
    await new Promise(resolve => setTimeout(resolve, 1200));
    const clip = await session.stop();
    const project = await window.easyshot.recordingProject(clip.id); if (!project.ok) throw new Error(project.error);
    check(project.value?.video.quality === 'low', 'Saved recording quality must describe the actual encoder override, not the stale setup');
    const removed = await window.easyshot.deleteRecording(clip.id); if (!removed.ok) throw new Error(removed.error);
    video.pause(); video.srcObject = null; raw.dispose();
    return result;
  } finally { window.MediaRecorder = NativeRecorder; }
}
