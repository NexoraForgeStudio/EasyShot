import type { WebContents } from 'electron';

const enabled = process.env.EASYSHOT_PERF === '1';
const prefix = '[EasyShot:perf]';
let origin = 0;
let last = 0;

export function perfStart(label: string): void {
  if (!enabled) return;
  origin = last = Date.now();
  console.info(prefix, `+0ms ${label}`);
}

export function perfMark(label: string): void {
  if (!enabled) return;
  const now = Date.now();
  // A capture started from the UI has no shortcut press, so a long gap opens a new timeline.
  if (!origin || now - last > 10_000) origin = now;
  last = now;
  console.info(prefix, `+${now - origin}ms ${label}`);
}

// Renderers log `[EasyShot:perf] <epochMs> <label>`; the main process re-times them against the shortcut press.
export function perfRelay(contents: WebContents, tool: string): void {
  if (!enabled) return;
  contents.on('console-message', event => {
    const match = event.message.startsWith(prefix) && /^\S+ (\d+) (.+)$/.exec(event.message);
    if (match && origin) console.info(prefix, `+${Number(match[1]) - origin}ms ${tool}:${match[2]}`);
  });
}
