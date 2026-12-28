#!/usr/bin/env node
// W-03: the e2e suite is not uniformly runnable on every host. Specs whose surface a platform does not have are
// skipped by their own test.skip, and a file that still fails is re-anchoring work that stays in the run. A file is
// withheld here only when the platform makes it mechanically impossible to run, so a green run means "everything
// this host can honestly run is green" — not "the suite is short". Run with --gaps to print the ledger instead.
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const gapsFile = 'tests/e2e/platform-gaps.json';
const gaps = JSON.parse(readFileSync(gapsFile, 'utf8'));
const platform = process.platform;
const skipped = gaps[platform] ?? [];
const known = new Set(skipped.map(gap => gap.file));
const specs = readdirSync('tests/e2e').filter(name => name.endsWith('.spec.ts')).sort();
// windows-* self-skip off Windows and need live-capture consent to run at all, so they belong to the subset only
// on the host that owns them; the reverse case has no macos-* files and is carried by per-test platform skips.
const portable = specs.filter(name => platform === 'win32' || !name.startsWith('windows-'));
// Playwright matches file filters as regular expressions against forward-slash paths; a native Windows
// separator would be read as an escape, so normalise it before handing the list over.
const runnable = portable.filter(name => !known.has(name)).map(name => join('tests/e2e', name).replaceAll('\\', '/'));

if (process.argv.includes('--gaps')) {
  console.log(`${platform}: ${runnable.length} of ${portable.length} spec files runnable`);
  for (const gap of skipped) console.log(`  ${gap.file} — ${gap.reason}`);
  process.exit(0);
}

console.log(`Running ${runnable.length} of ${portable.length} spec files on ${platform}; ${skipped.length} withheld by ${gapsFile}.`);
const extra = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
const playwright = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...runnable, ...extra], { stdio: 'inherit' });
if (playwright.error) throw playwright.error;
process.exitCode = playwright.status ?? 1;
