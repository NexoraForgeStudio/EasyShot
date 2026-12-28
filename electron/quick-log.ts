import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

const LIMIT = 256 * 1024;

// A single small file that answers "where did the panel go?" after it was dragged into another app.
// Only the main process writes it, and it rotates so it can never grow without bound. Set
// EASYSHOT_QUICK_LOG=0 to switch it off.
export function quickLog(message: string): void {
  if (process.env.EASYSHOT_QUICK_LOG === '0') return;
  try {
    const directory = join(app.getPath('userData'), 'logs');
    mkdirSync(directory, { recursive: true });
    const file = join(directory, 'quick-access.log');
    try { if (statSync(file).size > LIMIT) renameSync(file, `${file}.1`); } catch { /* first write */ }
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch { /* diagnostics must never break the panel */ }
}
