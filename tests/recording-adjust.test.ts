import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { defaultFrame } from '../src/shared/frame.ts';

const post = async () => import('../src/shared/recording-post.ts');
const flat = { ...defaultFrame, background: 'solid' as const, padding: 0, color: '#163c54' };
const video = { width: 320, height: 180, fps: 30 } as const;
const neutral = { opacity: 100, brightness: 0, contrast: 0, saturation: 0, hue: 0 };
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 2600 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false };
const base = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 2600 }, effects } };

test('the grade is five integers in a closed range and refuses anything the sliders cannot store', async () => {
  const { parseRecordingAdjust, defaultRecordingAdjust, normalizeRecordingAdjust, recordingAdjustIsNeutral } = await post();
  assert.deepEqual(defaultRecordingAdjust, neutral);
  assert.deepEqual(parseRecordingAdjust(neutral), neutral);
  assert.deepEqual(normalizeRecordingAdjust(undefined), neutral);
  assert.equal(recordingAdjustIsNeutral(undefined), true);
  assert.equal(recordingAdjustIsNeutral(neutral), true);
  assert.equal(recordingAdjustIsNeutral({ ...neutral, opacity: 99 }), false);
  assert.equal(recordingAdjustIsNeutral({ ...neutral, hue: -180 }), false);
  for (const value of [{}, { ...neutral, opacity: 101 }, { ...neutral, opacity: -1 }, { ...neutral, opacity: 99.5 },
    { ...neutral, brightness: 101 }, { ...neutral, contrast: -101 }, { ...neutral, saturation: 100.5 },
    { ...neutral, hue: 181 }, { ...neutral, hue: -181 }, { ...neutral, opacity: '100' }, { ...neutral, hue: Number.NaN },
    { ...neutral, gamma: 10 }, { ...neutral, opacity: undefined }, [], 'opacity']) {
    assert.throws(() => parseRecordingAdjust(value as never), /不透明度|亮度|对比度|饱和度|色相|字段/, JSON.stringify(value));
  }
  // The extremes are legal, so a slider can reach them without the parser rewriting the value.
  assert.deepEqual(parseRecordingAdjust({ opacity: 0, brightness: -100, contrast: 100, saturation: -100, hue: 180 }),
    { opacity: 0, brightness: -100, contrast: 100, saturation: -100, hue: 180 });
});

test('a neutral grade stays unwritten through the timeline parser while any single change survives a round trip', async () => {
  const { parseRecordingTimeline, defaultRecordingTimeline } = await import('../src/shared/recording-timeline.ts');
  assert.deepEqual(Object.keys(parseRecordingTimeline(timeline, 2600, false, [])).filter(key => key === 'adjust'), []);
  const saved = parseRecordingTimeline({ ...timeline, adjust: { ...neutral, saturation: -100 } }, 2600, false, []);
  assert.deepEqual(saved.adjust, { ...neutral, saturation: -100 });
  assert.deepEqual(parseRecordingTimeline(saved, 2600, false, []).adjust, saved.adjust);
  // A fresh timeline never carries a grade, so an untouched project keeps its own version.
  assert.deepEqual(Object.keys(defaultRecordingTimeline(base as never)).filter(key => key === 'adjust'), []);
});

test('brightness and contrast share one lut stage that scales around mid grey and adds the requested shift', async () => {
  const { recordingAdjustFilters } = await post();
  assert.deepEqual(recordingAdjustFilters(undefined), []);
  assert.deepEqual(recordingAdjustFilters(neutral), []);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, brightness: 100 }),
    ['format=gbrp', "lut=r='(val-128)*1+128+128':g='(val-128)*1+128+128':b='(val-128)*1+128+128'", 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, brightness: -10 }),
    ['format=gbrp', "lut=r='(val-128)*1+128-12.8':g='(val-128)*1+128-12.8':b='(val-128)*1+128-12.8'", 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, contrast: 100 }),
    ['format=gbrp', "lut=r='(val-128)*2+128':g='(val-128)*2+128':b='(val-128)*2+128'", 'format=yuv420p']);
  // −70 % contrast is 0.3, and the stored text must not carry binary fraction noise.
  assert.deepEqual(recordingAdjustFilters({ ...neutral, contrast: -70 }),
    ['format=gbrp', "lut=r='(val-128)*0.3+128':g='(val-128)*0.3+128':b='(val-128)*0.3+128'", 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, brightness: 50, contrast: -70 }),
    ['format=gbrp', "lut=r='(val-128)*0.3+128+64':g='(val-128)*0.3+128+64':b='(val-128)*0.3+128+64'", 'format=yuv420p']);
});

