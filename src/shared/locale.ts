import type { AppLocale, LocalePreference } from './model.js';

export const appLocales: readonly AppLocale[] = ['zh-CN', 'en'];

export function parseLocalePreference(value: unknown): LocalePreference {
  if (value !== 'system' && value !== 'zh-CN' && value !== 'en') throw new Error('界面语言必须为跟随系统、简体中文或英语');
  return value;
}

// Chinese system locales get the zh-CN catalogue; every other language falls through to English.
// Adding a locale means extending AppLocale and this prefix table, not the callers.
export function resolveLocale(preference: LocalePreference, systemTag: string): AppLocale {
  if (preference !== 'system') return preference;
  const tag = systemTag.toLowerCase();
  return tag.startsWith('zh') ? 'zh-CN' : 'en';
}
