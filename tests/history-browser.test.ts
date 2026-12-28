import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as browser from '../src/shared/history-browser.ts';
import type { MediaHistoryEntry } from '../src/shared/history.ts';
import type { HistoryItem, RecordingClip } from '../src/shared/model.ts';

const image = (id: string, createdAt: string, name = `${id}.png`): MediaHistoryEntry =>
  ({ kind: 'image', item: { id, createdAt, name, width: 100, height: 80, thumbnail: `t:${id}` } satisfies HistoryItem });
const clip = (id: string, createdAt: string, name?: string): MediaHistoryEntry =>
  ({ kind: 'recording', item: { id, createdAt, durationMs: 4_000, bytes: 1_000, ...(name ? { name } : {}) } satisfies RecordingClip });

const day = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-05-01T12:00:00Z');
const at = (ago: number) => new Date(now - ago).toISOString();

const entries = (): MediaHistoryEntry[] => [
  image('today', at(2 * 60 * 60 * 1000), '登录页 login.png'),
  clip('yesterday', at(day), '产品演示.webm'),
  image('last-week', at(5 * day), '发票.png'),
  clip('old', at(40 * day)),
  image('ancient', at(400 * day), '旧截图.png'),
];

test('Finder ordering is numeric, chronological, stable across kinds and never rewrites the input', () => {
  const all = [image('ten', at(day), 'Shot 10.png'), image('two', at(0), 'Shot 2.png'), clip('demo', at(2 * day), 'Demo.webm')];
  assert.deepEqual(browser.sortHistory(all, 'name').map(entry => entry.item.id), ['demo', 'two', 'ten']);
  assert.deepEqual(browser.sortHistory(all, 'newest').map(entry => entry.item.id), ['two', 'ten', 'demo']);
  assert.deepEqual(browser.sortHistory(all, 'oldest').map(entry => entry.item.id), ['demo', 'ten', 'two']);
  assert.deepEqual(all.map(entry => entry.item.id), ['ten', 'two', 'demo']);
  assert.deepEqual(browser.sortHistory([clip('a', at(0)), image('z', at(0))], 'newest').map(entry => entry.kind), ['image', 'recording']);
});

test('Finder groups by local date or media kind and keeps the chosen order inside each group', () => {
  const morning = new Date(2026, 10, 2, 8).toISOString(), evening = new Date(2026, 10, 2, 20).toISOString(), yesterday = new Date(2026, 10, 1, 20).toISOString();
  const all = [image('old', yesterday, 'A'), image('evening', evening, 'Y'), clip('morning', morning, 'Z')];
  const byDate = browser.groupHistory(browser.sortHistory(all, 'name'), 'date');
  assert.deepEqual(byDate.map(group => group.entries.map(entry => entry.item.id)), [['evening', 'morning'], ['old']]);
  assert.equal(Number(byDate[0].key), new Date(2026, 10, 2).getTime());
  assert.deepEqual(browser.groupHistory(all, 'kind').map(group => [group.key, group.entries.length]), [['image', 2], ['recording', 1]]);
  assert.deepEqual(browser.groupHistory(all, 'none').map(group => group.entries), [all]);
  assert.deepEqual(browser.groupHistory([], 'date'), []);
});

test('browsing keeps the newest-first order and answers an unfiltered query with everything', async () => {
  assert.equal(typeof browser.browseHistory, 'function');
  const all = entries();
  assert.deepEqual(browser.browseHistory(all, { kind: 'all', span: 'all', query: '' }, now).map(e => e.item.id),
    ['today', 'yesterday', 'last-week', 'old', 'ancient']);
  assert.deepEqual(all.map(e => e.item.id), ['today', 'yesterday', 'last-week', 'old', 'ancient'], 'browsing never rewrites the list it was given');
});

test('the type pills narrow to one kind without losing the time window or the search', async () => {
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'image', span: 'all', query: '' }, now).map(e => e.item.id),
    ['today', 'last-week', 'ancient']);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'recording', span: 'all', query: '' }, now).map(e => e.item.id),
    ['yesterday', 'old']);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'recording', span: '30d', query: '' }, now).map(e => e.item.id),
    ['yesterday']);
});

test('the time window keeps its own boundary instant and drops anything older', async () => {
  const edge = image('edge', at(day * 7));
  const list = [entries()[0], edge, ...entries().slice(1)];
  assert.deepEqual(browser.browseHistory(list, { kind: 'image', span: '7d', query: '' }, now).map(e => e.item.id),
    ['today', 'edge', 'last-week'], 'exactly seven days old still counts as this week');
  assert.deepEqual(browser.browseHistory(list, { kind: 'image', span: '24h', query: '' }, now).map(e => e.item.id),
    ['today']);
  assert.deepEqual(browser.browseHistory(list, { kind: 'image', span: '30d', query: '' }, now).map(e => e.item.id),
    ['today', 'edge', 'last-week']);
});

