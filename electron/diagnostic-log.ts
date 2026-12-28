import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

const maxBytes = 1024 * 1024;
let sink: ((level: string, values: unknown[]) => void) | undefined;

/**
 * Records one INFO line. Colour questions ("the screenshot is brighter than my screen") can only be
 * answered from the machine that produced them, so the display geometry and the frame sizes the
 * capturer really returned go next to the errors instead of a terminal the user has already closed.
 */
export function logDiagnostic(...values: unknown[]): void { sink?.('INFO', values); }

/** Mirrors main-process errors to userData/logs/main.log so a support report survives a closed terminal. */
export function installDiagnosticLog(root: string): string {
  const directory = join(root, 'logs'), path = join(directory, 'main.log');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const append = (level: string, values: unknown[]) => {
    try {
      try { if (statSync(path).size > maxBytes) renameSync(path, join(directory, 'main.previous.log')); }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      appendFileSync(path, `${new Date().toISOString()} ${level} ${format(...values)}\n`, { mode: 0o600 });
    } catch { /* Diagnostics must never break the app */ }
  };
  const error = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...values: unknown[]) => { error(...values); append('ERROR', values); };
  console.warn = (...values: unknown[]) => { warn(...values); append('WARN', values); };
  sink = append;
  process.on('uncaughtException', value => append('UNCAUGHT', [value]));
  process.on('unhandledRejection', value => append('REJECTION', [value]));
  return path;
}