test('saturation and hue rotate in one hue stage and the grade always returns the picture to yuv420p', async () => {
  const { recordingAdjustFilters } = await post();
  assert.deepEqual(recordingAdjustFilters({ ...neutral, hue: 30 }), ['hue=h=30:s=1', 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, saturation: -100 }), ['hue=h=0:s=0', 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ ...neutral, saturation: 100, hue: -180 }), ['hue=h=-180:s=2', 'format=yuv420p']);
  assert.deepEqual(recordingAdjustFilters({ opacity: 100, brightness: 20, contrast: 20, saturation: 20, hue: 15 }), [
    'format=gbrp', "lut=r='(val-128)*1.2+128+25.6':g='(val-128)*1.2+128+25.6':b='(val-128)*1.2+128+25.6'",
    'hue=h=15:s=1.2', 'format=yuv420p']);
  // Every reachable value keeps the three components identical and the stage list finite.
  for (let brightness = -100; brightness <= 100; brightness += 5) {
    for (const contrast of [-100, -33, 0, 47, 100]) {
      const stages = recordingAdjustFilters({ ...neutral, brightness, contrast });
      if (!brightness && !contrast) { assert.deepEqual(stages, [], `${brightness}/${contrast} writes no stage`); continue; }
      const [first, second] = stages;
      assert.equal(first, 'format=gbrp');
      assert.equal(stages.at(-1), 'format=yuv420p');
      const expressions = [...second!.matchAll(/='([^']*)'/g)].map(match => match[1]);
      assert.equal(new Set(expressions).size, 1, `${brightness}/${contrast} grades all channels alike`);
      assert.match(expressions[0]!, /^\(val-128\)\*[0-9.]+\+128(-[0-9.]+|\+[0-9.]+)?$/);
      const parts = /^\(val-128\)\*([0-9.]+)\+128(?:([+-])([0-9.]+))?$/.exec(expressions[0]!)!;
      assert.ok(Number(parts[1]) >= 0 && Number(parts[1]) <= 2, `${brightness}/${contrast} gain stays within −100–100`);
      assert.ok(Math.abs(Number(parts[3] === undefined ? 0 : parts[2] + parts[3])) <= 128, `${brightness}/${contrast} shift stays within one byte range`);
    }
  }
});

test('opacity multiplies the foreground alpha over a background and dims toward black without one', async () => {
  const { recordingOpacityStage, recordingDimFilters } = await post();
  assert.equal(recordingOpacityStage(undefined), '');
  assert.equal(recordingOpacityStage(neutral), '');
  assert.equal(recordingOpacityStage({ ...neutral, opacity: 60 }), ',colorchannelmixer=aa=0.6');
  assert.equal(recordingOpacityStage({ ...neutral, opacity: 0 }), ',colorchannelmixer=aa=0');
  assert.equal(recordingOpacityStage({ ...neutral, opacity: 33 }), ',colorchannelmixer=aa=0.33');
  assert.deepEqual(recordingDimFilters(undefined), []);
  assert.deepEqual(recordingDimFilters(neutral), []);
  assert.deepEqual(recordingDimFilters({ ...neutral, opacity: 33 }),
    ['format=gbrp', 'colorchannelmixer=rr=0.33:gg=0.33:bb=0.33', 'format=yuv420p']);
  assert.deepEqual(recordingDimFilters({ ...neutral, opacity: 0 }),
    ['format=gbrp', 'colorchannelmixer=rr=0:gg=0:bb=0', 'format=yuv420p']);
});

