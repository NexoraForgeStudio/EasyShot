import { test } from 'node:test';
import assert from 'node:assert/strict';

const animationApi = async () => import('../src/shared/recording-animation.ts');
const textApi = async () => import('../src/shared/recording-text.ts');
const elementApi = async () => import('../src/shared/recording-elements.ts');
const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const projectApi = async () => import('../src/shared/recording-project.ts');

const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 22, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-22T00:00:00.000Z', durationMs: 1000, video: { width: 320, height: 180, fps: 30 },
  assets: { master: asset, screen: asset }, events: [],
  edit: { trim: { start: 0, end: 1000 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } } };
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const text = { id: 't1', text: 'Animated', start: 100, end: 900, x: 0.5, y: 0.5, size: 40, opacity: 100,
  font: 'sans' as const, weight: 'bold' as const, italic: false, align: 'center' as const, color: '#ffffff' };
const element = { id: 'e1', kind: 'rectangle' as const, start: 100, end: 900, x: 0.5, y: 0.5, width: 0.2, height: 0.2,
  rotation: 0, opacity: 100, color: '#e56b5e' };

test('layer animations validate directions, duration and available hold time', async () => {
  const { parseRecordingLayerAnimation } = await animationApi();
  assert.deepEqual(parseRecordingLayerAnimation({ enter: 'left', exit: 'right', duration: 300 }, 800),
    { enter: 'left', exit: 'right', duration: 300 });
  for (const [value, message] of [
    [{ enter: 'fade', exit: 'none', duration: 300 }, /入场/],
    [{ enter: 'none', exit: 'spin', duration: 300 }, /出场/],
    [{ enter: 'none', exit: 'none', duration: 99 }, /100 至 2000/],
    [{ enter: 'left', exit: 'right', duration: 500 }, /停留/],
    [{ enter: 'none', exit: 'none', duration: 300, extra: true }, /无效字段/],
  ] as [unknown, RegExp][]) assert.throws(() => parseRecordingLayerAnimation(value, 800), message);
});

test('slide expressions compose with final overlay coordinates and escape ffmpeg commas', async () => {
  const { recordingAnimatedOverlayPosition } = await animationApi();
  const base = { x: 'main_w*50/100-w/2', y: 'main_h*50/100-h/2' };
  assert.deepEqual(recordingAnimatedOverlayPosition(base, undefined, 100, 900), base);
  const motion = recordingAnimatedOverlayPosition(base, { enter: 'left', exit: 'right', duration: 300 }, 100, 900);
  assert.equal(motion.x, `main_w*50/100-w/2-w*(1-min(1\\,(t-0.100)/0.300))+w*min(1\\,(t-0.600)/0.300)`);
  assert.equal(motion.y, base.y);
  const vertical = recordingAnimatedOverlayPosition(base, { enter: 'top', exit: 'bottom', duration: 200 }, 100, 900);
  assert.equal(vertical.y, `main_h*50/100-h/2-h*(1-min(1\\,(t-0.100)/0.200))+h*min(1\\,(t-0.700)/0.200)`);
});

test('text and element animation round-trip and pin project v23', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const animation = { enter: 'bottom' as const, exit: 'top' as const, duration: 250 };
  const parsed = parseRecordingTimeline({ ...timeline, texts: [{ ...text, animation }], elements: [{ ...element, animation }] }, 1000, false, []);
  assert.deepEqual(parsed.texts?.[0].animation, animation);
  assert.deepEqual(parsed.elements?.[0].animation, animation);
  const saved = parseRecordingProject({ ...project, version: 23, edit: { ...project.edit, timeline: parsed } });
  assert.equal(saved.version, 23);
  assert.throws(() => parseRecordingProject({ ...project, version: 22, edit: { ...project.edit, timeline: parsed } }), /版本/);
});

test('overlay stages move only the animated axis while preserving exact timing', async () => {
  const { parseRecordingTextLayer, recordingTextOverlayStage } = await textApi();
  const { parseRecordingElementLayer, recordingElementOverlayStage } = await elementApi();
  const animation = { enter: 'left' as const, exit: 'none' as const, duration: 300 };
  const animatedText = parseRecordingTextLayer({ ...text, animation }, 1000);
  const animatedElement = parseRecordingElementLayer({ ...element, animation }, 1000);
  assert.match(recordingTextOverlayStage(animatedText, 0, 1, 'paced', 1000),
    /x='main_w\*50\/100-w\/2-w\*\(1-min\(1\\,\(t-0\.100\)\/0\.300\)\)':y='main_h\*50\/100-h\/2'.*enable='gte\(t,0\.100\)\*lt\(t,0\.900\)'/);
  assert.match(recordingElementOverlayStage(animatedElement, 0, 1, 'paced', 1000),
    /x='main_w\*50\/100-w\/2-w\*\(1-min\(1\\,\(t-0\.100\)\/0\.300\)\)'/);
});

