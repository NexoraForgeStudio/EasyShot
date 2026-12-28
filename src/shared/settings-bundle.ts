import type {
  AppearancePreference, AppPreferences, InboxPreferences, LocalePreference, QuickAccessPreferences,
  RecognitionPreferences, RecordingPreferences,
} from './model.js';
import type { ShortcutPreferences } from './shortcuts.ts';
import { parseAppPreferences, defaultAppPreferences } from './app-preferences.ts';
import { parseAppearancePreference } from './appearance.ts';
import { parseLocalePreference } from './locale.ts';
import { defaultQuickAccessPreferences, parseQuickAccessPreferences } from './quick-access.ts';
import { defaultRecognitionPreferences, parseRecognitionPreferences } from './recognition.ts';
import { defaultShortcutPreferences, parseShortcutPreferences } from './shortcuts.ts';
import { defaultRecordingPreferences, parseRecordingPreferences } from './recording-preferences.ts';
import { defaultInboxPreferences, parseInboxPreferences } from './inbox.ts';

export interface SettingsBundle {
  format: 'easyshot-settings';
  version: 1;
  exportedAt: string;
  appearance: AppearancePreference;
  locale: LocalePreference;
  app: AppPreferences;
  quickAccess: { enabled: boolean; recordingEnabled: boolean; preferences: QuickAccessPreferences };
  recognition: RecognitionPreferences;
  shortcuts: ShortcutPreferences;
  recording: RecordingPreferences;
  inbox: InboxPreferences;
}

export function defaultSettingsBundle(exportedAt = new Date().toISOString()): SettingsBundle {
  return {
    format: 'easyshot-settings',
    version: 1,
    exportedAt,
    appearance: 'system',
    locale: 'system',
    app: defaultAppPreferences(),
    quickAccess: { enabled: true, recordingEnabled: false, preferences: defaultQuickAccessPreferences() },
    recognition: defaultRecognitionPreferences(),
    shortcuts: defaultShortcutPreferences(),
    recording: defaultRecordingPreferences(),
    inbox: defaultInboxPreferences(),
  };
}

function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name}必须为开或关`);
  return value;
}

export function parseSettingsBundle(value: unknown): SettingsBundle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('设置备份格式无效');
  const bundle = value as Record<string, unknown>;
  const keys = ['format', 'version', 'exportedAt', 'appearance', 'locale', 'app', 'quickAccess', 'recognition', 'shortcuts', 'recording', 'inbox'];
  if (Object.keys(bundle).some(key => !keys.includes(key)) || keys.some(key => !(key in bundle))) throw new Error('设置备份格式无效');
  if (bundle.format !== 'easyshot-settings' || bundle.version !== 1) throw new Error('设置备份版本不受支持，请使用当前版本导出的文件');
  if (typeof bundle.exportedAt !== 'string' || !Number.isFinite(Date.parse(bundle.exportedAt))) throw new Error('设置备份缺少有效的导出时间');
  if (!bundle.quickAccess || typeof bundle.quickAccess !== 'object' || Array.isArray(bundle.quickAccess)) throw new Error('设置备份中的快捷浮窗设置无效');
  const quick = bundle.quickAccess as Record<string, unknown>;
  const quickKeys = ['enabled', 'recordingEnabled', 'preferences'];
  if (Object.keys(quick).some(key => !quickKeys.includes(key)) || quickKeys.some(key => !(key in quick))) throw new Error('设置备份中的快捷浮窗设置无效');
  return {
    format: 'easyshot-settings',
    version: 1,
    exportedAt: bundle.exportedAt,
    appearance: parseAppearancePreference(bundle.appearance),
    locale: parseLocalePreference(bundle.locale),
    app: parseAppPreferences(bundle.app),
    quickAccess: {
      enabled: flag(quick.enabled, '快捷浮窗开关'),
      recordingEnabled: flag(quick.recordingEnabled, '录屏快捷浮窗开关'),
      preferences: parseQuickAccessPreferences(quick.preferences),
    },
    recognition: parseRecognitionPreferences(bundle.recognition),
    shortcuts: parseShortcutPreferences(bundle.shortcuts),
    recording: parseRecordingPreferences(bundle.recording),
    inbox: parseInboxPreferences(bundle.inbox),
  };
}
