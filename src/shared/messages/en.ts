import { capture } from './en/capture.ts';
import { desktop } from './en/desktop.ts';
import { home } from './en/home.ts';
import { inspector } from './en/inspector.ts';
import { recognition } from './en/recognition.ts';
import { recorder } from './en/recorder.ts';
import { recording } from './en/recording.ts';
import { scroll } from './en/scroll.ts';
import { settings } from './en/settings.ts';

// Flat by design: the key is the Chinese text itself, so zh-CN needs no catalogue at all and every
// English entry maps onto a string that is already on the screen today. A key that two surfaces share
// has to carry one translation, which tests/catalogue overlap catches before a merge silently picks one.
export const en: Readonly<Record<string, string>> = {
  ...settings,
  ...desktop,
  ...capture,
  ...home,
  ...inspector,
  ...recognition,
  ...recording,
  ...recorder,
  ...scroll,
};
