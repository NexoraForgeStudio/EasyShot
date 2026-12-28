import type { RecordingProjectEvent, RecordingSegment, RecordingShortcutAppearance, Rect } from './model.js';
import { parseRecordingInput } from './recording-effects.ts';

export interface RecordingShortcutAtlas {
  png: Uint8Array;
  width: number;
  height: number;
  labels: string[];
  boxes: Rect[];
}

export function parseRecordingShortcutAppearance(value: unknown): RecordingShortcutAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('快捷键外观无效');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !['position', 'size', 'theme'].includes(key))
    || (v.position !== 'top-left' && v.position !== 'top-center' && v.position !== 'top-right'
      && v.position !== 'bottom-left' && v.position !== 'bottom-center' && v.position !== 'bottom-right')
    || typeof v.size !== 'number' || !Number.isInteger(v.size) || v.size < 12 || v.size > 64
    || (v.theme !== 'dark' && v.theme !== 'light')) throw new Error('快捷键提示须为六种边缘位置、12–64 整数字号及浅色／深色样式');
  return { position: v.position, size: v.size, theme: v.theme };
}
export function recordingShortcutLabels(events: readonly RecordingProjectEvent[]): string[] {
  const labels = [...new Set(events.flatMap(event => {
    if (event.type !== 'shortcut') return [];
    parseRecordingInput({ type: 'shortcut', label: event.label }); return [event.label];
  }))];
  if (labels.length > 64) throw new Error('独立快捷键图层最多支持 64 种不同组合，请减少片段或保留原片效果');
  return labels;
}
export function recordingShortcutPath(events: readonly RecordingProjectEvent[], segments: readonly RecordingSegment[]) {
  const boundaries = events.filter(event => event.type === 'shortcut' || event.type === 'pause');
  return (time: number): string | null => {
    const segment = segments.find(segment => time >= segment.start && time < segment.end);
    if (!segment) return null;
    let low = 0, high = boundaries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (boundaries[middle].at <= time) low = middle + 1; else high = middle;
    }
    const event = boundaries[low - 1];
    return event?.type === 'shortcut' && event.at >= segment.start && time - event.at < 1600 ? event.label : null;
  };
}
export function recordingShortcutBox(video: { width: number; height: number }, appearance: RecordingShortcutAppearance, textWidth: number): Rect {
  const margin = Math.max(8, Math.round(video.width * .02)), width = Math.min(video.width - margin * 2, Math.ceil(textWidth) + 24), height = appearance.size + 20;
  if (!Number.isFinite(textWidth) || textWidth < 0 || width < 16 || height > video.height - margin * 2) throw new Error('快捷键字号超过画面可用范围，请减小字号或增大输出尺寸');
  const x = appearance.position.endsWith('left') ? margin : appearance.position.endsWith('right') ? video.width - margin - width : Math.round((video.width - width) / 2);
  return { x, y: appearance.position.startsWith('top') ? margin : video.height - margin - height, width, height };
}
export function drawRecordingShortcut(context: CanvasRenderingContext2D, appearance: RecordingShortcutAppearance, label: string, box: Rect): void {
  context.save();
  context.fillStyle = appearance.theme === 'dark' ? '#101c22dd' : '#f7f8faf0';
  context.beginPath(); context.roundRect(box.x, box.y, box.width, box.height, 8); context.fill();
  context.font = `600 ${appearance.size}px system-ui`; context.textBaseline = 'middle'; context.textAlign = 'center';
  context.fillStyle = appearance.theme === 'dark' ? '#ffffff' : '#172727';
  context.fillText(label, box.x + box.width / 2, box.y + box.height / 2, box.width - 12); context.restore();
}
