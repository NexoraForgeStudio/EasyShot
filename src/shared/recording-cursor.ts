import type { Point, RecordingCursorShape, RecordingProjectEvent, RecordingSegment } from './model.js';

interface Node extends Point { at: number; anchor: boolean }
interface Span { start: number; end: number; exclusive: boolean; nodes: Node[] }
export function recordingCursorPath(events: readonly RecordingProjectEvent[], segments: readonly RecordingSegment[], smoothing: number): (sourceMs: number) => Point | null {
  if (!Number.isInteger(smoothing) || smoothing < 0 || smoothing > 300) throw new Error('光标平滑须为 0–300 整数毫秒');
  const spans: Span[] = [];
  for (const segment of segments) {
    let held: Node | undefined, span: Span | undefined;
    const add = (node: Node) => {
      if (!span || node.at - span.nodes.at(-1)!.at > 250) {
        if (span) { span.end = node.at; span.exclusive = true; }
        // An empty end-boundary span would shadow the next cut's retained trajectory.
        if (node.at === segment.end) return;
        span = { start: node.at, end: segment.end, exclusive: false, nodes: [] }; spans.push(span);
      }
      if (span.nodes.at(-1)?.at === node.at) span.nodes.pop();
      span.nodes.push(node);
    };
    for (const event of events) {
      if (event.at > segment.end) break;
      if (event.type !== 'pointer' && event.type !== 'click' && event.type !== 'pointer-leave' && event.type !== 'pause') continue;
      if (event.at < segment.start) {
        held = event.type === 'pointer' || event.type === 'click' ? { at: event.at, x: event.x, y: event.y, anchor: true } : undefined;
        continue;
      }
      if (!span && held) { add({ ...held, at: segment.start }); held = undefined; }
      if (event.type === 'pointer-leave' || event.type === 'pause') {
        if (span) { span.end = event.at; span.exclusive = true; }
        span = undefined; held = undefined;
      } else if (event.type === 'pointer' || event.type === 'click') add({ at: event.at, x: event.x, y: event.y, anchor: event.type === 'click' });
    }
    if (!span && held) add({ ...held, at: segment.start });
  }
  spans.sort((a, b) => a.start - b.start);
  if (smoothing) for (const span of spans) {
    const nodes = span.nodes, anchors = nodes.map((n, i) => n.anchor || i === 0 || i === nodes.length - 1);
    let lower = 0, upper = 0;
    span.nodes = nodes.map((node, index) => {
      if (anchors[index]) { lower = index; return node; }
      if (upper <= index) { upper = index + 1; while (!anchors[upper]) upper++; }
      let x = 0, y = 0, weight = 0;
      for (let i = index; i >= lower && node.at - nodes[i].at <= smoothing; i--) {
        const w = 1 - (node.at - nodes[i].at) / (smoothing + 1);
        x += nodes[i].x * w; y += nodes[i].y * w; weight += w;
      }
      for (let i = index + 1; i <= upper && nodes[i].at - node.at <= smoothing; i++) {
        const w = 1 - (nodes[i].at - node.at) / (smoothing + 1);
        x += nodes[i].x * w; y += nodes[i].y * w; weight += w;
      }
      return { ...node, x: x / weight, y: y / weight };
    });
  }
  return sourceMs => {
    const locate = <T>(values: readonly T[], at: (value: T) => number) => {
      let low = 0, high = values.length;
      while (low < high) { const mid = (low + high) >>> 1; if (at(values[mid]) <= sourceMs) low = mid + 1; else high = mid; }
      return low - 1;
    };
    const span = spans[locate(spans, span => span.start)];
    if (!span || sourceMs > span.end || (span.exclusive && sourceMs === span.end)) return null;
    const nodes = span.nodes, index = locate(nodes, node => node.at), a = nodes[index], b = nodes[index + 1];
    if (!a) return null;
    if (!smoothing || !b) return { x: a.x, y: a.y };
    const previous = nodes[Math.max(0, index - 1)], next = nodes[Math.min(nodes.length - 1, index + 2)];
    const duration = b.at - a.at, t = (sourceMs - a.at) / duration;
    const interpolate = (axis: 'x' | 'y') => {
      const m0 = (b[axis] - previous[axis]) / (b.at - previous.at) * duration;
      const m1 = (next[axis] - a[axis]) / (next.at - a.at) * duration;
      const value = (2 * t ** 3 - 3 * t ** 2 + 1) * a[axis] + (t ** 3 - 2 * t ** 2 + t) * m0
        + (-2 * t ** 3 + 3 * t ** 2) * b[axis] + (t ** 3 - t ** 2) * m1;
      return Math.max(Math.min(a[axis], b[axis]), Math.min(Math.max(a[axis], b[axis]), value));
    };
    return { x: interpolate('x'), y: interpolate('y') };
  };
}

export function parseRecordingCursorShape(value: unknown): RecordingCursorShape {
  if (value !== 'arrow' && value !== 'dot' && value !== 'crosshair') throw new Error('独立光标外观无效');
  return value;
}
export function recordingCursorHotspot(size: number, shape: RecordingCursorShape = 'arrow'): Point {
  if (!Number.isInteger(size) || size < 4 || size > 96) throw new Error('独立光标尺寸须为 4–96 的整数像素');
  parseRecordingCursorShape(shape);
  return shape === 'arrow' ? { x: 0, y: 0 } : { x: Math.floor(size / 2), y: Math.floor(size / 2) };
}
export function recordingCursorPixels(size: number, color: string, shape: RecordingCursorShape = 'arrow'): Uint8Array {
  recordingCursorHotspot(size, shape);
  if (!/^#[a-f\d]{6}$/i.test(color)) throw new Error('独立光标样式无效');
  const polygon = shape === 'crosshair'
    ? [[10, 1], [14, 1], [14, 10], [23, 10], [23, 14], [14, 14], [14, 23], [10, 23], [10, 14], [1, 14], [1, 10], [10, 10]]
    : [[0, 0], [0, 17], [4, 13], [8, 22], [11, 21], [7, 12], [14, 12]];
  const pixels = new Uint8Array(size * size * 4), rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let covered = 0, filled = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const px = (x + (sx + .5) / 4) * 24 / size, py = (y + (sy + .5) / 4) * 24 / size;
      let inside = false, distance = Infinity;
      if (shape === 'dot') {
        const radius = Math.hypot(px - 12, py - 12);
        inside = radius < 10; distance = Math.abs(radius - 10);
      } else for (let i = 0; i < polygon.length; i++) {
        const [ax, ay] = polygon[i], [bx, by] = polygon[(i + 1) % polygon.length];
        if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) inside = !inside;
        const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
        distance = Math.min(distance, Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay)));
      }
      if (inside || distance <= 1) { covered++; if (inside && distance > 1) filled++; }
    }
    if (covered) pixels.set([...rgb.map(c => Math.round(c * filled / covered)), Math.round(covered / 16 * 255)], (y * size + x) * 4);
  }
  return pixels;
}
