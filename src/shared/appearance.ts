import type { AppearancePreference, AppearanceTheme } from './model.js';

export function parseAppearancePreference(value: unknown): AppearancePreference {
  if (value !== 'system' && value !== 'light' && value !== 'dark') throw new Error('应用外观必须为浅色、深色或跟随系统');
  return value;
}

export function resolveAppearance(preference: AppearancePreference, systemDark: boolean): AppearanceTheme {
  return preference === 'system' ? systemDark ? 'dark' : 'light' : preference;
}
