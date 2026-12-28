import type { MediaHistoryEntry } from './history.js';

export type HistoryKind = 'all' | 'image' | 'recording';
export type HistorySpan = 'all' | '24h' | '7d' | '30d';
export interface HistoryQuery { kind: HistoryKind; span: HistorySpan; query: string }
export type HistorySort = 'newest' | 'oldest' | 'name';
export type HistoryGrouping = 'none' | 'date' | 'kind';

export function sortHistory(entries: readonly MediaHistoryEntry[], sort: HistorySort): MediaHistoryEntry[] {
  return [...entries].sort((first, second) => {
    const byDate = Date.parse(second.item.createdAt) - Date.parse(first.item.createdAt);
    return (sort === 'name' ? historyTitle(first).localeCompare(historyTitle(second), undefined, { numeric: true, sensitivity: 'base' })
      : sort === 'oldest' ? -byDate : byDate) || first.kind.localeCompare(second.kind) || first.item.id.localeCompare(second.item.id);
  });
}

export function groupHistory(entries: readonly MediaHistoryEntry[], grouping: HistoryGrouping): { key: string; entries: MediaHistoryEntry[] }[] {
  const groups = new Map<string, MediaHistoryEntry[]>();
  for (const entry of entries) {
    const key = grouping === 'kind' ? entry.kind : grouping === 'date'
      ? String(new Date(entry.item.createdAt).setHours(0, 0, 0, 0)) : 'all';
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const result = [...groups].map(([key, entries]) => ({ key, entries }));
  if (grouping === 'date') result.sort((first, second) => Number(second.key) - Number(first.key));
  if (grouping === 'kind') result.sort((first, second) => first.key.localeCompare(second.key));
  return result;
}

const spanMillis: Record<Exclude<HistorySpan, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

// The compact panel is a glance, not a browser; ten cards is what fits the carousel without scrolling.
export const compactHistoryCount = 10;

export function historyTitle(entry: MediaHistoryEntry): string {
  return entry.kind === 'image' ? entry.item.name : entry.item.name ?? entry.item.id;
}

/** Newest first, as the caller supplied it; the entry list already carries that order. */
export function browseHistory(entries: readonly MediaHistoryEntry[], query: HistoryQuery, now: number): MediaHistoryEntry[] {
  const text = query.query.trim().toLowerCase();
  const oldest = query.span === 'all' ? -Infinity : now - spanMillis[query.span];
  return entries.filter(entry => (query.kind === 'all' || entry.kind === query.kind)
    && Date.parse(entry.item.createdAt) >= oldest
    && (!text || historyTitle(entry).toLowerCase().includes(text)));
}

export function compactHistory(entries: readonly MediaHistoryEntry[]): MediaHistoryEntry[] {
  return entries.slice(0, compactHistoryCount);
}

export function selectCard(ids: readonly string[], index: number): string[] {
  const id = ids[index];
  return id === undefined ? [] : [id];
}

/** The run between the anchor and the click, added to what is already held. */
export function selectRange(selected: readonly string[], ids: readonly string[], from: number, to: number): string[] {
  const start = Math.max(0, Math.min(from, to, ids.length - 1));
  const end = Math.max(0, Math.min(Math.max(from, to), ids.length - 1));
  return [...new Set([...selected, ...ids.slice(start, end + 1)])];
}

export function moveFocus(index: number, delta: number, count: number): number {
  if (!count) return -1;
  if (index < 0) return delta > 0 ? 0 : count - 1;
  return Math.max(0, Math.min(count - 1, index + delta));
}

/** A checkbox toggles one card; the anchor stays where it was so a later shift-click still spans. */
export function toggleCard(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id];
}

export interface Box { left: number; top: number; right: number; bottom: number }
export interface BoxedCard extends Box { id: string }

/** The rectangle swept by the pointer, dragged in any direction. */
export function marqueeBox(start: { x: number; y: number }, end: { x: number; y: number }): Box {
  return { left: Math.min(start.x, end.x), top: Math.min(start.y, end.y), right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y) };
}

/** Cards the sweep touches at all — a box that merely grazes a corner still picks the card up. */
export function cardsInBox(box: Box, cards: readonly BoxedCard[], held: readonly string[] = []): string[] {
  const touched = cards
    .filter(card => card.left < box.right && card.right > box.left && card.top < box.bottom && card.bottom > box.top)
    .map(card => card.id);
  return [...new Set([...held, ...touched])];
}