test('fade in and fade out can run without positional movement and compose with slide', async () => {
  const { parseRecordingLayerAnimation, recordingAnimationFadeStage } = await animationApi();
  const pure = parseRecordingLayerAnimation({ enter: 'none', exit: 'none', duration: 300, fadeIn: true, fadeOut: true }, 800);
  assert.deepEqual(pure, { enter: 'none', exit: 'none', duration: 300, fadeIn: true, fadeOut: true });
  assert.equal(recordingAnimationFadeStage(pure, 100, 900),
    'format=rgba,fade=t=in:st=0.1:d=0.3:alpha=1,fade=t=out:st=0.6:d=0.3:alpha=1');
  assert.equal(recordingAnimationFadeStage({ ...pure, fadeIn: false, fadeOut: true }, 100, 900),
    'format=rgba,fade=t=out:st=0.6:d=0.3:alpha=1');
  assert.equal(recordingAnimationFadeStage(undefined, 100, 900), '');
  assert.throws(() => parseRecordingLayerAnimation({ enter: 'none', exit: 'none', duration: 500, fadeIn: true, fadeOut: true }, 800), /停留/);
});

test('fade animations require project v25 and remain off for older animated projects', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const fade = { enter: 'left' as const, exit: 'none' as const, duration: 200, fadeIn: true, fadeOut: false };
  const parsed = parseRecordingTimeline({ ...timeline, texts: [{ ...text, animation: fade }] }, 1000, false, []);
  assert.deepEqual(parsed.texts?.[0].animation, fade);
  assert.equal(parseRecordingProject({ ...project, version: 25, edit: { ...project.edit, timeline: parsed } }).version, 25);
  assert.throws(() => parseRecordingProject({ ...project, version: 23, edit: { ...project.edit, timeline: parsed } }), /版本/);
});

test('blur, zoom and reveal effects validate and use a bounded atlas frame plan', async () => {
  const { parseRecordingLayerAnimation, recordingAnimationFrameIndex, RECORDING_ANIMATION_EFFECTS } = await animationApi();
  assert.deepEqual(RECORDING_ANIMATION_EFFECTS, ['blur', 'zoom-in', 'zoom-out', 'soft-reveal', 'circle']);
  const animation = parseRecordingLayerAnimation({
    enter: 'none', exit: 'none', duration: 300, enterEffect: 'blur', exitEffect: 'circle',
  }, 800);
  assert.deepEqual(animation, { enter: 'none', exit: 'none', duration: 300, enterEffect: 'blur', exitEffect: 'circle' });
  assert.equal(recordingAnimationFrameIndex(animation, 100, 900, 100), 0);
  assert.equal(recordingAnimationFrameIndex(animation, 100, 900, 250), 4);
  assert.equal(recordingAnimationFrameIndex(animation, 100, 900, 450), 8);
  assert.equal(recordingAnimationFrameIndex(animation, 100, 900, 850), 15);
  assert.equal(recordingAnimationFrameIndex(animation, 100, 900, 899), 16);
  assert.throws(() => parseRecordingLayerAnimation({ ...animation, enterEffect: 'spin' }, 800), /特效/);
  assert.throws(() => parseRecordingLayerAnimation({ ...animation, exitEffect: 'fade' }, 800), /特效/);
});

test('advanced effects require project v26 and an animated sprite atlas in the render graph', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const { recordingRenderGraph } = await import('../electron/recording-render.ts');
  const animation = { enter: 'none' as const, exit: 'none' as const, duration: 250, enterEffect: 'zoom-out' as const };
  const parsed = parseRecordingTimeline({ ...timeline, elements: [{ ...element, animation }] }, 1000, false, []);
  assert.equal(parseRecordingProject({ ...project, version: 26, edit: { ...project.edit, timeline: parsed } }).version, 26);
  assert.throws(() => parseRecordingProject({ ...project, version: 25, edit: { ...project.edit, timeline: parsed } }), /版本/);
  const sprite = { png: Buffer.from([137, 80, 78, 71]), width: 40, height: 40, frames: 9, holdFrame: 8 };
  const graph = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], { ...timeline, elements: [{ ...element, animation }] },
    false, { source: 2, music: 2 }, undefined, { elements: [sprite] });
  assert.match(graph.graph, /crop@elementPhase0=w=40:h=40:x=0:y=320:exact=1/);
  assert.equal(graph.animationCommands?.length, 1);
  assert.match(graph.animationCommands?.[0].text ?? '', /crop@elementPhase0 y /);
  assert.throws(() => recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], { ...timeline, elements: [{ ...element, animation }] },
    false, { source: 2, music: 2 }, undefined, { elements: [{ png: sprite.png, width: 40, height: 40 }] }), /精灵图.*动画/);
});
