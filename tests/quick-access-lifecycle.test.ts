import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function lifecycle() {
  assert.equal(existsSync(new URL('../src/shared/quick-access.ts', import.meta.url)), true, 'shared Quick Access lifecycle contracts are required');
  return import('../src/shared/quick-access.ts');
}

const panelDefaults = { actions: ['edit', 'copy', 'save', 'pin'], maxEntries: 5, anchor: 'bottom-right' };

test('lifecycle defaults keep the panel home on the primary display while older settings migrate', async () => {
  const { parseQuickAccessPreferences } = await lifecycle();
  assert.deepEqual(parseQuickAccessPreferences(undefined), { size: 'medium', autoCloseSeconds: 0, swipeToDismiss: false, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, ...panelDefaults });
  for (const size of ['small', 'medium', 'large']) for (const seconds of [0, 5, 10, 30, 60]) {
    assert.deepEqual(parseQuickAccessPreferences({ size, autoCloseSeconds: seconds, swipeToDismiss: true }),
      { size, autoCloseSeconds: seconds, swipeToDismiss: true, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, ...panelDefaults });
    assert.deepEqual(parseQuickAccessPreferences({ size, autoCloseSeconds: seconds, swipeToDismiss: false, panelDisplay: 'follow-capture', showOverFullScreen: false, flightAnimation: false }),
      { size, autoCloseSeconds: seconds, swipeToDismiss: false, panelDisplay: 'follow-capture', showOverFullScreen: false, flightAnimation: false, ...panelDefaults });
  }
  // The retired `followCaptureDisplay` flag is still readable so an existing settings file loads; it
  // never turns following back on, because inheriting it would restore the display-hopping default.
  assert.equal(parseQuickAccessPreferences({ size: 'medium', autoCloseSeconds: 0, swipeToDismiss: false, followCaptureDisplay: true }).panelDisplay, 'primary');
  for (const value of [null, [], {}, { size: 'giant', autoCloseSeconds: 5, swipeToDismiss: true },
    { size: 'medium', autoCloseSeconds: 5.1, swipeToDismiss: true }, { size: 'medium', autoCloseSeconds: 1, swipeToDismiss: true },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: 'yes' },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, panelDisplay: 'capture' },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, followCaptureDisplay: 'yes' },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, showOverFullScreen: 1 },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, flightAnimation: 'yes' },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, actions: [] },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, actions: ['edit', 'edit'] },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, actions: ['edit', 'delete'] },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, actions: ['edit', 'copy', 'save', 'pin', 'edit'] },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, maxEntries: 0 },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, maxEntries: 11 },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, maxEntries: 2.5 },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, anchor: 'center' },
    { size: 'medium', autoCloseSeconds: 5, swipeToDismiss: true, unknown: 1 }]) {
    assert.throws(() => parseQuickAccessPreferences(value), /浮窗/);
  }
});

