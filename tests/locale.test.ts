import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as locale from '../src/shared/locale.ts';
import * as localeState from '../src/shared/locale-state.ts';
import { formatDate, formatDateTime, formatTime } from '../src/shared/format.ts';
import { t } from '../src/shared/messages/index.ts';
import { en } from '../src/shared/messages/en.ts';
import { capture } from '../src/shared/messages/en/capture.ts';
import { desktop } from '../src/shared/messages/en/desktop.ts';
import { home } from '../src/shared/messages/en/home.ts';
import { inspector } from '../src/shared/messages/en/inspector.ts';
import { recording } from '../src/shared/messages/en/recording.ts';
import { settings } from '../src/shared/messages/en/settings.ts';

const han = /[㐀-䶿一-鿿豈-﫿]/;

function sourceFiles(root: string): string[] {
  const found: string[] = [];
  (function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      const entry = statSync(path);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name)) found.push(path);
    }
  })(root);
  return found;
}

test('locale choices are strict and only Chinese system tags resolve to the Chinese catalogue', () => {
  assert.deepEqual([...locale.appLocales], ['zh-CN', 'en']);
  for (const preference of ['system', 'zh-CN', 'en'] as const) assert.equal(locale.parseLocalePreference(preference), preference);
  for (const invalid of [undefined, null, '', 'Chinese', 'zh', 'ZH-cn', {}, [], true, 1]) {
    assert.throws(() => locale.parseLocalePreference(invalid), /界面语言/);
  }
  for (const tag of ['zh', 'zh-CN', 'zh-Hans', 'zh-TW', 'zh-Hant-HK', 'ZH_CN']) {
    assert.equal(locale.resolveLocale('system', tag), 'zh-CN', `${tag} must read as Chinese`);
  }
  for (const tag of ['en', 'en-US', 'fr', 'de', 'ja', 'ko', 'es-419', 'pt-BR', '']) {
    assert.equal(locale.resolveLocale('system', tag), 'en', `${tag} must fall through to English`);
  }
  // An explicit choice is never overridden by the system language.
  for (const tag of ['zh-CN', 'en-US', 'fr']) {
    assert.equal(locale.resolveLocale('zh-CN', tag), 'zh-CN');
    assert.equal(locale.resolveLocale('en', tag), 'en');
  }
});

test('the Chinese catalogue answers with the key itself, so extraction cannot reword the app', () => {
  localeState.setCurrentLocale('zh-CN');
  assert.equal(t('通用'), '通用');
  assert.equal(t('恢复 {count} 项', { count: 3 }), '恢复 3 项');
  assert.equal(t('已恢复 {count} 项快捷浮窗', { count: 5 }), '已恢复 5 项快捷浮窗');
  assert.equal(t('{label}说明', { label: '浮窗' }), '浮窗说明');
  // A missing parameter leaves the placeholder visible instead of inventing wording.
  assert.equal(t('恢复 {count} 项'), '恢复 {count} 项');
  assert.equal(t('界面语言#label'), '界面语言');
});

test('a sense marker written in Han is stripped too, and a content hash survives', () => {
  localeState.setCurrentLocale('zh-CN');
  for (const [key, text] of [['图片#筛选', '图片'], ['录屏#筛选', '录屏'], ['截图#筛选', '截图'], ['窗口#列表', '窗口']] as const) {
    assert.equal(t(key), text, `${key} printed its sense marker on the Chinese screen`);
  }
  for (const [key, text] of [['元素#layer', '元素'], ['秒#unit', '秒'], ['原片#studio', '原片']] as const) {
    assert.equal(t(key), text, `${key} lost its marker to the Latin branch`);
  }
  // The colour errors carry a real `#`, so the strip has to stop at a space. One of them was already
  // printing "Element color must be " with the format hint eaten.
  assert.equal(t('元素颜色须为 #rrggbb'), '元素颜色须为 #rrggbb');
  assert.equal(t('抠图颜色须为 #RRGGBB'), '抠图颜色须为 #RRGGBB');
  assert.equal(t('{label}须为 #rrggbb 颜色', { label: '描边' }), '描边须为 #rrggbb 颜色');
  // English reads the marked key first, so one Chinese word still picks its own English sense.
  localeState.setCurrentLocale('en');
  assert.equal(t('图片#筛选'), 'Images');
  assert.equal(t('录屏#筛选'), 'Recordings');
  localeState.setCurrentLocale('zh-CN');
});

