import { currentLocale } from '../locale-state.ts';
import { en } from './en.ts';

type Params = Readonly<Record<string, string | number>>;

// A trailing `#sense` marker separates one Chinese label that needs two different English words.
// It never reaches the screen: the zh-CN catalogue answers with the text without it. The marker is
// written in either script, so `Image#filter` has to strip as readily as `Element#layer`. A `#` that follows
// a space is content, not a marker — it is how the colour errors print `must be #rrggbb`.
const senseMarker = /(?<=\S)#(?:\p{Script=Han}+|[a-z][a-z0-9-]*)$/u;

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match);
}

export function t(key: string, params?: Params): string {
  const untranslated = key.replace(senseMarker, '');
  const template = currentLocale() === 'zh-CN' ? untranslated : en[key] ?? en[untranslated] ?? untranslated;
  return interpolate(template, params);
}
