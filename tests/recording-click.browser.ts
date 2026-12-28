import { composeRecording } from '../src/recording-compositor';
import type { RecordingClickAppearance } from '../src/shared/model';

export async function run() {
  const source = document.createElement('canvas'); source.width = 320; source.height = 180;
  const context = source.getContext('2d')!; context.fillStyle = '#182028'; context.fillRect(0, 0, 320, 180);
  const stream = source.captureStream(30), originalNow = performance.now.bind(performance);
  let time = 1000;
  performance.now = () => time;
  const results: string[] = [];
  const check = (value: unknown, label: string) => { if (!value) throw new Error(label); };
  try {
    for (const shape of ['outline', 'filled'] as const) for (const animation of ['static', 'expand-fade'] as const) {
      const clickAppearance: RecordingClickAppearance = { color: '#40c080', diameter: 32, shape, animation };
      const composed = await composeRecording(stream, undefined, { camera: false, cameraCorner: 'right', clicks: true, shortcuts: false, zoom: false, clickAppearance },
        error => { throw error; }, { fps: 30 }, undefined, true);
      const video = document.createElement('video'); video.muted = true; video.srcObject = composed.stream;
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const c = canvas.getContext('2d')!;
      const sample = async (x: number, y: number) => {
        for (let frame = 0; frame < 3; frame++) await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
        c.drawImage(video, 0, 0); return [...c.getImageData(x, y, 1, 1).data];
      };
      try {
        await video.play();
        const bounds = { x: -320, y: 90, width: 640, height: 360 };
        composed.push({ type: 'click', x: -160, y: 270, bounds }, 100);
        const center = await sample(80, 90), ring = await sample(95, 90);
        check(shape === 'filled' ? center[1] > 180 : center[1] < 40, `${shape} has its own center fill`);
        check(ring[1] > 180 && ring[0] < 80, 'Live color and diameter are independent of the cursor');
        composed.push({ type: 'click', x: 160, y: 270, bounds }, 110);
        check((await sample(95, 90))[1] < 40, 'Only the latest click remains');
        check((await sample(255, 90))[1] > 180, 'The latest click has the exact mapped hotspot');
        time += 325;
        const expanded = await sample(262, 90);
        check(animation === 'static' ? expanded[1] < 40 : expanded[1] > 95 && expanded[1] < 140, `Live ${shape}/${animation} animation sample: ${expanded}`);
        composed.clearEffects();
        check((await sample(255, 90))[1] < 40, 'Pause reset removes an active live click immediately');
        composed.push({ type: 'click', x: 160, y: 270, bounds }, 200);
        time += 650;
        check((await sample(255, 90))[1] < 40, 'Click pixels expire at exactly 650 ms');
        results.push(`${shape}/${animation}`);
      } finally {
        video.pause(); video.srcObject = null; composed.dispose();
      }
    }
    const frames: Uint8ClampedArray[] = [];
    for (const clickAppearance of [undefined, { color: '#40c080', diameter: 128, shape: 'filled', animation: 'expand-fade' } as const]) {
      const composed = await composeRecording(stream, undefined, { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false, clickAppearance },
        error => { throw error; });
      const video = document.createElement('video'); video.muted = true; video.srcObject = composed.stream;
      try {
        await video.play();
        composed.push({ type: 'click', x: 160, y: 90, bounds: { x: 0, y: 0, width: 320, height: 180 } });
        for (let i = 0; i < 3; i++) await new Promise<void>(resolve => video.requestVideoFrameCallback(() => resolve()));
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
        const c = canvas.getContext('2d')!; c.drawImage(video, 0, 0); frames.push(c.getImageData(0, 0, 320, 180).data);
      } finally { video.pause(); video.srcObject = null; composed.dispose(); }
    }
    check(frames[0].every((value, i) => value === frames[1][i]), 'All live effect-off RGBA pixels remain exact');
    return results;
  } finally { performance.now = originalNow; stream.getTracks().forEach(track => track.stop()); }
}
