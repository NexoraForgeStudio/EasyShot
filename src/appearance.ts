import { useSyncExternalStore } from 'react';
import type { AppearanceState } from './shared/model';

let current: AppearanceState;
const listeners = new Set<() => void>();
function update(state: AppearanceState): void {
  current = state;
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.colorScheme = state.theme;
  for (const listener of listeners) listener();
}
export function startAppearance(): () => void {
  const off = window.easyshot.onAppearanceChanged(update);
  const result = window.easyshot.appearanceSnapshot();
  if (!result.ok) { off(); throw new Error(result.error); }
  update(result.value);
  return off;
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useAppearance(): AppearanceState {
  return useSyncExternalStore(subscribe, () => current);
}
