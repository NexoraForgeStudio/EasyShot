import type { QuickAccessPreferences, Rect } from './model.js';

const panelActions = ['edit', 'copy', 'save', 'pin'] as const;
const anchors = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
const panelDisplays = ['primary', 'follow-capture'] as const;

export function defaultQuickAccessPreferences(): QuickAccessPreferences {
  return {
    size: 'medium', autoCloseSeconds: 0, swipeToDismiss: false, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true,
    actions: [...panelActions], maxEntries: 5, anchor: 'bottom-right',
  };
}

export function parseQuickAccessPreferences(value: unknown): QuickAccessPreferences {
  const defaults = defaultQuickAccessPreferences();
  if (value === undefined) return defaults;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['size', 'autoCloseSeconds', 'swipeToDismiss', 'followCaptureDisplay', 'panelDisplay', 'showOverFullScreen', 'flightAnimation', 'actions', 'maxEntries', 'anchor'].includes(key))
    || !('size' in value) || !('autoCloseSeconds' in value) || !('swipeToDismiss' in value)) throw new Error('快捷浮窗偏好格式无效');
  // `followCaptureDisplay` is retired. The panel now waits on the primary display so a capture taken
  // on another monitor cannot drag the panel out of reach; dropping the old flag is what lets an
  // install that never touched the setting adopt the new home. It is still read, so an existing
  // settings file (or an exported bundle) keeps loading, and it disappears on the next save.
  if ('followCaptureDisplay' in value && typeof value.followCaptureDisplay !== 'boolean') throw new Error('快捷浮窗跟随屏幕、全屏或飞入动画设置无效');
  const { size, autoCloseSeconds, swipeToDismiss } = value;
  if ((size !== 'small' && size !== 'medium' && size !== 'large') || typeof autoCloseSeconds !== 'number'
    || ![0, 5, 10, 30, 60].includes(autoCloseSeconds) || typeof swipeToDismiss !== 'boolean') throw new Error('快捷浮窗尺寸、关闭时间或滑动设置无效');
  // Settings saved before the display/fullscreen/flight options existed keep the newer defaults.
  const panelDisplay = 'panelDisplay' in value ? value.panelDisplay : 'primary';
  const showOverFullScreen = 'showOverFullScreen' in value ? value.showOverFullScreen : true;
  const flightAnimation = 'flightAnimation' in value ? value.flightAnimation : true;
  if (!panelDisplays.includes(panelDisplay as typeof panelDisplays[number]) || typeof showOverFullScreen !== 'boolean' || typeof flightAnimation !== 'boolean') throw new Error('快捷浮窗跟随屏幕、全屏或飞入动画设置无效');
  const actions = 'actions' in value ? value.actions : defaults.actions;
  if (!Array.isArray(actions) || !actions.length || actions.length > panelActions.length
    || new Set(actions).size !== actions.length
    || actions.some(action => !panelActions.includes(action as typeof panelActions[number]))) throw new Error('快捷浮窗动作面板设置无效');
  const maxEntries = 'maxEntries' in value ? value.maxEntries : defaults.maxEntries;
  if (typeof maxEntries !== 'number' || !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 10) throw new Error('快捷浮窗最大条目数须为 1 至 10');
  const anchor = 'anchor' in value ? value.anchor : defaults.anchor;
  if (!anchors.includes(anchor as typeof anchors[number])) throw new Error('快捷浮窗停靠角落设置无效');
  return {
    size, autoCloseSeconds, swipeToDismiss, panelDisplay: panelDisplay as QuickAccessPreferences['panelDisplay'], showOverFullScreen, flightAnimation,
    actions: [...actions] as QuickAccessPreferences['actions'], maxEntries, anchor: anchor as QuickAccessPreferences['anchor'],
  };
}