test('action panel, entry limit and corner anchor accept explicit values and older files keep the defaults', async () => {
  const { parseQuickAccessPreferences, quickAccessBounds } = await lifecycle();
  const explicit = parseQuickAccessPreferences({ size: 'small', autoCloseSeconds: 10, swipeToDismiss: true, actions: ['copy', 'pin'], maxEntries: 9, anchor: 'top-left' });
  assert.deepEqual(explicit, { size: 'small', autoCloseSeconds: 10, swipeToDismiss: true, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, actions: ['copy', 'pin'], maxEntries: 9, anchor: 'top-left' });
  // Mutating the parsed array must not leak into a later parse result.
  explicit.actions.push('edit');
  assert.deepEqual(parseQuickAccessPreferences(undefined).actions, ['edit', 'copy', 'save', 'pin']);
  const area = { x: 0, y: 24, width: 1280, height: 696 };
  assert.deepEqual(quickAccessBounds('medium', area, undefined, 'top-left'), { x: 8, y: 32, width: 204, height: 640 });
  assert.deepEqual(quickAccessBounds('medium', area, undefined, 'top-right'), { x: 1068, y: 32, width: 204, height: 640 });
  assert.deepEqual(quickAccessBounds('medium', area, undefined, 'bottom-left'), { x: 8, y: 72, width: 204, height: 640 });
  assert.deepEqual(quickAccessBounds('medium', area, undefined, 'bottom-right'), { x: 1068, y: 72, width: 204, height: 640 });
  // A dragged panel keeps its own position whatever the anchor says.
  assert.deepEqual(quickAccessBounds('medium', area, { x: 300, y: 60, width: 204, height: 640 }, 'top-right'), { x: 300, y: 60, width: 204, height: 640 });
  // Clamping applies to anchored corners too.
  assert.deepEqual(quickAccessBounds('large', { x: -1600, y: 0, width: 1600, height: 900 }, undefined, 'top-left'), { x: -1592, y: 8, width: 244, height: 720 });
  // Each preset leaves a 12pt inset, so the card itself is 180pt wide on the medium preset.
  for (const [size, width] of [['small', 164], ['medium', 204], ['large', 244]] as const) {
    assert.deepEqual(quickAccessBounds(size, area, undefined, 'top-left'), { x: 8, y: 32, width, height: quickAccessBounds(size, area).height });
  }
});

test('a flight window frames both rects and rebases them onto its own content', async () => {
  const { quickFlightLayout } = await lifecycle();
  const layout = quickFlightLayout({ x: 200, y: 120, width: 480, height: 300 }, { x: 948, y: 300, width: 296, height: 160 });
  assert.ok(layout);
  assert.deepEqual(layout.bounds, { x: 152, y: 72, width: 1140, height: 436 });
  assert.deepEqual(layout.from, { x: 48, y: 48, width: 480, height: 300 });
  assert.deepEqual(layout.to, { x: 796, y: 228, width: 296, height: 160 });
  // Both padded edges stay reachable for the arc, shadow and the panel's own rounding.
  assert.equal(layout.bounds.width - layout.to.x - layout.to.width, 48);
  assert.equal(layout.bounds.height - layout.to.y - layout.to.height, 48);
  assert.equal(quickFlightLayout({ x: 0, y: 0, width: 0, height: 10 }, { x: 1, y: 1, width: 2, height: 2 }), undefined);
  assert.equal(quickFlightLayout({ x: Number.NaN, y: 0, width: 4, height: 4 }, { x: 1, y: 1, width: 2, height: 2 }), undefined);
});

test('a dragged panel crosses the seam between two displays instead of sticking to one screen', async () => {
  const { quickDragBounds } = await lifecycle();
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const external = { x: 1920, y: 0, width: 2560, height: 1400 };
  const areas = [primary, external];
  const pill = { x: 1800, y: 600, width: 120, height: 40 };
  // The reported regression: the pill sat against the right edge of the secondary screen and the
  // clamp of that screen's work area stopped it, so it could never be carried back to the primary.
  assert.deepEqual(quickDragBounds(pill, 40, 0, 120, 40, areas), { x: 1840, y: 600, width: 120, height: 40 });
  let bounds = pill;
  for (let step = 0; step < 40; step++) bounds = quickDragBounds(bounds, 20, 0, 120, 40, areas);
  assert.equal(bounds.x, 2600, 'the pill must be able to travel onto the neighbouring work area');
  for (let step = 0; step < 40; step++) bounds = quickDragBounds(bounds, -20, 0, 120, 40, areas);
  assert.equal(bounds.x, 1800, 'and back again, which is what dragging it home looks like');
  // A fling is still stopped at the outermost edge, so the panel can never be parked off the desktop.
  assert.deepEqual(quickDragBounds({ x: 100, y: 600, width: 120, height: 40 }, -5000, 0, 120, 40, areas), { x: 0, y: 600, width: 120, height: 40 });
  assert.deepEqual(quickDragBounds({ x: 1800, y: 600, width: 120, height: 40 }, 5000, 5000, 120, 40, areas), { x: 4360, y: 1360, width: 120, height: 40 });
  // A single display keeps the plain clamp, so the pill stays whole on the only screen there is.
  assert.deepEqual(quickDragBounds({ x: 1800, y: 600, width: 120, height: 40 }, 5000, 0, 120, 40, [primary]), { x: 1800, y: 600, width: 120, height: 40 });
  // No display at all (a headless or mid-reconfiguration moment) never teleports the panel.
  assert.deepEqual(quickDragBounds(pill, 7, -9, 120, 40, []), { x: 1807, y: 591, width: 120, height: 40 });
});

