import type { Point, RecordingInput, Rect } from './model.js';

export function parseRecordingInput(value: unknown): RecordingInput {
  if (!value || typeof value !== 'object') throw new Error('输入监控消息无效');
  const v = value as Record<string, unknown>;
  if (v.type === 'zoom') return { type: 'zoom' };
  if (v.type === 'error' && typeof v.error === 'string' && v.error.length <= 500) return { type: 'error', error: v.error };
  if (v.type === 'shortcut' && typeof v.label === 'string' && /^(?:(?:Cmd|Ctrl|Alt)\+)+(?:Shift\+)?(?:[A-Z0-9]|Enter|Tab|Space|Esc|Backspace|Left|Right|Down|Up|Equal|Minus|BracketRight|BracketLeft|Quote|Semicolon|Backslash|Comma|Slash|Period|Backquote)$/.test(v.label)) {
    return { type: 'shortcut', label: v.label };
  }
  if ((v.type === 'pointer' || v.type === 'click') && v.bounds && typeof v.bounds === 'object') {
    const b = v.bounds as Record<string, unknown>;
    if ([v.x,v.y,b.x,b.y,b.width,b.height].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1_000_000)
      && typeof v.x === 'number' && typeof v.y === 'number' && typeof b.x === 'number' && typeof b.y === 'number'
      && typeof b.width === 'number' && typeof b.height === 'number' && b.width > 0 && b.height > 0) {
      return { type: v.type, x: v.x, y: v.y, bounds: { x: b.x,y: b.y,width: b.width,height: b.height } };
    }
  }
  throw new Error('输入监控消息格式不允许');
}

export function zoomViewport(width: number, height: number, pointer: Point, zoom: number): Rect {
  const w = width / zoom, h = height / zoom;
  return { x: Math.max(0,Math.min(width-w,pointer.x*width-w/2)), y: Math.max(0,Math.min(height-h,pointer.y*height-h/2)), width: w,height: h };
}