// Sizes a transparent window around a capture rect and its destination card, and rebases both
// rects into that window so one absolutely-positioned frame can morph between them.
export function quickFlightLayout(from: Rect, to: Rect, padding = 48): { bounds: Rect; from: Rect; to: Rect } | undefined {
  const valid = (rect: Rect) => Number.isFinite(rect.x) && Number.isFinite(rect.y) && rect.width >= 1 && rect.height >= 1;
  if (!valid(from) || !valid(to)) return undefined;
  const left = Math.min(from.x, to.x) - padding, top = Math.min(from.y, to.y) - padding;
  const right = Math.max(from.x + from.width, to.x + to.width) + padding;
  const bottom = Math.max(from.y + from.height, to.y + to.height) + padding;
  const origin = { x: Math.round(left), y: Math.round(top) };
  const rebase = (rect: Rect): Rect => ({ x: Math.round(rect.x - origin.x), y: Math.round(rect.y - origin.y), width: Math.round(rect.width), height: Math.round(rect.height) });
  return { bounds: { ...origin, width: Math.round(right - left), height: Math.round(bottom - top) }, from: rebase(from), to: rebase(to) };
}

// Moves a panel between displays while keeping its relative x/y position, so a right-docked panel
// stays docked on the capture's screen instead of jumping to an absolute corner.
export function quickFollowBounds(previous: Rect, from: Rect, to: Rect): Rect {
  const margin = 8;
  const width = Math.max(1, Math.min(previous.width, to.width - 2 * margin));
  const height = Math.max(1, Math.min(previous.height, to.height - 2 * margin));
  const ratio = (value: number) => Math.max(0, Math.min(1, value));
  const x = from.width > previous.width ? (previous.x - from.x) / (from.width - previous.width) : 0;
  const y = from.height > previous.height ? (previous.y - from.y) / (from.height - previous.height) : 0;
  const place = (origin: number, span: number, reach: number) =>
    Math.max(origin, Math.min(Math.round(origin + margin + ratio(span) * Math.max(0, reach - 2 * margin)), origin + Math.max(0, reach)));
  return {
    x: place(to.x, x, to.width - width),
    y: place(to.y, y, to.height - height),
    width, height,
  };
}

const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function nearestArea(rect: Rect, areas: readonly Rect[]): Rect {
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const distance = (area: Rect): number => {
    const dx = Math.max(area.x - cx, 0, cx - (area.x + area.width));
    const dy = Math.max(area.y - cy, 0, cy - (area.y + area.height));
    return dx * dx + dy * dy;
  };
  return areas.reduce((best, area) => (distance(area) < distance(best) ? area : best));
}

