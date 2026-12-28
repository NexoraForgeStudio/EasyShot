import type { RecordingProgress, Rect } from './model.ts';
import { MAX_RECORDING_MS } from './media.ts';

export const RECORDING_HUD_SIZE = { width: 820, height: 96 } as const;

function contains(area: Rect, point: { x: number; y: number }): boolean {
  return point.x >= area.x && point.x < area.x + area.width && point.y >= area.y && point.y < area.y + area.height;
}

export function recordingControlBounds(workAreas: Rect[], capture?: Rect): Rect {
  const { width, height } = RECORDING_HUD_SIZE, margin = 16, bottom = 24;
  const usable = workAreas.filter(area => area.width >= width + margin * 2 && area.height >= height + margin * 2);
  const center = capture ? { x: capture.x + capture.width / 2, y: capture.y + capture.height / 2 } : undefined;
  const host = (center && usable.find(area => contains(area, center))) ?? usable[0];
  if (!host) {
    const area = workAreas[0] ?? { x: 0, y: 0, width: width + margin * 2, height: height + margin * 2 };
    const fittedWidth = Math.min(width, Math.max(1, area.width - margin * 2));
    const fittedHeight = Math.min(height, Math.max(1, area.height - margin * 2));
    return { x: area.x + Math.round((area.width - fittedWidth) / 2), y: Math.max(area.y, area.y + area.height - fittedHeight - bottom), width: fittedWidth, height: fittedHeight };
  }
  return {
    x: host.x + Math.round((host.width - width) / 2),
    y: host.y + host.height - height - bottom,
    width, height,
  };
}

export function parseRecordingProgress(value: unknown): RecordingProgress {
  if (!value || typeof value !== 'object' || !('state' in value) || !('elapsedMs' in value)
    || (value.state !== 'preparing' && value.state !== 'recording' && value.state !== 'paused' && value.state !== 'finishing')
    || typeof value.elapsedMs !== 'number' || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs > MAX_RECORDING_MS) throw new Error('无效的录制状态');
  if ('inputUnavailable' in value && typeof value.inputUnavailable !== 'boolean') throw new Error('无效的录制状态');
  return { state: value.state, elapsedMs: value.elapsedMs, ...('inputUnavailable' in value ? { inputUnavailable: value.inputUnavailable as boolean } : {}) };
}

export function recordingDimBands(display: Rect, selection: Rect): Rect[] {
  const left = Math.max(display.x, selection.x);
  const top = Math.max(display.y, selection.y);
  const right = Math.min(display.x + display.width, selection.x + selection.width);
  const bottom = Math.min(display.y + display.height, selection.y + selection.height);
  if (right <= left || bottom <= top) return [{ ...display }];
  return [
    { x: display.x, y: display.y, width: display.width, height: top - display.y },
    { x: display.x, y: bottom, width: display.width, height: display.y + display.height - bottom },
    { x: display.x, y: top, width: left - display.x, height: bottom - top },
    { x: right, y: top, width: display.x + display.width - right, height: bottom - top },
  ].filter(band => band.width > 0 && band.height > 0);
}