test('no t() literal prints a sense marker in Chinese', () => {
  localeState.setCurrentLocale('zh-CN');
  const calls = /(?:^|[^A-Za-z0-9_$])t\('([^']*)'/g;
  // A hex format hint is the only `#` allowed to reach the screen; everything else is an unstripped sense.
  const contentHash = /#(?!rrggbb|RRGGBB)/;
  const leaked: string[] = [];
  const marked = new Set<string>();
  for (const file of [...sourceFiles('src'), ...sourceFiles('electron')]) {
    if (file.startsWith('src/shared/messages')) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(calls)) {
      const key = match[1]!;
      if (!key.includes('#')) continue;
      marked.add(key);
      if (contentHash.test(t(key))) leaked.push(`${relative('.', file)}: ${key}`);
    }
  }
  for (const key of ['元素#layer', '配乐#track', '旁白#track']) assert.ok(marked.has(key), 'missing marker scan coverage for ' + key);
  assert.deepEqual(leaked, [], 'a key carrying a sense marker must not print it in Chinese');
});

test('english text is selected by the shared locale state', () => {
  localeState.setCurrentLocale('en');
  assert.equal(t('通用'), 'General');
  assert.equal(t('恢复 {count} 项', { count: 3 }), 'Restore 3');
  assert.equal(t('未收录的文案'), '未收录的文案', 'unknown text falls back to Chinese rather than blanking');
  localeState.setCurrentLocale('zh-CN');
  assert.equal(t('通用'), '通用');
});

test('history timestamps follow the live interface language instead of a pinned tag', () => {
  // The strings below are the ICU output measured on this Node, which is the point: the tags used to
  // be hardcoded to 'zh-CN', so an English interface still read Chinese dates.
  const moment = new Date(2026, 1, 3, 4, 5, 6).getTime();
  localeState.setCurrentLocale('zh-CN');
  assert.deepEqual([formatDate(moment), formatTime(moment), formatDateTime(moment)],
    ['2026/2/3', '04:05', '2026/2/3 04:05:06']);
  localeState.setCurrentLocale('en');
  assert.deepEqual([formatDate(moment), formatTime(moment), formatDateTime(moment)],
    ['2/3/2026', '04:05 AM', '2/3/2026, 4:05:06 AM']);
  localeState.setCurrentLocale('zh-CN');
});

test('every translated string used in the sources has an English entry', () => {
  const calls = /(?:^|[^A-Za-z0-9_$])t\('([^']*)'/g;
  const missing: string[] = [];
  const used = new Set<string>();
  for (const file of [...sourceFiles('src'), ...sourceFiles('electron')]) {
    if (file.startsWith('src/shared/messages')) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(calls)) {
      const key = match[1]!;
      used.add(key);
      const untranslated = key.replace(/#([a-z][a-z0-9-]*)$/, '');
      if (key.length === 0) missing.push(`${relative('.', file)}: empty key`);
      else if (!(key in en) && !(untranslated in en)) missing.push(`${relative('.', file)}: ${key}`);
    }
  }
  assert.deepEqual(missing, [], 'each t() string needs an English entry before it ships');
  assert.ok(used.size > 40, `the audit found only ${used.size} keys, which means the scan broke`);
});

