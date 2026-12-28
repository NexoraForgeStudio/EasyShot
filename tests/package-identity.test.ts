import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('macOS packages disable automatic certificate selection and retain hardened runtime', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.build.appId, 'com.easyshot.desktop');
  assert.equal(manifest.build.mac.identity, null);
  assert.equal(manifest.build.mac.hardenedRuntime, true, 'Developer ID bundles must run with the hardened runtime');
});

for (const scope of ['entitlements', 'entitlementsInherit']) {
  test(`macOS ${scope} grants microphone and camera access while preserving Electron runtime capabilities`, { skip: process.platform !== 'darwin' }, async () => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const path = manifest.build.mac[scope];
    assert.equal(typeof path, 'string', `${scope} must explicitly configure signed media capabilities`);
    const entitlements = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', fileURLToPath(new URL(`../${path}`, import.meta.url))], { encoding: 'utf8' }));
    for (const key of [
      'com.apple.security.device.audio-input',
      'com.apple.security.device.camera',
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ]) assert.equal(entitlements[key], true, `${scope} must enable ${key}`);
  });
}

test('the shipped macOS app and every Electron helper are signed with microphone and camera capabilities', {
  skip: process.platform !== 'darwin' || !process.env.EASYSHOT_TEST_BUNDLE,
}, async () => {
  const bundle = process.env.EASYSHOT_TEST_BUNDLE!;
  const frameworks = join(bundle, 'Contents', 'Frameworks');
  const helpers = (await readdir(frameworks, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^EasyShot Helper.*\.app$/.test(entry.name));
  assert.ok(helpers.length > 0, 'packaged Electron helpers must exist');
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  for (const path of [bundle, ...helpers.map(entry => join(frameworks, entry.name))]) {
    const xml = execFileSync('codesign', ['--display', '--entitlements', '-', '--xml', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const entitlements = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml, encoding: 'utf8' }));
    for (const key of ['com.apple.security.device.audio-input', 'com.apple.security.device.camera']) {
      assert.equal(entitlements[key], true, `${path} is missing the signed capability ${key}`);
    }
  }
});
