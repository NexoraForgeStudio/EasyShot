import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicInternetAddress, validatePublicHttpUrl } from '../electron/web-url.ts';

test('web capture accepts only public HTTP hosts and rejects credentials and private destinations', async () => {
  const lookup = async (host: string) => host === 'example.test' ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
  assert.equal((await validatePublicHttpUrl('https://example.test/page', lookup)).hostname, 'example.test');
  for (const value of ['file:///etc/passwd', 'http://user:pass@example.test/', 'http://localhost/', 'http://169.254.169.254/', 'http://[::1]/']) {
    await assert.rejects(validatePublicHttpUrl(value, lookup));
  }
  await assert.rejects(validatePublicHttpUrl('http://internal.test/', lookup), /private|内网|公网/i);
});

test('public address guard rejects loopback, link local, private, reserved and non IP values', () => {
  for (const value of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.1.1', '0.0.0.0', '100.64.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '192.88.99.1', '::1', 'fe80::1', 'fc00::1', '2001:db8::1', '2001::1', '3fff::1', '224.0.0.1']) {
    assert.equal(isPublicInternetAddress(value), false, value);
  }
  assert.equal(isPublicInternetAddress('93.184.216.34'), true);
  assert.equal(isPublicInternetAddress('2606:2800:220:1:248:1893:25c8:1946'), true);
  assert.equal(isPublicInternetAddress('example.test'), false);
});
