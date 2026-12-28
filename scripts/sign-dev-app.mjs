// Dev builds run inside node_modules/electron/dist/Electron.app, which ships as an
// ad-hoc "linker-signed" bundle whose Info.plist is not bound to the signature.
// macOS cannot derive a stable code identity from it, so every TCC grant
// (Screen Recording, Accessibility) is stored against a hash that it then fails to
// validate on the next launch: System Settings shows the switch on, the app still
// gets "denied". Re-signing the dev bundle with the Developer ID certificate gives
// it a designated requirement based on identifier + team, which TCC keeps across
// rebuilds and across npm installs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

if (process.platform !== 'darwin' || !process.env.CODESIGN_IDENTITY) process.exit(0);

const IDENTIFIER = 'com.easyshot.desktop.dev';
const DISPLAY_NAME = 'EasyShot Dev';

const require = createRequire(import.meta.url);
const appPath = path.resolve(require('electron'), '../../..');
const contents = path.join(appPath, 'Contents');
const plistPath = path.join(contents, 'Info.plist');
const stampPath = path.join(path.dirname(appPath), '.easyshot-dev-sign.json');

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

function identity() {
  if (process.env.CODESIGN_IDENTITY) return process.env.CODESIGN_IDENTITY;
  const listing = run('security', ['find-identity', '-v', '-p', 'codesigning']);
  const match = listing.match(/"((?:Developer ID Application|Apple Development)[^"]+)"/);
  if (!match) throw new Error('No code signing identity found. Set CODESIGN_IDENTITY, or install a Developer ID certificate.');
  return match[1];
}

function currentIdentity() {
  // codesign prints its details on stderr, so both streams are merged here.
  try {
    return execFileSync('sh', ['-c', `codesign -dv --verbose=4 "$1" 2>&1`, 'sh', appPath], { encoding: 'utf8' });
  } catch (error) {
    return String(error.stdout || '');
  }
}

function bundleId() {
  try { return run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plistPath]).trim(); } catch { return ''; }
}

// Everything nested inside the bundle has to carry a valid signature before the app
// itself is re-signed; --deep is deprecated and silently skips pieces on some releases.
function nestedTargets() {
  const found = [];
  const walk = (dir, depth) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      let stats;
      try { stats = statSync(full); } catch { continue; }
      if (stats.isDirectory()) {
        if (name.endsWith('.app') || name.endsWith('.framework') || name.endsWith('.xpc')) found.push(full);
        if (depth < 6) walk(full, depth + 1);
      } else if (name.endsWith('.dylib')) {
        found.push(full);
      }
    }
  };
  walk(contents, 0);
  return found.sort((a, b) => b.split('/').length - a.split('/').length);
}

function sign(target, extra = []) {
  execFileSync('codesign', ['--force', '--sign', identity(), '--timestamp=none', ...extra, target], { stdio: ['ignore', 'pipe', 'pipe'] });
}

function rewritePlist() {
  if (bundleId() === IDENTIFIER) return false;
  run('plutil', ['-replace', 'CFBundleIdentifier', '-string', IDENTIFIER, plistPath]);
  // A distinct name keeps the System Settings entry from being confused with the
  // real EasyShot.app or with another Electron-based tool on the same machine.
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
    try { run('plutil', ['-replace', key, '-string', DISPLAY_NAME, plistPath]); } catch { /* key absent */ }
  }
  return true;
}

const details = currentIdentity();
const signedAlready = details.includes(`Identifier=${IDENTIFIER}`)
  && existsSync(stampPath)
  && JSON.parse(readFileSync(stampPath, 'utf8')).identity === identity()
  && bundleId() === IDENTIFIER;

if (signedAlready && !process.argv.includes('--force')) {
  console.log(`${DISPLAY_NAME} dev bundle already signed (${appPath}).`);
  process.exit(0);
}

console.log(`Signing ${appPath} as ${IDENTIFIER} …`);
rewritePlist();
let signed = 0;
for (const target of nestedTargets()) {
  try { sign(target); signed += 1; } catch (error) {
    const message = String(error.stderr || error.message).trim();
    // Symlinked resources and non-Mach-O bundles are expected to be skipped.
    if (!/is not a Mach-O|unsupported format/i.test(message)) console.warn(`  skipped ${path.relative(appPath, target)}: ${message.split('\n')[0]}`);
  }
}
sign(appPath, ['--identifier', IDENTIFIER]);
execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: ['ignore', 'pipe', 'pipe'] });

writeFileSync(stampPath, JSON.stringify({ identifier: IDENTIFIER, identity: identity(), electron: require('electron/package.json').version, signedAt: new Date().toISOString(), nested: signed }, null, 2) + '\n');

const requirement = execFileSync('codesign', ['-d', '-r-', appPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
console.log(`Done. ${signed} nested items re-signed.`);
console.log(requirement.split('\n').filter(line => line.includes('designated')).join('\n'));
console.log('Grant Screen Recording / Accessibility to:');
console.log(appPath);
