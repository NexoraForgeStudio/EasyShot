import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertWindowsRecordingPermissions, inspectPermissions } from '../electron/permissions.ts';
import type { PermissionProbe } from '../electron/permissions.ts';
import type { PermissionEntry } from '../src/shared/model.ts';

function probe(overrides: Partial<PermissionProbe> = {}): PermissionProbe {
  return {
    platform: 'darwin',
    mediaAccess: () => 'granted',
    accessibilityTrusted: () => true,
    inputMonitoring: async () => true,
    storageWritable: async () => true,
    ...overrides,
  };
}

function byKind(entries: PermissionEntry[]) {
  return Object.fromEntries(entries.map(entry => [entry.kind, entry.status]));
}

test('macOS readings map one to one onto the permissions tab statuses', async () => {
  assert.deepEqual(byKind(await inspectPermissions(probe())), {
    screen: 'granted', storage: 'granted', microphone: 'granted', camera: 'granted', accessibility: 'granted', input: 'granted',
  });
  const refused = await inspectPermissions(probe({
    mediaAccess: media => media === 'screen' ? 'denied' : media === 'microphone' ? 'restricted' : 'not-determined',
    accessibilityTrusted: () => false,
    inputMonitoring: async () => false,
    storageWritable: async () => false,
  }));
  assert.deepEqual(byKind(refused), {
    screen: 'denied', storage: 'denied', microphone: 'restricted', camera: 'not-requested', accessibility: 'denied', input: 'denied',
  });
});

test('an unreadable probe reports unknown instead of inventing a refusal', async () => {
  const statuses = byKind(await inspectPermissions(probe({
    mediaAccess: () => { throw new Error('no tcc'); },
    accessibilityTrusted: () => { throw new Error('no tcc'); },
    inputMonitoring: async () => { throw new Error('helper missing'); },
    storageWritable: async () => { throw new Error('eacces'); },
  })));
  assert.deepEqual(statuses, {
    screen: 'unknown', storage: 'unknown', microphone: 'unknown', camera: 'unknown', accessibility: 'unknown', input: 'unknown',
  });
});

test('a helper that cannot answer marks input monitoring unknown, not denied', async () => {
  const statuses = byKind(await inspectPermissions(probe({ inputMonitoring: async () => null })));
  assert.equal(statuses.input, 'unknown');
  assert.equal(statuses.screen, 'granted');
});

test('Windows reports native media switches without querying macOS-only permissions', async () => {
  let called = false;
  const statuses = byKind(await inspectPermissions(probe({
    platform: 'win32',
    mediaAccess: media => media === 'camera' ? 'denied' : 'granted',
    accessibilityTrusted: () => { called = true; return true; },
    inputMonitoring: async () => { called = true; return true; },
    storageWritable: async () => false,
  })));
  assert.equal(called, false, 'macOS-only permissions must not be queried on Windows');
  assert.deepEqual(statuses, {
    screen: 'granted', storage: 'denied', microphone: 'granted', camera: 'denied', accessibility: 'unsupported', input: 'unsupported',
  });
});

test('unsupported platforms do not probe media switches', async () => {
  const statuses = byKind(await inspectPermissions(probe({
    platform: 'linux',
    mediaAccess: () => { throw new Error('must not read'); },
  })));
  assert.equal(statuses.screen, 'unsupported');
  assert.equal(statuses.microphone, 'unsupported');
  assert.equal(statuses.storage, 'granted');
});

test('an unrecognised media answer stays unknown', async () => {
  const statuses = byKind(await inspectPermissions(probe({ mediaAccess: () => 'sometimes' })));
  assert.equal(statuses.screen, 'unknown');
  assert.equal(statuses.storage, 'granted');
});

test('Windows recording preparation rejects requested disabled devices without querying unrelated media', () => {
  assert.throws(() => assertWindowsRecordingPermissions('win32', { microphone: true, camera: false }, () => 'denied'), /Windows 麦克风/);
  assert.throws(() => assertWindowsRecordingPermissions('win32', { microphone: false, camera: true }, () => 'restricted'), /Windows 摄像头/);
  const calls: string[] = [];
  assertWindowsRecordingPermissions('win32', { microphone: false, camera: false }, media => { calls.push(media); return 'denied'; });
  assert.deepEqual(calls, []);
  assertWindowsRecordingPermissions('darwin', { microphone: true, camera: true }, () => assert.fail('macOS keeps its existing permission request path'));
  for (const status of ['granted', 'unknown', 'not-determined']) {
    assert.doesNotThrow(() => assertWindowsRecordingPermissions('win32', { microphone: true, camera: true }, () => status));
  }
});