// One drag step for the panel or its collapsed pill. A panel that touches two work areas is clamped
// against their combined rectangle, so the pointer carries it across the seam between two monitors
// instead of pinning it to the edge of the monitor it started on. Away from a seam it stays inside
// the work area it sits on, so a stray fling parks it back on screen rather than off the desktop.
export function quickDragBounds(previous: Rect, dx: number, dy: number, width: number, height: number, areas: readonly Rect[]): Rect {
  const proposed = { x: Math.round(previous.x + dx), y: Math.round(previous.y + dy), width, height };
  if (!areas.length) return proposed;
  const clamp = (area: Rect): Rect => ({
    x: Math.max(area.x, Math.min(proposed.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(proposed.y, area.y + area.height - height)),
    width, height,
  });
  const touching = areas.filter(area => intersects(proposed, area));
  if (touching.length > 1) {
    const left = Math.min(...touching.map(area => area.x)), top = Math.min(...touching.map(area => area.y));
    const right = Math.max(...touching.map(area => area.x + area.width)), bottom = Math.max(...touching.map(area => area.y + area.height));
    const straddled = clamp({ x: left, y: top, width: right - left, height: bottom - top });
    // An L-shaped arrangement leaves a dead corner between the two work areas; never park the panel
    // where no monitor paints it.
    if (areas.some(area => intersects(straddled, area))) return straddled;
  }
  return clamp(nearestArea(proposed, areas));
}

// A display that changed size, scale or position invalidates every absolute coordinate the panel was
// placed with: a panel docked to the corner of a 1024-wide work area would sit in the middle of a
// 1280-wide one. Keep the gap to whichever edge it was closest to instead of the raw offset, so a
// docked panel returns to that corner and a deliberately dragged one stays where the user left it
// relative to the edge it hugged.
export function quickReflowBounds(previous: Rect, from: Rect, to: Rect): Rect {
  const margin = 8;
  const width = Math.max(1, Math.min(previous.width, to.width - 2 * margin));
  const height = Math.max(1, Math.min(previous.height, to.height - 2 * margin));
  const left = previous.x - from.x, right = from.x + from.width - (previous.x + previous.width);
  const top = previous.y - from.y, bottom = from.y + from.height - (previous.y + previous.height);
  const x = left <= right ? to.x + Math.max(margin, left) : to.x + to.width - width - Math.max(margin, right);
  const y = top <= bottom ? to.y + Math.max(margin, top) : to.y + to.height - height - Math.max(margin, bottom);
  return {
    x: Math.round(Math.max(to.x + margin, Math.min(x, to.x + to.width - width - margin))),
    y: Math.round(Math.max(to.y + margin, Math.min(y, to.y + to.height - height - margin))),
    width, height,
  };
}

// The subset of Electron's Display the work-area math needs, so it can be unit-tested without Electron.
export interface WorkAreaDisplay {
  bounds: Rect;
  workArea: Rect;
  scaleFactor: number;
}

// Which edge the Windows taskbar occupies, derived from any monitor whose work area is trimmed.
// Falls back to the default (bottom) when every monitor reports a full work area (all auto-hide).
export function taskbarEdge(displays: readonly WorkAreaDisplay[]): 'top' | 'bottom' | 'left' | 'right' {
  for (const display of displays) {
    const { bounds, workArea } = display;
    if (workArea.y > bounds.y) return 'top';
    if (workArea.x > bounds.x) return 'left';
    if (workArea.height < bounds.height) return 'bottom';
    if (workArea.width < bounds.width) return 'right';
  }
  return 'bottom';
}

// A Windows shell draws every taskbar at the same thickness, so learn it from the largest trim on
// ANY display and reuse it for the displays (secondary / virtual / auto-hide) that report none.
export function taskbarThickness(display: WorkAreaDisplay, displays: readonly WorkAreaDisplay[]): number {
  let learned = 0;
  for (const other of displays) {
    learned = Math.max(learned, other.bounds.height - other.workArea.height, other.bounds.width - other.workArea.width);
  }
  // Nothing can be learned (every taskbar auto-hidden): estimate from the display's DPI.
  return learned > 0 ? learned : Math.round(40 * (display.scaleFactor || 1));
}

// The usable area for the Quick Access panel. `workArea` normally already trims the taskbar, but an
// auto-hide taskbar — or a secondary / virtual display — can report `workArea == bounds`, which would
// anchor the panel to the raw screen edge and hide it under the taskbar. In that case reserve the
// taskbar's edge so the panel stays fully visible on every monitor.
export function resolveWorkArea(display: WorkAreaDisplay, displays: readonly WorkAreaDisplay[]): Rect {
  const { bounds, workArea } = display;
  const trimmed = workArea.x !== bounds.x || workArea.y !== bounds.y
    || workArea.width !== bounds.width || workArea.height !== bounds.height;
  if (trimmed) return workArea;
  const reserve = taskbarThickness(display, displays);
  if (reserve <= 0) return bounds;
  switch (taskbarEdge(displays)) {
    case 'top': return { x: bounds.x, y: bounds.y + reserve, width: bounds.width, height: Math.max(128, bounds.height - reserve) };
    case 'left': return { x: bounds.x + reserve, y: bounds.y, width: Math.max(128, bounds.width - reserve), height: bounds.height };
    case 'right': return { x: bounds.x, y: bounds.y, width: Math.max(128, bounds.width - reserve), height: bounds.height };
    default: return { x: bounds.x, y: bounds.y, width: bounds.width, height: Math.max(128, bounds.height - reserve) };
  }
}

export function quickAccessBounds(size: QuickAccessPreferences['size'], area: Rect, previous?: Rect, anchor: QuickAccessPreferences['anchor'] = 'bottom-right'): Rect {
  // Compact panel: a 12pt inset around the 180pt card, so the thumbnail never stretches wider.
  const sizes = { small: { width: 164, height: 560 }, medium: { width: 204, height: 640 }, large: { width: 244, height: 720 } };
  const gapX = Math.min(8, Math.floor(area.width / 4)), gapY = Math.min(8, Math.floor(area.height / 4));
  const width = Math.min(sizes[size].width, area.width - 2 * gapX), height = Math.min(sizes[size].height, area.height - 2 * gapY);
  const anchoredX = anchor.endsWith('left') ? area.x + gapX : area.x + area.width - width - gapX;
  const anchoredY = anchor.startsWith('top') ? area.y + gapY : area.y + area.height - height - gapY;
  // A panel the user has dragged keeps its place; the anchor decides only where a new panel starts.
  return {
    x: Math.max(area.x + gapX, Math.min(previous?.x ?? anchoredX, area.x + area.width - width - gapX)),
    y: Math.max(area.y + gapY, Math.min(previous?.y ?? anchoredY, area.y + area.height - height - gapY)),
    width, height,
  };
}

export class QuickAccessIdleTimers {
  private remaining = new Map<string, number>();
  private seconds = 0;
  private paused = false;
  private last = 0;
  private advance(now: number): void {
    if (!Number.isFinite(now) || now < this.last) throw new Error('快捷浮窗计时必须使用递增的有效时间');
    if (!this.paused && this.seconds) for (const [id, remaining] of this.remaining) this.remaining.set(id, Math.max(0, remaining - (now - this.last)));
    this.last = now;
  }
  sync(ids: readonly string[], seconds: number, now: number): void {
    this.advance(now);
    const changed = seconds !== this.seconds;
    this.seconds = seconds;
    this.remaining = new Map(ids.map(id => [id, !changed && this.remaining.has(id) ? this.remaining.get(id)! : seconds * 1000]));
  }
  setPaused(paused: boolean, now: number): void { this.advance(now); this.paused = paused; }
  expired(now: number): string[] {
    this.advance(now);
    if (this.paused || !this.seconds) return [];
    const expired = [...this.remaining].filter(([, remaining]) => remaining <= 0).map(([id]) => id);
    for (const id of expired) this.remaining.delete(id);
    return expired;
  }
  nextDelay(now: number): number | undefined {
    this.advance(now);
    if (this.paused || !this.seconds || !this.remaining.size) return undefined;
    return Math.min(...this.remaining.values());
  }
}

export function quickSwipeDismisses(dx: number, dy: number, width: number): boolean {
  return Math.abs(dx) >= Math.max(64, Math.min(120, width * 0.3)) && Math.abs(dx) > Math.abs(dy) * 1.5;
}

export class QuickAccessWheelSwipe {
  private distance = 0;
  private last = -Infinity;
  private blocked = false;
  advance(dx: number, dy: number, mode: number, width: number, height: number, now: number): boolean {
    if (now - this.last > 250) { this.distance = 0; this.blocked = false; }
    this.last = now;
    const horizontal = dx * (mode === 1 ? 16 : mode === 2 ? width : 1);
    const vertical = dy * (mode === 1 ? 16 : mode === 2 ? height : 1);
    if (Math.abs(horizontal) <= Math.abs(vertical) * 1.5) { this.distance = 0; return false; }
    if (this.blocked) return false;
    this.distance += horizontal;
    if (!quickSwipeDismisses(this.distance, 0, width)) return false;
    this.blocked = true;
    return true;
  }
}
