import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isIPv4 } from 'node:net';

export type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;

export function isPublicInternetAddress(value: string): boolean {
  const family = isIP(value);
  if (family === 4) {
    if (!isIPv4(value)) return false;
    const [a, b, c] = value.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0 && ![9, 10].includes(c)) || (a === 192 && b === 88 && c === 99)
      || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0 && c === 113));
  }
  if (family !== 6) return false;
  const address = value.toLowerCase().split('%')[0];
  if (!address.startsWith('2') && !address.startsWith('3')) return false;
  if (address.startsWith('2001:db8:') || address.startsWith('2001::') || address.startsWith('3fff:')) return false;
  const lower = address.includes('::') ? address.slice(address.lastIndexOf('::') + 2) : address;
  if (lower.startsWith('ffff:')) return isPublicInternetAddress(lower.slice(5));
  return true;
}

export async function validatePublicHttpUrl(value: unknown, resolve?: Lookup): Promise<URL> {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 HTTP 或 HTTPS 网页地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('仅支持不含账号密码的 HTTP 或 HTTPS 地址');
  let addresses: { address: string; family: number }[];
  try { addresses = await (resolve ? resolve(url.hostname) : lookup(url.hostname, { all: true })); }
  catch { throw new Error('无法解析网页地址'); }
  if (!addresses.length || addresses.some(item => !isPublicInternetAddress(item.address))) {
    throw new Error('禁止访问内网、本机或保留地址');
  }
  return url;
}
