import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RecordingRenderer } from '../../electron/recording-render';
import type { RecordingProjectEvent, RecordingTimeline } from '../../src/shared/model';
import { setup, finish } from './annotation-fixture';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';

const exec = promisify(execFile), binary = ffmpeg, probe = ffprobe;
test('real encoded cursor uses its click hotspot, leaves no duplicate and preserves exact effect-off frames and AV duration', async () => {
  const { app, page, root: profile } = await setup(), root = await mkdtemp(join(tmpdir(), 'easyshot-cursor-render-'));
  try {
    const source = join(root, 'source.mp4'), output = join(root, 'smooth.mp4'), off = join(root, 'off.mp4'), legacyOff = join(root, 'legacy-off.mp4');
    await exec(binary, ['-v', 'error', '-loop', '1', '-i', resolve('tests/fixtures/smart-highlight.png'), '-i', resolve('tests/fixtures/conversion.webm'),
      '-map', '0:v', '-map', '1:a', '-t', '1', '-r', '30', '-c:v', h264Encoder, '-c:a', 'aac', '-pix_fmt', 'yuv420p', source]);
    const before = await readFile(source), video = { width: 600, height: 140, fps: 30 };
    const events: RecordingProjectEvent[] = Array.from({ length: 21 }, (_, i) => ({ at: i * 50, type: i === 10 ? 'click' : 'pointer', x: .2 + i * .03, y: i === 10 ? .7 : .8 + (i % 2 ? .03 : -.03) }));
    const timeline: RecordingTimeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
      cursor: { visible: true, clicks: false, size: 24, color: '#ffffff', smoothing: 120 } };
    const renderer = new RecordingRenderer(binary);
    await renderer.render({ source, video, events, timeline, cursorCapture: 'independent' }, output, 'mp4', () => {});
    const frame = async (file: string, at = .5) => page.evaluate(async ({ bytes, at }) => {
      const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' })), video = document.createElement('video');
      try {
        await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Decode failed')); video.src = url; });
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
        const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 140;
        const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
        return [...context.getImageData(0, 0, 600, 140).data];
      } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    }, { bytes: [...await readFile(file)], at });
    const pixels = await frame(output), base = await frame(source);
    const explicitArrow = join(root, 'explicit-arrow.mp4');
    await renderer.render({ source, video, events, timeline: { ...timeline, cursor: { ...timeline.cursor, shape: 'arrow' } }, cursorCapture: 'independent' }, explicitArrow, 'mp4', () => {});
    expect(await frame(explicitArrow), 'Explicit arrow preserves every default v5 arrow pixel').toEqual(pixels);
    const dark: number[][] = [];
    for (let y = 98; y < 125; y++) for (let x = 250; x < 350; x++) if (pixels[(y * 600 + x) * 4] < 100 && base[(y * 600 + x) * 4] > 200) dark.push([x, y]);
    expect(pixels[(104 * 600 + 300) * 4], `Click-time arrow uses its true tip at 300,98; observed dark range ${JSON.stringify(dark.length ? [dark[0], dark.at(-1), Math.min(...dark.map(p => p[0])), Math.max(...dark.map(p => p[0]))] : [])}`).toBeLessThan(100);
    for (const [x, y] of [[120, 104], [480, 104], [330, 104]]) expect(Math.abs(pixels[(y * 600 + x) * 4] - base[(y * 600 + x) * 4]), 'No old or duplicated cursor').toBeLessThan(8);
    const unsmoothed = join(root, 'unsmoothed.mp4');
    await renderer.render({ source, video, events, timeline: { ...timeline, cursor: { ...timeline.cursor, smoothing: 0 } }, cursorCapture: 'independent' }, unsmoothed, 'mp4', () => {});
    const baseline = join(root, 'baseline.mp4'), { smoothing: _, ...originalCursor } = timeline.cursor;
    await renderer.render({ source, video, events, timeline: { ...timeline, cursor: originalCursor }, cursorCapture: 'independent' }, baseline, 'mp4', () => {});
    const zeroPixels = await frame(unsmoothed), baselinePixels = await frame(baseline);
    expect(zeroPixels.findIndex((value, i) => value !== baselinePixels[i]), 'Smoothing 0 exactly preserves all 84000 independent baseline pixels').toBe(-1);
    const smoothAt = await frame(output, .2), rawAt = await frame(unsmoothed, .2);
    const top = (rgba: number[]) => {
      for (let y = 100; y < 135; y++) for (let x = 190; x <= 206; x++) if (rgba[(y * 600 + x) * 4] < 80) return y;
      throw new Error('Decoded arrow missing');
    };
    expect(top(smoothAt) - top(rawAt), 'Smoothing changes the actual encoded noisy trajectory, not only metadata').toBeGreaterThanOrEqual(2);
    const zoomed = join(root, 'zoomed.mp4');
    await renderer.render({ source, video, events, timeline: { ...timeline, composition: { enabled: false, aspect: 'native', width: 600,
      frame: { background: 'transparent', color: '#ffffff', colorEnd: '#ffffff', padding: 0, radius: 0, shadow: 'none' },
      zooms: [{ start: 0, end: 1000, scale: 2, transition: 0, x: .5, y: .7, follow: false }] } }, cursorCapture: 'independent' }, zoomed, 'mp4', () => {});
    expect((await frame(zoomed))[(76 * 600 + 300) * 4], 'Zoomed arrow keeps its transformed click hotspot').toBeLessThan(100);
    for (const shape of ['dot', 'crosshair'] as const) {
      const centered = join(root, `${shape}-zoomed.mp4`);
      await renderer.render({ source, video, events, timeline: { ...timeline, cursor: { ...timeline.cursor, shape },
        composition: { enabled: false, aspect: 'native', width: 600,
          frame: { background: 'transparent', color: '#ffffff', colorEnd: '#ffffff', padding: 0, radius: 0, shadow: 'none' },
          zooms: [{ start: 0, end: 1000, scale: 2, transition: 0, x: .5, y: .7, follow: false }] } }, cursorCapture: 'independent' }, centered, 'mp4', () => {});
      const decoded = await frame(centered);
      expect(decoded[(59 * 600 + 300) * 4], `${shape} outline is centered on the zoomed click at 300,70`).toBeLessThan(100);
      expect(decoded[(76 * 600 + 300) * 4], `${shape} replaces rather than duplicates the old arrow`).toBeGreaterThan(180);
      const edges = join(root, `${shape}-reversed-edges.mp4`);
      await renderer.render({ source, video, events: [{ at: 0, type: 'pointer', x: 0, y: 0 },
        { at: 500, type: 'click', x: 1, y: 1 }, { at: 750, type: 'pointer-leave' }],
        timeline: { ...timeline, segments: [{ start: 500, end: 1000 }, { start: 0, end: 500 }],
          cursor: { ...timeline.cursor, shape, color: '#40c080' } }, cursorCapture: 'independent' }, edges, 'mp4', () => {});
      const rightEdge = await frame(edges, .05), afterLeave = await frame(edges, .3), leftEdge = await frame(edges, .55);
      expect(rightEdge[(138 * 600 + 598) * 4], `${shape} retains its edge click past the reversed adjacent cut boundary`).toBeLessThan(110);
      expect(rightEdge[(138 * 600 + 598) * 4 + 1]).toBeGreaterThan(150);
      expect(afterLeave[(138 * 600 + 598) * 4], `${shape} disappears on pointer leave`).toBeGreaterThan(200);
      expect(leftEdge[0], `${shape} clips its actual hotspot naturally at 0,0`).toBeLessThan(110);
      expect(leftEdge[1], `${shape} retains its colored center at 0,0`).toBeGreaterThan(150);
    }
    const gif = join(root, 'smooth.gif');
    await renderer.render({ source, video, events, timeline, cursorCapture: 'independent' }, gif, 'gif', () => {});
    const gifInfo = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-count_frames', '-of', 'json', gif])).stdout);
    expect(gifInfo.streams[0].nb_read_frames).toBe('12');
    const disabled = { ...timeline, cursor: { ...timeline.cursor, visible: false, smoothing: 0 } };
    await renderer.render({ source, video, events, timeline: disabled, cursorCapture: 'independent' }, off, 'mp4', () => {});
    await renderer.render({ source, video, events, timeline: { ...disabled, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } } }, legacyOff, 'mp4', () => {});
    const offPixels = await frame(off), legacyPixels = await frame(legacyOff);
    expect(offPixels.findIndex((value, i) => value !== legacyPixels[i]), 'Effect-off output matches all 84000 decoded pixels').toBe(-1);
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
    expect(result.streams[0].nb_read_frames).toBe('30');
    const audio = result.streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio');
    expect(audio.codec_name).toBe('aac');
    expect(Math.abs(Number(audio.duration) - Number(result.streams[0].duration))).toBeLessThan(.08);
    expect(Math.abs(Number(result.format.duration) - 1)).toBeLessThan(.08);
    expect((await readFile(source)).equals(before)).toBe(true);
  } finally { await finish(app, profile); await rm(root, { recursive: true, force: true }); }
});
