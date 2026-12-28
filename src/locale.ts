import { useSyncExternalStore } from 'react';
import type { LocaleState } from './shared/model';
import { setCurrentLocale } from './shared/locale-state';

let current: LocaleState;
const listeners = new Set<() => void>();
function update(state: LocaleState): void {
  current = state;
  setCurrentLocale(state.locale);
  document.documentElement.lang = state.locale;
  for (const listener of listeners) listener();
}
export function startLocale(): () => void {
  const off = window.easyshot.onLocaleChanged(update);
  const result = window.easyshot.localeSnapshot();
  if (!result.ok) { off(); throw new Error(result.error); }
  update(result.value);
  return off;
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useLocale(): LocaleState {
  return useSyncExternalStore(subscribe, () => current);
}