test('following a capture moves the panel between displays while keeping its relative corner', async () => {
  const { quickFollowBounds } = await lifecycle();
  const primary = { x: 0, y: 24, width: 1280, height: 696 };
  const external = { x: -1600, y: 0, width: 1600, height: 900 };
  const docked = { x: 1068, y: 72, width: 204, height: 640 };
  assert.deepEqual(quickFollowBounds(docked, primary, external), { x: -222, y: 217, width: 204, height: 640 });
  // A display smaller than the panel clamps it inside without a negative reachable span.
  for (const to of [external, { x: 0, y: 0, width: 300, height: 200 }, { x: 100, y: 50, width: 10, height: 8 }]) {
    const next = quickFollowBounds({ x: 5000, y: -5000, ...docked }, primary, to);
    assert.ok(next.width >= 1 && next.height >= 1);
    assert.ok(next.x >= to.x && next.x < to.x + to.width && next.y >= to.y && next.y < to.y + to.height);
  }
});

test('preset bounds preserve default geometry and clamp remembered positions on negative, removed and tiny work areas', async () => {
  const { quickAccessBounds } = await lifecycle();
  assert.deepEqual(quickAccessBounds('medium', { x: 0, y: 24, width: 1280, height: 696 }), { x: 1068, y: 72, width: 204, height: 640 });
  const negative = { x: -1600, y: -200, width: 1600, height: 900 };
  for (const size of ['small', 'medium', 'large'] as const) {
    for (const previous of [undefined, { x: -3000, y: 3000, width: 400, height: 720 }, { x: 6000, y: -6000, width: 320, height: 640 }]) {
      for (const area of [negative, { x: 0, y: 0, width: 800, height: 600 }, { x: -5, y: -5, width: 10, height: 8 }]) {
        const bounds = quickAccessBounds(size, area, previous);
        assert.ok(bounds.width > 0 && bounds.height > 0);
        assert.ok(bounds.x >= area.x && bounds.y >= area.y);
        assert.ok(bounds.x + bounds.width <= area.x + area.width);
        assert.ok(bounds.y + bounds.height <= area.y + area.height);
      }
    }
  }
});

