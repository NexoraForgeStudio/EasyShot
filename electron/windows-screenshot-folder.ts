import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

export function parseWindowsScreenshotFolder(value: unknown): string {
  if (!value || typeof value !== 'object' || !('path' in value) || typeof value.path !== 'string'
    || !value.path || value.path.length > 32767 || /[\0\r\n]/.test(value.path)
    || !win32.isAbsolute(value.path) || !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(value.path)) {
    throw new Error('Windows 系统截图目录无效，请手动添加截图保存文件夹');
  }
  // Reject device namespaces and filesystem roots, neither is a screenshot folder.
  if (/^\\\\[?.][\\/]/.test(value.path)) throw new Error('Windows 系统截图目录无效');
  const path = win32.normalize(value.path);
  if (path === win32.parse(path).root) throw new Error('Windows 系统截图目录无效');
  return path;
}

export async function windowsScreenshotFolder(binary: string): Promise<string> {
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)(binary, ['--screenshot-folder'], {
      windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024,
    }));
  } catch (cause) {
    throw new Error('无法读取 Windows 系统截图目录，请手动添加截图保存文件夹', { cause });
  }
  let value: unknown;
  try { value = JSON.parse(stdout); }
  catch (cause) { throw new Error('Windows 系统截图目录无效，请手动添加截图保存文件夹', { cause }); }
  return parseWindowsScreenshotFolder(value);
}
