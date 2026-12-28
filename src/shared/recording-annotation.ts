import type { Point, RecordingAnnotationInput, RecordingDrawingSettings, RecordingDrawingTool } from './model.ts';

const strokeId = /^[A-Za-z0-9:_-]{1,64}$/;
const color = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

export function parseRecordingAnnotationInput(value: unknown): RecordingAnnotationInput {
  if (!value || typeof value !== 'object') throw new Error('实时标注指令无效');
  const input = value as Record<string, unknown>;
  if (input.phase === 'clear' || input.phase === 'undo') return { phase: input.phase };
  if (input.phase !== 'start' && input.phase !== 'move' && input.phase !== 'end') throw new Error('实时标注阶段无效');
  if (typeof input.strokeId !== 'string' || !strokeId.test(input.strokeId)) throw new Error('实时标注笔画标识无效');
  if (typeof input.x !== 'number' || !Number.isFinite(input.x) || input.x < 0 || input.x > 1
    || typeof input.y !== 'number' || !Number.isFinite(input.y) || input.y < 0 || input.y > 1) throw new Error('实时标注坐标超出画面');
  if (typeof input.color !== 'string' || !color.test(input.color)) throw new Error('实时标注颜色无效');
  if (typeof input.size !== 'number' || !Number.isFinite(input.size) || input.size < 1 || input.size > 32) throw new Error('实时标注线条宽度无效');
  if (input.tool !== undefined && !['pen', 'rectangle', 'ellipse', 'arrow', 'line', 'highlighter'].includes(String(input.tool))) throw new Error('实时标注工具无效');
  if (input.lifetimeMs !== undefined && ![0, 1500, 3000, 5000].includes(input.lifetimeMs as number)) throw new Error('实时标注保留时间无效');
  return { phase: input.phase, strokeId: input.strokeId, x: input.x, y: input.y, color: input.color, size: input.size,
    ...(input.tool === undefined ? {} : { tool: input.tool as RecordingDrawingTool }),
    ...(input.lifetimeMs === undefined ? {} : { lifetimeMs: input.lifetimeMs as 0 | 1500 | 3000 | 5000 }) };
}

export const defaultRecordingDrawingSettings: RecordingDrawingSettings = { tool: 'pen', color: '#ff453a', size: 4, lifetimeMs: 0 };

export function parseRecordingDrawingSettings(value: unknown): RecordingDrawingSettings {
  if (!value || typeof value !== 'object') throw new Error('实时标注设置无效');
  const settings = value as Record<string, unknown>;
  const input = parseRecordingAnnotationInput({ ...settings, phase: 'start', strokeId: 'settings', x: 0, y: 0, tool: settings.tool === 'cursor' ? 'pen' : settings.tool });
  if (input.phase !== 'start' || input.tool === undefined || input.lifetimeMs === undefined) throw new Error('实时标注设置不完整');
  return { tool: settings.tool === 'cursor' ? 'cursor' : input.tool, color: input.color, size: input.size, lifetimeMs: input.lifetimeMs };
}

interface RecordingStroke { tool: RecordingDrawingTool; color: string; size: number; points: Point[]; lifetimeMs: number; expiresAt?: number }

export class RecordingAnnotationState {
  readonly strokes = new Map<string, RecordingStroke>();

  apply(input: RecordingAnnotationInput, now = performance.now()): void {
    if (input.phase === 'clear') { this.strokes.clear(); return; }
    if (input.phase === 'undo') {
      const last = [...this.strokes.keys()].at(-1);
      if (last) this.strokes.delete(last);
      return;
    }
    if (input.phase === 'start') {
      if (this.strokes.size >= 128) this.strokes.delete(this.strokes.keys().next().value!);
      this.strokes.set(input.strokeId, { tool: input.tool ?? 'pen', color: input.color, size: input.size,
        points: [{ x: input.x, y: input.y }], lifetimeMs: input.lifetimeMs ?? 0 });
      return;
    }
    const stroke = this.strokes.get(input.strokeId);
    if (!stroke || stroke.expiresAt !== undefined) return;
    const point = { x: input.x, y: input.y };
    if (stroke.tool === 'pen' || stroke.tool === 'highlighter') {
      const previous = stroke.points.at(-1);
      if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) >= 0.001) stroke.points.push(point);
      if (stroke.points.length > 4096) stroke.points.splice(1, stroke.points.length - 4096);
    } else stroke.points[1] = point;
    if (input.phase === 'end' && stroke.lifetimeMs) stroke.expiresAt = now + stroke.lifetimeMs;
  }

  prune(now = performance.now()): void {
    for (const [id, stroke] of this.strokes) if (stroke.expiresAt !== undefined && now >= stroke.expiresAt) this.strokes.delete(id);
  }
}

export function drawRecordingAnnotations(context: CanvasRenderingContext2D, state: RecordingAnnotationState, width: number, height: number, now = performance.now()): void {
  state.prune(now);
  for (const stroke of state.strokes.values()) {
    const start = stroke.points[0], end = stroke.points.at(-1)!;
    const startX = start.x * width, startY = start.y * height, endX = end.x * width, endY = end.y * height;
    context.save();
    context.strokeStyle = stroke.color; context.fillStyle = stroke.color;
    context.lineWidth = Math.max(1, stroke.size / 1000 * Math.min(width, height)) * (stroke.tool === 'highlighter' ? 4 : 1);
    context.lineCap = 'round'; context.lineJoin = 'round'; context.globalAlpha = stroke.tool === 'highlighter' ? 0.3 : 1;
    if (stroke.tool === 'rectangle') context.strokeRect(Math.min(startX, endX), Math.min(startY, endY), Math.abs(endX - startX), Math.abs(endY - startY));
    else if (stroke.tool === 'ellipse') {
      context.beginPath(); context.ellipse((startX + endX) / 2, (startY + endY) / 2, Math.abs(endX - startX) / 2, Math.abs(endY - startY) / 2, 0, 0, Math.PI * 2); context.stroke();
    } else if (stroke.tool === 'arrow' || stroke.tool === 'line') {
      context.beginPath(); context.moveTo(startX, startY); context.lineTo(endX, endY); context.stroke();
      if (stroke.tool === 'arrow' && Math.hypot(endX - startX, endY - startY) > 1) {
        const angle = Math.atan2(endY - startY, endX - startX), length = Math.max(10, context.lineWidth * 4);
        context.beginPath(); context.moveTo(endX - length * Math.cos(angle - Math.PI / 6), endY - length * Math.sin(angle - Math.PI / 6));
        context.lineTo(endX, endY); context.lineTo(endX - length * Math.cos(angle + Math.PI / 6), endY - length * Math.sin(angle + Math.PI / 6)); context.stroke();
      }
    } else if (stroke.points.length === 1) {
      context.beginPath(); context.arc(startX, startY, context.lineWidth / 2, 0, Math.PI * 2); context.fill();
    } else {
      context.beginPath(); context.moveTo(startX, startY);
      for (const point of stroke.points.slice(1)) context.lineTo(point.x * width, point.y * height);
      context.stroke();
    }
    context.restore();
  }
}
