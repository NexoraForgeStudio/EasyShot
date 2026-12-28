import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Rect } from '../src/shared/model.js';

export function supportsNativeDesktop(platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

export function nativeHelperPath(root: string, packaged: boolean, role: 'input' | 'desktop' | 'recording-screen' | 'scroll-frames' | 'ocr', platform = process.platform, arch = process.arch): string {
  if (!supportsNativeDesktop(platform)) throw new Error('当前平台尚未实现原生桌面功能');
  const directory = packaged ? join(root, 'input') : join(root, 'input', `${platform}-${arch}`);
  return join(directory, platform === 'win32' && role !== 'ocr' ? 'easyshot-win.exe' : `easyshot-${role}${platform === 'win32' ? '.exe' : ''}`);
}

export function ffmpegResourcePath(root: string, packaged: boolean, platform = process.platform, arch = process.arch): string {
  const base = join(root, 'ffmpeg');
  if (packaged) return base;
  const isolated = join(base, `${platform}-${arch}`);
  return existsSync(isolated) ? isolated : base;
}

export interface NativeDisplay { id: string; bounds: Rect }

export function isNativeId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}

export function validateNativeRect(value: unknown): Rect {
  if (!value || typeof value !== 'object') throw new Error('原生桌面坐标无效');
  const rect = value as Rect;
  if (!(['x', 'y', 'width', 'height'] as const).every(key => typeof rect[key] === 'number' && Number.isFinite(rect[key]) && Math.abs(rect[key]) <= 1_000_000)
    || rect.width <= 0 || rect.height <= 0) throw new Error('原生桌面坐标无效');
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

export function parseNativeDisplays(value: unknown): NativeDisplay[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) throw new Error('原生显示器列表无效');
  const displays = value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('id' in entry) || !isNativeId(entry.id) || !('bounds' in entry)) throw new Error('原生显示器信息无效');
    return { id: entry.id, bounds: validateNativeRect(entry.bounds) };
  });
  if (new Set(displays.map(display => display.id)).size !== displays.length) throw new Error('原生显示器标识重复');
  return displays;
}

export function mapNativeDesktopRect(rect: Rect, convert: (rect: Rect) => Rect): Rect {
  // Electron's OS-aware converter, not global scaling, handles per-display DPI
  // and physical negative origins. Validate both sides before using the result.
  return validateNativeRect(convert(validateNativeRect(rect)));
}

// Electron's Windows display IDs are NOT HMONITORs or monitor ordinals.
// Match physical geometry instead; fail closed if a monitor was unplugged or cannot be matched.
export function matchNativeDisplay(displays: NativeDisplay[], bounds: Rect): string {
  validateNativeRect(bounds);
  const matches = displays.filter(display => (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(display.bounds[key] - bounds[key]) <= 2));
  if (matches.length !== 1) throw new Error('无法唯一匹配原生显示器，请检查显示器配置后重试');
  return matches[0].id;
}

export async function resolveNativeDisplay(binary: string, physicalBounds: Rect): Promise<string> {
  const { stdout } = await promisify(execFile)(binary, ['--capture-displays'], { timeout: 5000, maxBuffer: 32 * 1024, windowsHide: true });
  const displays = parseNativeDisplays(JSON.parse(stdout));
  return matchNativeDisplay(displays, physicalBounds);
}
