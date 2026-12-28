import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blurEffectNames, blurEffectSpecs, blurEffects, blurRadius, parseBlurEffect } from '../src/shared/frame-blur.ts';
import { defaultFrame, parseFrameStyle } from '../src/shared/frame.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';

const base = { ...defaultFrame, color: '#ffffff', colorEnd: '#087f72', padding: 24, radius: 16, shadow: 'soft' as const };
const blurred = (effect: string) => ({ ...base, background: 'blurred', blur: effect });

test('every blur effect parses, and the setting never leaks onto another background', () => {
  assert.deepEqual([...blurEffects], ['soft', 'frosted', 'vivid', 'dim']);
  for (const effect of blurEffects) {
    assert.equal(parseFrameStyle(blurred(effect)).blur, effect);
    assert.ok(blurEffectNames[effect].length > 0);
  }
  for (const invalid of [undefined, null, 'heavy', 'Soft', 0]) {
    assert.throws(() => parseFrameStyle(blurred(invalid as never)), /模糊/, String(invalid));
  }
  assert.throws(() => parseFrameStyle({ ...base, background: 'solid', blur: 'soft' }), /模糊/);
  assert.throws(() => parseFrameStyle({ ...base, background: 'gradient', blur: 'dim' }), /模糊/);
  // A blurred frame always names its effect, so a stored background can never fall back silently.
  assert.throws(() => parseFrameStyle({ ...base, background: 'blurred' }), /模糊/);
});

test('blur radius tracks the output height and never collapses below a visible minimum', () => {
  for (const effect of blurEffects) {
    assert.equal(blurRadius(effect, 900), blurEffectSpecs[effect].radius);
    assert.equal(blurRadius(effect, 1800), blurEffectSpecs[effect].radius * 2);
    assert.equal(blurRadius(effect, 100), 4);
  }
  assert.equal(blurRadius('frosted', 900) > blurRadius('soft', 900), true);
});

test('a blurred frame saves as project v18, round-trips its effect and every older version refuses it', () => {
  const document = {
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    width: 1, height: 1, crop: { x: 0, y: 0, width: 1, height: 1 }, annotations: [], frame: blurred('frosted'),
  };
  const file = { format: 'easyshot', version: 18, name: 'Blurred', document };
  assert.equal(projectVersion(document as never), 18);
  assert.deepEqual(parseProject(file), file);
  for (let version = 1; version < 18; version++) {
    assert.throws(() => parseProject({ ...file, version }), /模糊|版本/, `v${version} must refuse blur`);
  }
  assert.throws(() => parseProject({ ...file, document: { ...document, frame: { ...blurred('frosted'), blur: 'heavy' } } }), /模糊/);
  assert.throws(() => parseProject({ ...file, document: { ...document, frame: { ...base, background: 'solid', blur: 'soft' } } }), /模糊/);
  assert.equal(projectVersion({ ...document, frame: { ...base, background: 'solid' } } as never), 1);
});

test('video composition accepts the blur setting and stores a blurred frame as recording v37', async () => {
  const { parseRecordingComposition } = await import('../src/shared/recording-composition.ts');
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const { parseRecordingTimeline } = await import('../src/shared/recording-timeline.ts');
  const composition = { enabled: true, aspect: 'custom' as const, width: 480, height: 360, frame: { ...base, background: 'blurred' as const, blur: 'vivid' as const }, zooms: [] };
  assert.deepEqual(parseRecordingComposition(composition, 2600, []), composition);
  assert.throws(() => parseRecordingComposition({ ...composition, frame: { ...base, background: 'solid', blur: 'vivid' } }, 2600, []), /模糊/);
  const timeline = { source: 'master' as const, segments: [{ start: 0, end: 2600 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const record = { format: 'easyshot-recording', version: 37, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-30T00:00:00.000Z', durationMs: 2600, video: { width: 480, height: 360, fps: 30 },
    assets: { master: asset, screen: asset }, events: [],
    edit: { trim: { start: 0, end: 2600 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
      timeline: parseRecordingTimeline({ ...timeline, composition }, 2600, false, []) } };
  assert.equal(recordingProjectVersion(record.edit as never), 37);
  assert.equal(parseRecordingProject(record).edit.timeline?.composition?.frame.blur, 'vivid');
  assert.throws(() => parseRecordingProject({ ...record, version: 36 }), /版本/);
});

test('the video graph blurs the picture behind itself and keeps the mask and shadow inputs wired', async () => {
  const { recordingRenderGraph } = await import('../electron/recording-render.ts');
  const timeline = { source: 'master' as const, segments: [{ start: 0, end: 2600 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
  const composition = (background: 'blurred' | 'solid') => ({ enabled: true, aspect: 'custom' as const, width: 480, height: 360,
    frame: { ...base, background, padding: 20, ...(background === 'blurred' ? { blur: 'frosted' as const } : {}) }, zooms: [] });
  const video = { width: 320, height: 180, fps: 30 };
  const graph = recordingRenderGraph(video, [], { ...timeline, composition: composition('blurred') }, false).graph;
  assert.ok(graph.includes('fps=30,split=2[pictureSharp][pictureBackdrop]'), graph);
  assert.ok(graph.includes('crop=w=480:h=360:exact=1,setsar=1,gblur=sigma=6'), graph);
  assert.ok(graph.includes('hue=s=0.85'), graph);
  assert.ok(graph.includes('colorchannelmixer=rr=1.06:gg=1.06:bb=1.06'), graph);
  assert.ok(graph.includes('drawbox=x=0:y=0:w=iw:h=ih:color=#ffffff@0.28:t=fill,format=rgba[blurred]'), graph);
  assert.ok(graph.includes('[blurred][1:v:0]overlay=x=0:y=0:shortest=1:format=auto[blurredShadow]'), graph);
  assert.ok(graph.includes('[pictureSharp]scale=w=440:h=248,setsar=1,format=rgba[foreground]'), graph);
  assert.ok(graph.includes('[2:v:0]format=gray[mask]'), graph);
  assert.ok(graph.includes('[blurredShadow][rounded]overlay=x=20:y=56'), graph);
  const solid = recordingRenderGraph(video, [], { ...timeline, composition: composition('solid') }, false).graph;
  assert.ok(!solid.includes('split=2[pictureSharp]'), 'a solid background must not pay for a backdrop split');
  assert.ok(solid.includes('[1:v:0][rounded]overlay=x=20:y=56'), solid);
});
