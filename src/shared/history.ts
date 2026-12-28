import type { CapturePreferences, HistoryItem, RecordingClip } from './model.js';
import { parseCaptureOptions } from './desktop.ts';

export type MediaHistoryEntry = { kind: 'image'; item: HistoryItem } | { kind: 'recording'; item: RecordingClip };

export function mediaHistory(images: readonly HistoryItem[], recordings: readonly RecordingClip[]): MediaHistoryEntry[] {
  const entries: MediaHistoryEntry[] = [];
  for (const item of images) entries.push({ kind: 'image', item });
  for (const item of recordings) entries.push({ kind: 'recording', item });
  return entries.sort((a, b) => Date.parse(b.item.createdAt) - Date.parse(a.item.createdAt)
    || a.kind.localeCompare(b.kind) || a.item.id.localeCompare(b.item.id));
}

export function defaultCapturePreferences(): CapturePreferences {
  return { capture: { delaySeconds: 0, aspect: 'free', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 0 } };
}

export function parseCapturePreferences(value: unknown): CapturePreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的截图与历史偏好');
  const p = value as Record<string, unknown>, c = p.capture;
  if (!c || typeof c !== 'object' || !('delaySeconds' in c) || !('aspect' in c) || !('snapWindows' in c)) throw new Error('截图默认设置不完整');
  const capture = parseCaptureOptions(c);
  if (!p.retention || typeof p.retention !== 'object') throw new Error('无效的历史保留设置');
  const { maxCount, maxAgeDays } = p.retention as Record<string, unknown>;
  if (typeof maxCount !== 'number' || !Number.isInteger(maxCount) || maxCount < 1 || maxCount > 500) throw new Error('历史保留数量须为 1 至 500 张');
  if (typeof maxAgeDays !== 'number' || !Number.isInteger(maxAgeDays) || maxAgeDays < 0 || maxAgeDays > 3650) throw new Error('历史保留天数须为 0 至 3650 天（0 表示不按时间清理）');
  return { capture, retention: { maxCount, maxAgeDays } };
}