test('a search matches the name in either writing, ignores case and treats blanks as no search', async () => {
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'all', span: 'all', query: 'LOG' }, now).map(e => e.item.id), ['today']);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'all', span: 'all', query: ' 登录页 ' }, now).map(e => e.item.id), ['today']);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'all', span: 'all', query: '演示' }, now).map(e => e.item.id), ['yesterday']);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'all', span: 'all', query: '不存在的名字' }, now), []);
  assert.deepEqual(browser.browseHistory(entries(), { kind: 'all', span: 'all', query: '   ' }, now).length, 5, 'spaces alone are not a search');
});

test('a recording without a name is still findable and still shows something', async () => {
  const unnamed = clip('anon', at(day));
  assert.equal(browser.historyTitle(unnamed), 'anon');
  assert.deepEqual(browser.browseHistory([unnamed], { kind: 'all', span: 'all', query: 'anon' }, now).map(e => e.item.id), ['anon']);
  assert.equal(browser.historyTitle(image('a', at(day), 'a.png')), 'a.png');
});

test('the compact panel shows the newest ten and no more', async () => {
  assert.equal(typeof browser.compactHistory, 'function');
  const many = Array.from({ length: 14 }, (_, index) => image(`i${index}`, at(index * 60 * 1000)));
  assert.deepEqual(browser.compactHistory(many).map(e => e.item.id), many.slice(0, 10).map(e => e.item.id));
  assert.deepEqual(browser.compactHistory(entries()).length, 5);
  assert.deepEqual(browser.compactHistory([]), []);
});

test('a plain click selects one card and replaces whatever the shift-key had built up', async () => {
  assert.deepEqual(browser.selectCard(['a', 'b', 'c'], 2), ['c']);
  assert.deepEqual(browser.selectCard(['a', 'b', 'c'], 0), ['a']);
  assert.deepEqual(browser.selectCard(['a', 'b'], 9), [], 'a card that vanished under the cursor selects nothing');
});

test('shift-click adds the whole run between the anchor and the click, in either direction', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(browser.selectRange([], ids, 1, 3), ['b', 'c', 'd']);
  assert.deepEqual(browser.selectRange([], ids, 3, 1), ['b', 'c', 'd'], 'dragging the range backwards gives the same run');
  assert.deepEqual(browser.selectRange(['z'], ids, 0, 1), ['z', 'a', 'b'], 'an earlier selection survives a new range');
  assert.deepEqual(browser.selectRange(['b', 'c'], ids, 1, 2), ['b', 'c'], 'repeating a range does not duplicate it');
  assert.deepEqual(browser.selectRange(['a'], ids, 0, 99), ['a', 'b', 'c', 'd', 'e']);
});

test('a checkbox toggles one card without touching the rest', async () => {
  assert.deepEqual(browser.toggleCard([], 'a'), ['a']);
  assert.deepEqual(browser.toggleCard(['a', 'b'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(browser.toggleCard(['a', 'b'], 'a'), ['b'], 'unchecking keeps the order of the rest');
  assert.deepEqual(browser.toggleCard(['a'], 'a'), []);
});

test('the sweep box is normalised whichever way the pointer travels', async () => {
  assert.deepEqual(browser.marqueeBox({ x: 10, y: 20 }, { x: 4, y: 60 }), { left: 4, top: 20, right: 10, bottom: 60 });
  assert.deepEqual(browser.marqueeBox({ x: 4, y: 60 }, { x: 10, y: 20 }), { left: 4, top: 20, right: 10, bottom: 60 });
});

test('a sweep picks up every card it touches and keeps what was already held', async () => {
  const cards = [
    { id: 'a', left: 0, top: 0, right: 100, bottom: 100 },
    { id: 'b', left: 120, top: 0, right: 220, bottom: 100 },
    { id: 'c', left: 0, top: 120, right: 100, bottom: 220 },
  ];
  const box = browser.marqueeBox({ x: 90, y: 50 }, { x: 130, y: 150 });
  assert.deepEqual(browser.cardsInBox(box, cards), ['a', 'b', 'c'], 'grazing a corner is enough');
  assert.deepEqual(browser.cardsInBox(browser.marqueeBox({ x: 200, y: 20 }, { x: 210, y: 30 }), cards), ['b']);
  assert.deepEqual(browser.cardsInBox(browser.marqueeBox({ x: 105, y: 0 }, { x: 115, y: 220 }), cards), [], 'the gutter between cards picks nothing up');
  assert.deepEqual(browser.cardsInBox(browser.marqueeBox({ x: 0, y: 0 }, { x: 10, y: 10 }), cards, ['z']), ['z', 'a'],
    'holding ⌘ while sweeping adds to the selection instead of replacing it');
});

test('the arrow keys move the focus and stop at the ends instead of wrapping around', async () => {
  assert.equal(browser.moveFocus(0, 1, 12), 1);
  assert.equal(browser.moveFocus(5, -1, 12), 4);
  assert.equal(browser.moveFocus(0, -1, 12), 0, 'the first card has nothing before it');
  assert.equal(browser.moveFocus(11, 1, 12), 11, 'the last card has nothing after it');
  assert.equal(browser.moveFocus(-1, 1, 12), 0, 'with nothing focused the first arrow lands on the first card');
  assert.equal(browser.moveFocus(0, 1, 0), -1, 'an empty list has no card to focus');
  assert.equal(browser.moveFocus(4, 4, 12), 8, 'a page step moves by four but never past the end');
});
