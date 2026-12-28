export const MIN_RECORDING_LAYER_MS = 100;

type Span = { start: number; end: number };
type LaneSpan = Span & { lane?: number };

function clock(value: unknown, duration: number): number {
  if (!Number.isSafeInteger(duration) || duration < MIN_RECORDING_LAYER_MS) throw new Error('图层时间线时长无效');
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('图层时间无效');
  return Math.max(0, Math.min(duration, Math.round(value)));
}

export function moveRecordingLayer<T extends Span>(layer: T, delta: number, duration: number): T {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) throw new Error('图层移动时间无效');
  const length = Math.max(MIN_RECORDING_LAYER_MS, layer.end - layer.start);
  const start = Math.max(0, Math.min(Math.max(0, duration - length), Math.round(layer.start + delta)));
  return { ...layer, start, end: start + length };
}

export function trimRecordingLayer<T extends Span>(layer: T, edge: 'start' | 'end', value: number, duration: number): T {
  const at = clock(value, duration);
  if (edge === 'start') return { ...layer, start: Math.max(0, Math.min(layer.end - MIN_RECORDING_LAYER_MS, at)) };
  return { ...layer, end: Math.min(duration, Math.max(layer.start + MIN_RECORDING_LAYER_MS, at)) };
}

export function reorderRecordingLayers<T>(layers: readonly T[], index: number, delta: -1 | 1): T[] {
  if (!Number.isSafeInteger(index) || index < 0 || index >= layers.length) throw new Error('图层序号无效');
  const target = Math.max(0, Math.min(layers.length - 1, index + delta));
  const next = [...layers];
  if (target !== index) [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Reserve saved lane positions first, including empty rows. Place conflicting or unassigned clips in the first free lane to keep legacy layouts stable after edits. */
export function packRecordingLayerLanes<T extends LaneSpan>(layers: readonly T[]): T[][] {
  const lanes: T[][] = [];
  const claims = layers.map((layer, index) => [layer, index] as const).sort((a, b) =>
    (a[0].lane ?? Number.MAX_SAFE_INTEGER) - (b[0].lane ?? Number.MAX_SAFE_INTEGER) || a[1] - b[1]);
  for (const [layer] of claims) {
    const wanted = layer.lane;
    if (wanted !== undefined) {
      while (lanes.length < wanted) lanes.push([]);
      if (wanted === lanes.length) { lanes.push([layer]); continue; }
      if (wanted < lanes.length && laneFits(lanes[wanted], layer)) { lanes[wanted].push(layer); continue; }
    }
    const free = lanes.findIndex(lane => laneFits(lane, layer));
    if (free >= 0) lanes[free].push(layer); else lanes.push([layer]);
  }
  return lanes;
}

function laneFits<T extends Span>(lane: readonly T[], layer: T): boolean {
  return lane.every(other => other.end <= layer.start || other.start >= layer.end);
}
