import { composeRecording } from '../src/recording-compositor';
import { RecordingSession } from '../src/recorder';
import type { RecordingProjectEvent } from '../src/shared/model';

const results: string[] = [];
function check(value: unknown, message: string) { if (!value) throw new Error(message); }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function run() {
  const source = document.createElement('canvas'); source.width = 320; source.height = 180;
  const c = source.getContext('2d')!;
  const draw = () => { c.fillStyle = '#147e72'; c.fillRect(0, 0, 320, 180); };
  draw(); const timer = setInterval(draw, 30), stream = source.captureStream(30);
  const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
  let composition: Awaited<ReturnType<typeof composeRecording>> | undefined;
  let zoomComposition: Awaited<ReturnType<typeof composeRecording>> | undefined;
  const videos: HTMLVideoElement[] = [];
  try {
    composition = await composeRecording(stream, undefined, effects, error => { throw error; }, { fps: 30 }, undefined, true, true);
    const bounds = { x: -400, y: 100, width: 400, height: 300 };
    const mapped = composition.push({ type: 'pointer', x: -200, y: 250, bounds }, 0);
    check(mapped?.type === 'pointer' && mapped.x === .5 && mapped.y === .5, 'Independent mode retains positions even when click/zoom effects are off');
    check(composition.push({ type: 'click', x: -200, y: 250, bounds }, 10)?.type === 'click', 'Clicks remain path anchors with click effects off');
    check(composition.push({ type: 'pointer', x: -500, y: 250, bounds }, 20)?.type === 'pointer-leave', 'Outside negative-origin positions are not retained');
    composition.push({ type: 'pointer', x: -200, y: 250, bounds }, 30);
    results.push('independent normalized positions/clicks/leaves without enabling extra effects');
    const attach = async (stream: MediaStream) => {
      const video = document.createElement('video'); videos.push(video); video.muted = true; video.srcObject = stream;
      await video.play(); return video;
    };
    const master = await attach(composition.stream), raw = await attach(composition.rawStream!);
    const sample = (video: HTMLVideoElement, x: number, y: number) => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0); return [...context.getImageData(x, y, 1, 1).data];
    };
    await wait(150);
    check(sample(master, 160, 96)[1] < 80 && sample(master, 162, 96)[1] > 220, 'Master contains a real outlined arrow at the pointer hotspot');
    check(Math.abs(sample(raw, 160, 96)[1] - 126) < 3, 'Editable raw track has no arrow or system cursor');
    results.push('actual Canvas-stream master arrow and untouched raw pixels');
    composition.push({ type: 'pointer', x: -500, y: 250, bounds }, 40); await wait(150);
    check(Math.abs(sample(master, 160, 96)[1] - 126) < 3, 'Master removes the arrow when leaving the capture');
    results.push('leaving the capture removes the master cursor');
    zoomComposition = await composeRecording(stream, undefined, { ...effects, zoom: true }, error => { throw error; }, { fps: 30 }, undefined, false, true);
    const zoomed = await attach(zoomComposition.stream);
    zoomComposition.push({ type: 'pointer', x: -200, y: 250, bounds }, 0);
    zoomComposition.push({ type: 'zoom' }, 0);
    await wait(350);
    check(sample(zoomed, 160, 96)[1] < 80 && Math.abs(sample(zoomed, 160, 120)[1] - 126) < 3, 'Independent arrow remains 24 output pixels during zoom');
    results.push('live zoom preserves fixed arrow size and transformed hotspot');
    zoomComposition.push({ type: 'pointer', x: 0, y: 250, bounds }, 40);
    await wait(600);
    check(sample(zoomed, 318, 96)[1] < 80, 'Source-edge hotspot clamps before zoom projection, matching export');
    results.push('right-edge zoom projection matches the exported arrow convention');
    Object.defineProperty(window, 'easyshot', { configurable: true, value: {
      beginRecordingProject: async () => ({ ok: true, value: '00000000-0000-4000-8000-000000000000' }),
      appendRecordingAsset: async () => ({ ok: true, value: { limitReached: false } }),
      endRecordingCapture: async () => ({ ok: true, value: undefined }),
      finishRecordingProject: async () => ({ ok: true, value: { id: 'cursor', bytes: 10, durationMs: 100, createdAt: '2026-10-19T00:00:00.000Z' } }),
    } });
    const events: RecordingProjectEvent[] = [{ at: 0, type: 'pointer', x: .5, y: .5 }];
    const session = new RecordingSession(window.easyshot, () => {}, () => {}, error => { throw error; });
    await session.start(composition.stream, { setup: { width: 320, height: 180, fps: 30, effects, cursorCapture: 'independent' }, screen: composition.rawStream!, events });
    await wait(80); session.pause();
    check(events.some(event => event.type === 'pointer-leave'), 'Pauses explicitly break cursor smoothing across the compressed source clock');
    session.resume(); await wait(40); await session.stop();
    results.push('real MediaRecorder pause boundary retained without counting paused duration');
  } finally {
    zoomComposition?.dispose(); composition?.dispose(); clearInterval(timer); videos.forEach(video => { video.pause(); video.srcObject = null; });
    stream.getTracks().forEach(track => track.stop());
  }
  document.body.textContent = JSON.stringify({ passed: results.length, results });
}
run().catch(error => { document.body.textContent = JSON.stringify({ error: String(error), results }); });