test('keys that reach t() through a variable are catalogued too', () => {
  // The audit above can only see t('literal') calls. These keys are looked up from a table at render
  // time, so a missing entry stays Chinese on screen without failing any scan of the sources.
  const dynamic = [
    '选择', '裁剪', '箭头', '直线', '矩形', '圆形', '自由画笔', '文字', '计数', '荧光笔', '聚光', '打码',
    '横向位置', '纵向位置', '宽度', '高度',
    '自由比例', '1:1 方形', '4:3 横向', '16:9 宽屏', '9:16 竖向',
    '屏幕录制', '麦克风', '摄像头', '输入监控', '辅助功能',
    '全部', '图片#筛选', '录屏#筛选', '截图#筛选', '左移', '上移', '下移', '右移',
    '上移一层', '下移一层', '置顶标注', '置底标注',
    '图片横向位置', '图片纵向位置', '图片缩放比例', '图片旋转角度',
    '图片左移', '图片上移', '图片下移', '图片右移',
    // The base image layer's stored name, translated at render so saved projects keep one sentinel.
    '原图',
  ];
  assert.deepEqual(dynamic.filter(key => !(key in en) && !(key.replace(/#[a-z][a-z0-9-]*$/, '') in en)), []);
  // The source picker builds its counts and empty-state sentences from one noun, and it holds the sense
  // marker rather than the bare word, so a missing sense would print "5 Window" or "1 windows".
  const nouns = ['窗口', '屏幕', '来源'];
  const senses = nouns.flatMap(noun => [`${noun}#one`, `${noun}#plural`]);
  assert.deepEqual(senses.filter(key => !(key in en)), [], 'each count needs its own English noun');
  const singular = Object.fromEntries(senses.filter(key => key.endsWith('#one')).map(key => [key, en[key]!]));
  assert.deepEqual(Object.entries(singular).filter(([, value]) => !/^[a-z]+$/.test(value)).map(([key]) => key), [],
    'the count reads the noun mid-sentence, so a capitalised form would print "1 Window"');
  // The background swatch grid reads its preset names from the shared frame table, translated at render
  // time, so a missing name keeps speaking Chinese on screen without failing any scan of the components.
  const frameTable = readFileSync('src/shared/frame.ts', 'utf8');
  const frameNames = [...new Set([...frameTable.matchAll(/name: '([^']+)'/g)].map(match => match[1]!).filter(text => han.test(text)))];
  assert.ok(frameNames.length > 5, `the frame preset scan found only ${frameNames.length} names, which means the scan broke`);
  assert.deepEqual(frameNames.filter(key => !(key in en)), [], 'every background preset has an English name');
  // The text-style menu builds its <option> list from a shared table, so its labels reach t() the same
  // way and a missing entry would stay Chinese without failing any scan of the components.
  const styles = readFileSync('src/shared/text-style.ts', 'utf8');
  const visuals = [...new Set([...styles.matchAll(/label: '([^']+)'/g)].map(match => match[1]!).filter(text => han.test(text)))];
  assert.ok(visuals.length > 5, `the text-style scan found only ${visuals.length} labels, which means the scan broke`);
  assert.deepEqual(visuals.filter(key => !(key in en)), [], 'every text visual style has an English entry');
  // The menu bar and the tray read their labels from [id, key] tables in the desktop shell, so the same
  // hole is open there. Those rows are regular enough to scan rather than transcribe by hand, and only
  // the ones holding Han are labels — the rest of the file pairs identifiers with Latin values.
  const shell = readFileSync('electron/desktop-shell.ts', 'utf8');
  const tabled = [...new Set([...shell.matchAll(/\['[a-z-]+', '([^']+)'\]/g)].map(match => match[1]!).filter(text => han.test(text)))];
  assert.ok(tabled.length > 15, `the desktop shell scan found only ${tabled.length} labels, which means the scan broke`);
  assert.deepEqual(tabled.filter(key => !(key in en)), [], 'every menu and tray label has an English entry');
  // Each recording rail row provides a label and a hint to t() at render time.
  const studio = readFileSync('src/components/RecordingStudio.tsx', 'utf8');
  const rail = studio.match(/const inspectorTabs = \[([\s\S]*?)\] as const;/)?.[1] ?? '';
  const railTabs = [...rail.matchAll(/\['[a-z-]+',\s*'([^']+)',\s*'([^']+)'\]/g)];
  assert.ok(railTabs.length >= 6, `the recording rail scan found only ${railTabs.length} tabs`);
  const railLabels = railTabs.flatMap(([, label, hint]) => [label!, hint!]);
  assert.deepEqual(railLabels.filter(key => !(key in en)), [], 'every recording rail tab has an English label and hint');
  // The zoom panel's ease shortcuts read their labels from a module-level [label, ms] table, so they
  // reach t() through a variable and would stay Chinese without failing either scan above.
  const zoomPanel = readFileSync('src/components/RecordingZoomControls.tsx', 'utf8');
  const ramps = [...new Set([...zoomPanel.matchAll(/\['([^']+)', \d+\]/g)].map(match => match[1]!).filter(text => han.test(text)))];
  assert.ok(ramps.length >= 3, `the zoom ramp scan found only ${ramps.length} labels, which means the scan broke`);
  assert.deepEqual(ramps.filter(key => !(key in en)), [], 'every zoom ease shortcut has an English label');
});

test('an English value keeps every placeholder its Chinese key carries', () => {
  // Interpolation fills the value, so a dropped {path} loses a file name on screen and a renamed one
  // shows the reader bare braces. The two sets have to match, in either order.
  const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',');
  const broken: string[] = [];
  for (const [key, value] of Object.entries(en)) if (params(key) !== params(value)) broken.push(`${key} → ${value}`);
  assert.deepEqual(broken, []);
});

test('the English catalogue holds no untranslated Chinese text', () => {
  // Keys are the Chinese source text by definition; only the values have to be English.
  const untranslated = Object.entries(en).filter(([, value]) => han.test(value)).map(([key]) => key);
  assert.deepEqual(untranslated, []);
});

test('two surfaces may share a Chinese string but not disagree about its English', () => {
  const namespaces: Record<string, Readonly<Record<string, string>>> = { settings, desktop, capture, home, inspector, recording };
  const names = Object.keys(namespaces);
  const clashes: string[] = [];
  const dropped: string[] = [];
  for (const name of names) {
    const table = namespaces[name]!;
    for (const [key, value] of Object.entries(table)) {
      const owners = names.filter(other => key in namespaces[other]!);
      if (owners.length > 1 && new Set(owners.map(other => namespaces[other]![key])).size > 1) {
        clashes.push(`${name}/${key}: ${owners.map(other => `${other}=${namespaces[other]![key]}`).join(' vs ')}`);
      }
      // The merged catalogue is what t() reads, so a namespace that never reaches it is dead text.
      if (en[key] !== value) dropped.push(`${name}/${key}`);
    }
  }
  assert.deepEqual(clashes, [], 'a shared key must carry one translation, or the flat merge picks one silently');
  assert.deepEqual(dropped, [], 'every namespace has to reach the merged catalogue');
});
