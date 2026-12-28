import assert from 'node:assert/strict';

// POSIX keeps a private file at 0o600 and a private directory at 0o700. NTFS stores no owner-only
// permission bit — chmod there toggles only the read-only flag, so every path reports the inherited
// 0o666 or 0o777 no matter what a test asks for. Windows privacy comes from the access control list on
// the user profile directory, which a unit test must not rewrite, so only the host that really stores
// a mode gets an assertion; the write, the bytes and the rollback are still checked on both hosts.
export function assertPrivateMode(mode: number, expected: 0o600 | 0o700, label: string): void {
  if (process.platform === 'win32') return;
  assert.equal(mode & 0o777, expected, `${label} must be reachable only by its owner`);
}
