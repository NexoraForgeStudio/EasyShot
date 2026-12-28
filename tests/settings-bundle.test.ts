import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettingsBundle, parseSettingsBundle } from '../src/shared/settings-bundle.ts';
import { defaultAppPreferences } from '../src/shared/app-preferences.ts';

test('a default bundle round-trips through the parser unchanged', () => {
  const bundle = defaultSettingsBundle('2026-10-29T00:00:00.000Z');
  assert.equal(bundle.format, 'easyshot-settings');
  assert.equal(bundle.version, 1);
  assert.deepEqual(parseSettingsBundle(bundle), bundle);
  assert.deepEqual(bundle.app, defaultAppPreferences());
});

test('a fully customised bundle keeps every section', () => {
  const app = defaultAppPreferences();
  app.afterCapture = { copyToClipboard: true, saveAutomatically: true, showQuickAccess: false, openEditor: true };
  app.historyDisplay = { filter: 'recording', thumbnailSize: 'compact' };
  const bundle = {
    ...defaultSettingsBundle('2026-10-29T08:00:00.000Z'),
    appearance: 'dark', locale: 'en', app,
    quickAccess: {
      enabled: true, recordingEnabled: true,
      preferences: { ...defaultSettingsBundle().quickAccess.preferences, actions: ['copy', 'save'], maxEntries: 8, anchor: 'top-left' },
    },
  };
  const parsed = parseSettingsBundle(bundle);
  assert.equal(parsed.appearance, 'dark');
  assert.equal(parsed.locale, 'en');
  assert.deepEqual(parsed.app, app);
  assert.deepEqual(parsed.quickAccess, bundle.quickAccess);
});

test('bundles saved before the action panel existed still import with new defaults', () => {
  const bundle = defaultSettingsBundle('2026-10-29T00:00:00.000Z');
  const legacy = {
    ...bundle,
    quickAccess: {
      enabled: true, recordingEnabled: false,
      preferences: { size: 'large', autoCloseSeconds: 30, swipeToDismiss: true, panelDisplay: 'follow-capture', showOverFullScreen: false, flightAnimation: false },
    },
  };
  const parsed = parseSettingsBundle(legacy);
  assert.deepEqual(parsed.quickAccess.preferences.actions, ['edit', 'copy', 'save', 'pin']);
  assert.equal(parsed.quickAccess.preferences.maxEntries, 5);
  assert.equal(parsed.quickAccess.preferences.anchor, 'bottom-right');
  assert.equal(parsed.quickAccess.enabled, true);
});

test('the bundle envelope rejects unknown keys, versions, formats and timestamps', () => {
  const bundle = defaultSettingsBundle('2026-10-29T00:00:00.000Z');
  for (const value of [null, [], {}, 'text',
    { ...bundle, extra: 1 },
    { ...bundle, format: 'other-settings' },
    { ...bundle, version: 2 },
    { ...bundle, exportedAt: 'not a date' },
    { ...bundle, exportedAt: 1 },
    { ...bundle, quickAccess: undefined },
    { ...bundle, quickAccess: { enabled: true, recordingEnabled: false, preferences: {}, extra: 1 } },
    { ...bundle, quickAccess: { enabled: 'yes', recordingEnabled: false, preferences: bundle.quickAccess.preferences } },
  ]) assert.throws(() => parseSettingsBundle(value), /设置备份|快捷浮窗|开关/);
});

test('one damaged section fails the whole import instead of applying half a backup', () => {
  const bundle = defaultSettingsBundle('2026-10-29T00:00:00.000Z');
  const app = defaultAppPreferences();
  assert.throws(() => parseSettingsBundle({ ...bundle, app: { ...app, annotation: { ...app.annotation, stroke: 99 } } }), /线条粗细/);
  assert.throws(() => parseSettingsBundle({ ...bundle, app: { ...app, naming: { template: 'a/b' } } }), /命名模板/);
  assert.throws(() => parseSettingsBundle({ ...bundle, appearance: 'sepia' }), /外观|显示/);
  assert.throws(() => parseSettingsBundle({ ...bundle, locale: 'xx-YY' }), /语言/);
  assert.throws(() => parseSettingsBundle({ ...bundle, recognition: {} }));
  assert.throws(() => parseSettingsBundle({ ...bundle, shortcuts: {} }));
  assert.throws(() => parseSettingsBundle({ ...bundle, recording: {} }));
  assert.throws(() => parseSettingsBundle({ ...bundle, inbox: {} }));
});
