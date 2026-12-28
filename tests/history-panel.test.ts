import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as panel from '../src/shared/history-panel.ts';

const area = { x: 0, y: 25, width: 1920, height: 1055 };

test('the compact panel sits top-centre under the menu bar', async () => {
  assert.equal(typeof panel.historyPanelBounds, 'function');
  const bounds = panel.historyPanelBounds(panel.historyPanelSizes.compact, area);
  assert.deepEqual(bounds, { x: 530, y: 37, width: 860, height: 208 });
});

test('the expanded panel keeps the same top edge and stays centred', async () => {
  const compact = panel.historyPanelBounds(panel.historyPanelSizes.compact, area);
  const expanded = panel.historyPanelBounds(panel.historyPanelSizes.expanded, area);
  assert.equal(expanded.y, compact.y, 'growing the panel must not move its top edge');
  assert.equal(expanded.x + expanded.width / 2, compact.x + compact.width / 2);
});

test('a panel never spills past the work area of the display it opens on', async () => {
  const small = { x: 0, y: 0, width: 400, height: 300 };
  const bounds = panel.historyPanelBounds(panel.historyPanelSizes.expanded, small);
  assert.equal(bounds.width, 368, 'the panel keeps a 16px margin on each side');
  assert.equal(bounds.height, 272, 'and a 16px margin below the top inset');
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= small.width);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= small.height);
});

test('a second display gets the same treatment in its own coordinates', async () => {
  const second = { x: 1920, y: 25, width: 1920, height: 1055 };
  assert.deepEqual(panel.historyPanelBounds(panel.historyPanelSizes.compact, second), { x: 2450, y: 37, width: 860, height: 208 });
});

test('an undersized request stops at the smallest readable panel and stays on whole pixels', async () => {
  const bounds = panel.historyPanelBounds({ width: 10, height: 10 }, area);
  assert.deepEqual({ width: bounds.width, height: bounds.height }, { width: 320, height: 150 });
  const odd = panel.historyPanelBounds({ width: 861.4, height: 207.6 }, area);
  assert.equal(Number.isInteger(odd.x) && Number.isInteger(odd.width) && Number.isInteger(odd.height), true);
});