test('a resized or rescaled display returns a docked panel to its corner instead of stranding it mid-screen', async () => {
  const { quickReflowBounds } = await lifecycle();
  const small = { x: 0, y: 0, width: 1024, height: 728 }, large = { x: 0, y: 0, width: 1280, height: 752 };
  // The reported regression: a panel placed on a 1024-wide work area kept its raw x after the
  // display grew, so it opened in the middle of the desktop instead of the docked corner.
  assert.deepEqual(quickReflowBounds({ x: 812, y: 549, width: 204, height: 172 }, small, large), { x: 1068, y: 572, width: 204, height: 172 });
  assert.deepEqual(quickReflowBounds({ x: 812, y: 80, width: 204, height: 640 }, small, large), { x: 1068, y: 104, width: 204, height: 640 });
  // Shrinking keeps the same edge gap rather than pushing the panel off the smaller screen.
  assert.deepEqual(quickReflowBounds({ x: 1068, y: 104, width: 204, height: 640 }, large, small), { x: 812, y: 80, width: 204, height: 640 });
  // A panel hugging the left edge stays on the left; a dragged one keeps the edge it was nearer.
  assert.deepEqual(quickReflowBounds({ x: 8, y: 40, width: 204, height: 172 }, small, large), { x: 8, y: 40, width: 204, height: 172 });
  assert.deepEqual(quickReflowBounds({ x: 300, y: 120, width: 204, height: 172 }, small, large), { x: 300, y: 120, width: 204, height: 172 });
  // A display smaller than the panel still yields a fully reachable rectangle.
  for (const to of [{ x: 0, y: 0, width: 300, height: 200 }, { x: 1920, y: 0, width: 1600, height: 900 }]) {
    const next = quickReflowBounds({ x: 812, y: 549, width: 204, height: 172 }, small, to);
    assert.ok(next.width >= 1 && next.height >= 1);
    assert.ok(next.x >= to.x && next.x + next.width <= to.x + to.width);
    assert.ok(next.y >= to.y && next.y + next.height <= to.y + to.height);
  }
});

test('per-entry expiry is exact, independent of new arrivals and disabled by default', async () => {
  const { QuickAccessIdleTimers } = await lifecycle(), timers = new QuickAccessIdleTimers();
  timers.sync(['a'], 0, 0); assert.equal(timers.nextDelay(100000), undefined); assert.deepEqual(timers.expired(100000), []);
  timers.sync(['a'], 5, 100000);
  assert.equal(timers.nextDelay(104999), 1); assert.deepEqual(timers.expired(104999), []);
  timers.sync(['a', 'b'], 5, 104999);
  assert.deepEqual(timers.expired(105000), ['a']);
  assert.equal(timers.nextDelay(105000), 4999);
  assert.deepEqual(timers.expired(109999), ['b']);
  assert.equal(timers.nextDelay(109999), undefined);
});

test('hover, focus, playback, operations and capture can suspend the clock without consuming remaining lifetime', async () => {
  const { QuickAccessIdleTimers } = await lifecycle(), timers = new QuickAccessIdleTimers();
  timers.sync(['a'], 5, 0); timers.setPaused(true, 1500);
  assert.equal(timers.nextDelay(60000), undefined); assert.deepEqual(timers.expired(60000), []);
  timers.setPaused(false, 100000);
  assert.equal(timers.nextDelay(100000), 3500);
  assert.deepEqual(timers.expired(103499), []); assert.deepEqual(timers.expired(103500), ['a']);
  timers.sync(['restored'], 5, 103500);
  assert.equal(timers.nextDelay(103500), 5000);
  timers.sync(['restored'], 10, 103500);
  assert.equal(timers.nextDelay(103500), 10000);
  timers.sync([], 10, 103501); assert.equal(timers.nextDelay(103501), undefined);
});

test('swipes require deliberate horizontal distance and momentum dismisses at most one item per gesture', async () => {
  const { quickSwipeDismisses, QuickAccessWheelSwipe } = await lifecycle();
  assert.equal(quickSwipeDismisses(100, 5, 300), true);
  assert.equal(quickSwipeDismisses(-100, 5, 300), true);
  assert.equal(quickSwipeDismisses(63, 0, 200), false);
  assert.equal(quickSwipeDismisses(100, 90, 300), false);
  const gesture = new QuickAccessWheelSwipe();
  assert.equal(gesture.advance(40, 1, 0, 300, 600, 0), false);
  assert.equal(gesture.advance(60, 1, 0, 300, 600, 10), true);
  for (let at = 20; at <= 1000; at += 20) assert.equal(gesture.advance(120, 0, 0, 300, 600, at), false);
  assert.equal(gesture.advance(-10, 0, 1, 300, 600, 1300), true);
  assert.equal(gesture.advance(1, 0, 2, 300, 600, 1600), true);
  assert.equal(gesture.advance(200, 400, 0, 300, 600, 1900), false);
});