test('the graph grades the finished picture once, before it is cut, and blends opacity where the alpha lives', async () => {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'composition renderer is missing');
  const { recordingRenderGraph } = await import(path.href);
  const adjust = { opacity: 50, brightness: 40, contrast: -20, saturation: 30, hue: 90 };
  const plain = recordingRenderGraph(video, [], { ...timeline, adjust }, false);
  assert.ok(plain.graph.includes("[composed]format=gbrp,lut=r='(val-128)*0.8+128+51.2'"), plain.graph);
  assert.ok(plain.graph.includes("hue=h=90:s=1.3,format=yuv420p[graded]"), plain.graph);
  assert.ok(plain.graph.includes('[graded]split=1[v0]'), plain.graph);
  // With no background layer the only honest blend is toward black, applied after the padding.
  assert.ok(plain.graph.includes('pad=ceil(iw/2)*2:ceil(ih/2)*2,format=gbrp,colorchannelmixer=rr=0.5:gg=0.5:bb=0.5,format=yuv420p[video]'), plain.graph);
  assert.ok(!plain.graph.includes('aa=0.5'), plain.graph);
  const framed = recordingRenderGraph(video, [], { ...timeline, adjust,
    composition: { enabled: true, aspect: '1:1' as const, width: 320, frame: flat, zooms: [] } }, false);
  assert.ok(framed.graph.includes('[foreground][mask]alphamerge=shortest=1,colorchannelmixer=aa=0.5[rounded]'), framed.graph);
  assert.ok(!framed.graph.includes('rr=0.5'), framed.graph);
  // A neutral grade must not touch the graph at all, so existing projects export byte-identical filter text.
  const untouched = recordingRenderGraph(video, [], { ...timeline, adjust: neutral }, false);
  assert.equal(untouched.graph, recordingRenderGraph(video, [], timeline, false).graph);
  const rotated = recordingRenderGraph(video, [], { ...timeline, adjust,
    geometry: { rotation: 90, flipHorizontal: false, flipVertical: false } }, false);
  assert.ok(rotated.graph.indexOf('[composed]transpose=1[oriented]') < rotated.graph.indexOf('[oriented]format=gbrp'), rotated.graph);
});

test('any written grade demands project v19 and outranks the framing and compound versions', async () => {
  const { parseRecordingTimeline } = await import('../src/shared/recording-timeline.ts');
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const parsed = parseRecordingTimeline({ ...timeline, adjust: { ...neutral, hue: 10 } }, 2600, false, []);
  const edit = { ...base.edit, timeline: parsed };
  assert.equal(recordingProjectVersion(edit), 19);
  assert.equal(parseRecordingProject({ ...base, version: 19, edit }).edit.timeline?.adjust?.hue, 10);
  assert.throws(() => parseRecordingProject({ ...base, version: 18, edit }), /版本/);
  // A neutral value that was still written keeps its version, exactly like the framing mode.
  const written = { ...base.edit, timeline: parseRecordingTimeline({ ...timeline, adjust: neutral }, 2600, false, []) };
  assert.equal(recordingProjectVersion(written), 19);
  // The grade and the fill mode together still land on the newest version.
  const both = { ...base.edit, timeline: parseRecordingTimeline({ ...timeline, adjust: neutral,
    composition: { enabled: true, aspect: '1:1' as const, width: 320, fit: 'cover' as const, frame: flat, zooms: [] } }, 2600, false, []) };
  assert.equal(recordingProjectVersion(both), 19);
  assert.equal(parseRecordingProject({ ...base, version: 19, edit: both }).edit.timeline?.composition?.fit, 'cover');
  assert.equal(recordingProjectVersion({ ...base.edit, timeline: parseRecordingTimeline(timeline, 2600, false, []) }), 2);
  assert.equal(recordingProjectVersion(both, undefined, undefined, true), 19);
});

test('a merged project grades the joined canvas once instead of each member', async () => {
  const { assertRecordingCompoundTimeline } = await import('../src/shared/recording-timeline.ts');
  const parsed = (await import('../src/shared/recording-timeline.ts')).parseRecordingTimeline(
    { ...timeline, adjust: { opacity: 70, brightness: 10, contrast: 10, saturation: 10, hue: 10 } }, 2600, false, []);
  assert.doesNotThrow(() => assertRecordingCompoundTimeline(parsed));
});
