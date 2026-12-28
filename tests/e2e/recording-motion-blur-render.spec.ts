import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RecordingRenderer } from '../../electron/recording-render';
import type { RecordingTimeline } from '../../src/shared/model';
import { setup, finish } from './annotation-fixture';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';

const exec = promisify(execFile), binary = ffmpeg, probe = ffprobe;
test('decoded temporal blur has measurable strength, static preservation, exact off pixels and no cross-cut history or AV lag', async () => {
  const { app, page, root: profile } = await setup(), root = await mkdtemp(join(tmpdir(), 'easyshot-motion-render-'));
  try {
    const source = join(root, 'source.mp4'), commands = join(root, 'source-events.txt');
    await writeFile(commands, Array.from({ length: 60 }, (_, n) => `${Math.floor(n * 1000 / 30) / 1000} drawbox@move x ${(n % 30) * 16};`).join('\n'));
    // A filter option is parsed twice (filtergraph, then filter), so a Windows drive colon needs a
    // double backslash; backslashes become separators ffmpeg would also consume, so use forward slashes.
    const filterPath = commands.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\\\:');
    await exec(binary, ['-v', 'error', '-loop', '1', '-i', resolve('tests/fixtures/smart-highlight.png'), '-i', resolve('tests/fixtures/conversion.webm'),
      '-map', '0:v', '-map', '1:a',
      '-vf', `fps=30,sendcmd=f=${filterPath},drawbox@move=x=0:y=100:w=12:h=16:color=black:t=fill`, '-af', 'apad',
      '-t', '2', '-r', '30', '-c:v', h264Encoder, '-c:a', 'aac', '-pix_fmt', 'yuv420p', source]);
    const before = await readFile(source), video = { width: 600, height: 140, fps: 30 };
    const timeline: RecordingTimeline = { source: 'master', segments: [{ start: 0, end: 2000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
      cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
    const renderer = new RecordingRenderer(binary), outputs: string[] = [];
    for (const strength of [undefined, 0, 25, 100]) {
      const output = join(root, `${strength ?? 'original'}.mp4`); outputs.push(output);
      await renderer.render({ source, video, events: [], timeline: { ...timeline, ...(strength === undefined ? {} : { motionBlur: strength }) } }, output, 'mp4', () => {});
    }
    const frame = async (file: string, at: number) => page.evaluate(async ({ bytes, at }) => {
      const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' })), video = document.createElement('video');
      try {
        await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Cannot decode motion fixture')); video.src = url; });
        if (at) await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
        const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 140;
        const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0); return [...context.getImageData(0, 0, 600, 140).data];
      } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    }, { bytes: [...await readFile(file)], at });
    const [baseline, off, weak, strong] = await Promise.all(outputs.map(output => frame(output, .5)));
    expect(off, 'All 84000 decoded pixels are identical with explicit strength zero').toEqual(baseline);
    const pixel = (rgba: number[], x: number, y = 110) => rgba[(y * 600 + x) * 4];
    expect(pixel(baseline, 244)).toBeLessThan(20);
    expect(pixel(weak, 244)).toBeGreaterThan(20); expect(pixel(weak, 244)).toBeLessThan(90);
    expect(pixel(strong, 244)).toBeGreaterThan(100); expect(pixel(strong, 244)).toBeLessThan(200);
    expect(pixel(strong, 228)).toBeLessThan(pixel(weak, 228) - 30);
    for (const [x, y] of [[580, 90], [10, 90], [300, 10]]) expect(Math.abs(pixel(strong, x, y) - pixel(baseline, x, y)), 'Stationary pixels remain unchanged within codec rounding').toBeLessThanOrEqual(3);
    const cuts = join(root, 'reversed.mp4');
    await renderer.render({ source, video, events: [], timeline: { ...timeline, motionBlur: 100, segments: [{ start: 1000, end: 1500 }, { start: 0, end: 500 }] } }, cuts, 'mp4', () => {});
    const cut = await frame(cuts, .5), second = await frame(cuts, 16 / 30), third = await frame(cuts, 17 / 30);
    expect(pixel(cut, 4), 'First cut frame uses current pixels without a delayed old frame').toBeLessThan(20);
    expect(pixel(cut, 228), 'No previous-cut ghost remains').toBeGreaterThan(245);
    expect(pixel(second, 20)).toBeLessThan(20); expect(pixel(second, 4)).toBeGreaterThan(245);
    expect(pixel(third, 36), 'Temporal blending resumes once the new cut has its own history').toBeGreaterThan(100);
    const fractional = join(root, 'fractional-cut.mp4');
    await renderer.render({ source, video, events: [], timeline: { ...timeline, motionBlur: 100, segments: [{ start: 1000, end: 1140 }, { start: 0, end: 500 }] } }, fractional, 'mp4', () => {});
    const firstFractional = await frame(fractional, 4 / 30);
    expect(pixel(firstFractional, 4), 'A 140ms cut resets at the actual nearest output frame, not one frame late').toBeLessThan(20);
    expect(pixel(firstFractional, 52), 'No old moving bar bleeds through a non-frame-aligned cut').toBeGreaterThan(245);
    const layered = { ...timeline, source: 'screen', camera: { visible: true, x: .6, y: 0, width: .4, height: .4 },
      cursor: { ...timeline.cursor, visible: true, color: '#40c080', shape: 'crosshair', smoothing: 0 } } as const;
    const pointerEvents = [{ at: 0, type: 'pointer', x: .1, y: .7 }, { at: 500, type: 'click', x: .5, y: .7 }] as const;
    const sharpLayers = join(root, 'sharp-layers.mp4'), softLayers = join(root, 'soft-layers.mp4');
    for (const [output, motionBlur] of [[sharpLayers, 0], [softLayers, 100]] as const) {
      await renderer.render({ source, camera: source, video, events: pointerEvents, cursorCapture: 'independent',
        timeline: { ...layered, motionBlur } }, output, 'mp4', () => {});
    }
    const sharp = await frame(sharpLayers, .5), soft = await frame(softLayers, .5);
    expect(pixel(soft, 300, 98) - pixel(sharp, 300, 98), 'The independently overlaid cursor participates in whole-scene blur').toBeGreaterThan(40);
    expect(pixel(sharp, 60, 98) - pixel(soft, 60, 98), 'The previous cursor position contributes to temporal motion, without a second capture cursor').toBeGreaterThan(40);
    expect(pixel(soft, 458, 44) - pixel(sharp, 458, 44), 'The independent moving camera layer participates too').toBeGreaterThan(60);
    const gif = join(root, 'motion.gif'), decoded = join(root, 'gif.mp4');
    await renderer.render({ source, video, events: [], timeline: { ...timeline, motionBlur: 100 } }, gif, 'gif', () => {});
    await exec(binary, ['-v', 'error', '-i', gif, '-c:v', h264Encoder, '-b:v', '6000k', '-pix_fmt', 'yuv420p', decoded]);
    const gifFrame = await frame(decoded, .5);
    expect(Array.from({ length: 580 }, (_, x) => pixel(gifFrame, x)).filter(value => value > 50 && value < 230).length, 'GIF contains multiple temporally blended moving positions').toBeGreaterThanOrEqual(24);
    for (const [file, frames, duration] of [[outputs[3], 60, 2], [cuts, 30, 1]] as const) {
      const info = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', file])).stdout);
      expect(Number(info.streams[0].nb_read_frames)).toBe(frames);
      expect(Math.abs(Number(info.format.duration) - duration)).toBeLessThan(.08);
      const audio = info.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
      expect(Math.abs(Number(audio.duration) - Number(info.streams[0].duration))).toBeLessThan(.08);
    }
    expect(await readFile(source)).toEqual(before);
  } finally { await finish(app, profile); await rm(root, { recursive: true, force: true }); }
});
