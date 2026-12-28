import type { AppLocale } from './model.js';

// The locale the message catalogue and Intl formatting currently resolve against. Both processes
// set it from their own authoritative state, so shared modules can format text without React.
let current: AppLocale = 'zh-CN';

export function setCurrentLocale(locale: AppLocale): void { current = locale; }
export function currentLocale(): AppLocale { return current; }
