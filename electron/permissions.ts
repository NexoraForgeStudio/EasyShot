import type { PermissionEntry, PermissionKind, PermissionStatus } from '../src/shared/model.js';
import { t } from '../src/shared/messages/index.ts';

export type MediaPermission = 'screen' | 'microphone' | 'camera';

export function assertWindowsRecordingPermissions(
  platform: string,
  requested: { microphone: boolean; camera: boolean },
  read: (media: 'microphone' | 'camera') => string,
): void {
  if (platform !== 'win32') return;
  for (const media of ['microphone', 'camera'] as const) {
    if (!requested[media]) continue;
    const status = read(media);
    if (status !== 'denied' && status !== 'restricted') continue;
    throw new Error(media === 'microphone'
      ? t('Windows 麦克风访问已被关闭，请在隐私设置中允许桌面应用访问麦克风')
      : t('Windows 摄像头访问已被关闭，请在隐私设置中允许桌面应用访问摄像头'));
  }
}

// Every reading is injected so tests do not alter host privacy settings.
export interface PermissionProbe {
  platform: string;
  mediaAccess: (media: MediaPermission) => string;
  accessibilityTrusted: () => boolean;
  inputMonitoring: () => Promise<boolean | null>;
  storageWritable: () => Promise<boolean>;
}

function mediaStatus(value: string): PermissionStatus {
  switch (value) {
    case 'granted': return 'granted';
    case 'denied': return 'denied';
    case 'restricted': return 'restricted';
    case 'not-determined': return 'not-requested';
    default: return 'unknown';
  }
}

// A probe that throws is not the same as a refused permission, so it reports as undetectable.
async function guarded(read: () => PermissionStatus | Promise<PermissionStatus>): Promise<PermissionStatus> {
  try { return await read(); } catch { return 'unknown'; }
}

export async function inspectPermissions(probe: PermissionProbe): Promise<PermissionEntry[]> {
  const mac = probe.platform === 'darwin';
  const windows = probe.platform === 'win32';
  // Windows reports the desktop-app microphone/camera privacy switches through
  // Electron, but does not have macOS Accessibility/Input Monitoring grants.
  const system = async (read: () => PermissionStatus | Promise<PermissionStatus>): Promise<PermissionStatus> => mac ? guarded(read) : 'unsupported';
  const media = async (kind: MediaPermission): Promise<PermissionStatus> =>
    mac || windows ? guarded(() => mediaStatus(probe.mediaAccess(kind))) : 'unsupported';
  const entries: [PermissionKind, Promise<PermissionStatus>][] = [
    ['screen', media('screen')],
    ['storage', guarded(async () => await probe.storageWritable() ? 'granted' : 'denied')],
    ['microphone', media('microphone')],
    ['camera', media('camera')],
    ['accessibility', system(() => probe.accessibilityTrusted() ? 'granted' : 'denied')],
    ['input', system(async () => {
      const allowed = await probe.inputMonitoring();
      return allowed === null ? 'unknown' : allowed ? 'granted' : 'denied';
    })],
  ];
  const report: PermissionEntry[] = [];
  for (const [kind, status] of entries) report.push({ kind, status: await status });
  return report;
}
