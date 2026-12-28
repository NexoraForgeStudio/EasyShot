import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-annotation.ts', import.meta.url);
  assert.ok(existsSync(path), 'live recording annotation validation is missing');
  return import(path.href);
}

test('live annotation input accepts normalized pointer commands and bounded ink', async () => {
  const { parseRecordingAnnotationInput } = await api();
  assert.deepEqual(parseRecordingAnnotationInput({ phase: 'start', strokeId: 'stroke-1', x: 0.25, y: 0.75, color: '#ff453a', size: 4 }),
    { phase: 'start', strokeId: 'stroke-1', x: 0.25, y: 0.75, color: '#ff453a', size: 4 });
  assert.deepEqual(parseRecordingAnnotationInput({ phase: 'clear' }), { phase: 'clear' });
});

test('live annotation input refuses off-canvas coordinates, malformed colors, sizes and identifiers', async () => {
  const { parseRecordingAnnotationInput } = await api();
  for (const value of [
    { phase: 'start', strokeId: 'stroke-1', x: -0.01, y: 0.5, color: '#ff453a', size: 4 },
    { phase: 'move', strokeId: '', x: 0.5, y: 0.5, color: '#ff453a', size: 4 },
    { phase: 'move', strokeId: 'stroke-1', x: 0.5, y: 0.5, color: 'red', size: 4 },
    { phase: 'end', strokeId: 'stroke-1', x: 0.5, y: 0.5, color: '#ff453a', size: 0 },
    { phase: 'erase', strokeId: 'stroke-1', x: 0.5, y: 0.5, color: '#ff453a', size: 4 },
  ]) assert.throws(() => parseRecordingAnnotationInput(value), /标注/);
});

test('live drawing preserves shape tools and accepts undo without trusting arbitrary tool names', async () => {
  const { parseRecordingAnnotationInput } = await api();
  for (const tool of ['pen', 'rectangle', 'ellipse', 'arrow', 'line', 'highlighter']) {
    const input = { phase: 'start', strokeId: 'shape-1', x: 0.2, y: 0.3, color: '#0a84ff', size: 8, tool };
    assert.deepEqual(parseRecordingAnnotationInput(input), input);
  }
  assert.deepEqual(parseRecordingAnnotationInput({ phase: 'undo' }), { phase: 'undo' });
  assert.throws(() => parseRecordingAnnotationInput({ phase: 'start', strokeId: 'shape-1', x: 0.2, y: 0.3, color: '#0a84ff', size: 8, tool: 'script' }), /标注/);
});

test('dim overlay splits the display into four click-through bands around the selected area', async () => {
  const { recordingDimBands } = await import('../src/shared/recording-desktop.ts');
  assert.deepEqual(recordingDimBands({ x: 100, y: 50, width: 300, height: 200 }, { x: 200, y: 100, width: 100, height: 100 }), [
    { x: 100, y: 50, width: 300, height: 50 },
    { x: 100, y: 200, width: 300, height: 50 },
    { x: 100, y: 100, width: 100, height: 100 },
    { x: 300, y: 100, width: 100, height: 100 },
  ]);
});

test('drawing state keeps shape endpoints, undo order and expiration independent of rendering', async () => {
  const drawing = await api();
  assert.equal(typeof drawing.RecordingAnnotationState, 'function');
  const state = new drawing.RecordingAnnotationState();
  const input = { strokeId: 'rectangle-1', x: 0.2, y: 0.3, color: '#0a84ff', size: 8, tool: 'rectangle' as const, lifetimeMs: 1500 as const };
  state.apply({ ...input, phase: 'start' }, 0);
  state.apply({ ...input, phase: 'move', x: 0.4, y: 0.5 }, 10);
  state.apply({ ...input, phase: 'end', x: 0.6, y: 0.7 }, 20);
  assert.deepEqual(state.strokes.get('rectangle-1')?.points, [{ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.7 }]);
  state.apply({ ...input, strokeId: 'pen-1', phase: 'start', tool: 'pen', lifetimeMs: 0 }, 30);
  state.apply({ phase: 'undo' }, 40);
  assert.deepEqual([...state.strokes.keys()], ['rectangle-1']);
  state.prune(1519);
  assert.equal(state.strokes.size, 1);
  state.prune(1520);
  assert.equal(state.strokes.size, 0);
  state.apply({ ...input, phase: 'start' });
  state.apply({ phase: 'clear' });
  assert.equal(state.strokes.size, 0);
});

test('the shared drawing renderer uses shape geometry and translucent highlighter ink', async () => {
  const drawing = await api();
  assert.equal(typeof drawing.drawRecordingAnnotations, 'function');
  const calls: { method: string; args: unknown[] }[] = [];
  const context = new Proxy({}, {
    get: (_target, method) => (...args: unknown[]) => calls.push({ method: String(method), args }),
    set: (_target, method, value) => { calls.push({ method: String(method), args: [value] }); return true; },
  }) as CanvasRenderingContext2D;
  const state = new drawing.RecordingAnnotationState();
  for (const tool of ['rectangle', 'ellipse', 'arrow', 'line', 'highlighter'] as const) {
    state.apply({ phase: 'start', strokeId: tool, x: 0.2, y: 0.3, color: '#0a84ff', size: 8, tool });
    state.apply({ phase: 'end', strokeId: tool, x: 0.6, y: 0.7, color: '#0a84ff', size: 8, tool });
  }
  drawing.drawRecordingAnnotations(context, state, 1000, 1000);
  assert.ok(calls.some(call => call.method === 'strokeRect' && call.args[0] === 200 && call.args[1] === 300));
  assert.ok(calls.some(call => call.method === 'ellipse'));
  assert.ok(calls.some(call => call.method === 'globalAlpha' && call.args[0] === 0.3));
  assert.ok(calls.some(call => call.method === 'lineTo' && call.args[0] === 600 && call.args[1] === 700));
});

test('drawing settings validate pointer pass-through, ink and supported lifetimes', async () => {
  const drawing = await api();
  assert.equal(typeof drawing.parseRecordingDrawingSettings, 'function');
  const settings = { tool: 'cursor', color: '#ff453a', size: 4, lifetimeMs: 3000 };
  assert.deepEqual(drawing.parseRecordingDrawingSettings(settings), settings);
  for (const change of [{ tool: 'invalid' }, { color: 'red' }, { size: 99 }, { lifetimeMs: -1 }, { lifetimeMs: '3000' }]) {
    assert.throws(() => drawing.parseRecordingDrawingSettings({ ...settings, ...change }), /标注/);
  }
});
