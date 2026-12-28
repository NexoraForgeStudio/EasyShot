import type { Rect } from './model.js';

// The compact strip shows a row of cards without opening the grid; the expanded panel is the
// four-column browser with the search capsule and the selection bar.
export const historyPanelSizes = {
  compact: { width: 860, height: 208 },
  expanded: { width: 960, height: 600 },
} as const;

const margin = 16;
const topInset = 12;
const minWidth = 320;
const minHeight = 150;

/** Top-centre, like the capture HUD: the panel never covers the Dock or the menu bar. */
export function historyPanelBounds(size: { width: number; height: number }, area: Rect): Rect {
  const room = {
    width: Math.max(0, area.width - 2 * margin),
    height: Math.max(0, area.height - topInset - margin),
  };
  const width = Math.min(room.width, Math.max(minWidth, Math.round(size.width)));
  const height = Math.min(room.height, Math.max(minHeight, Math.round(size.height)));
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + topInset, width, height };
}
