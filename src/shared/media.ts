import type { AudioCapabilities } from './model.js';
import { t } from './messages/index.ts';

export const MAX_RECORDING_BYTES = 1024 * 1024 * 1024;
export const MAX_IMPORTED_VIDEO_MS = 3 * 60 * 60 * 1000;
export const MAX_RECORDING_MS = 30 * 60 * 1000;
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;

export function recordingChunkDecision(current: number, chunk: number): { accepted: boolean; limitReached: boolean } {
  if (!Number.isSafeInteger(current) || current < 0 || current > MAX_RECORDING_BYTES
    || !Number.isSafeInteger(chunk) || chunk < 1 || chunk > MAX_CHUNK_BYTES) throw new Error(t('无效的录制分块或分块超过 16 MB'));
  return { accepted: current + chunk <= MAX_RECORDING_BYTES, limitReached: current + chunk >= MAX_RECORDING_BYTES };
}

export function audioCapabilities(platform: string, systemVersion: string, packaged: boolean): AudioCapabilities {
  if (platform === 'win32') return { systemAudio: true, reason: t('录制系统混音；某些窗口来源可能由系统限制。') };
  if (platform === 'darwin') {
    const [major, minor = 0] = systemVersion.split('.').map(Number);
    if (major < 14 || (major === 14 && minor < 2)) return { systemAudio: false, reason: t('系统音频需要 macOS 14.2 或更新版本。') };
    if (!packaged) return { systemAudio: false, reason: t('开发宿主未声明系统音频权限，请使用打包后的 EasyShot。') };
    return { systemAudio: true, reason: t('需要 macOS 系统音频权限；使用系统混音，不保证只包含所选窗口。') };
  }
  return { systemAudio: false, reason: t('当前版本不支持此平台的系统音频，请使用麦克风或无声录制。') };
}
