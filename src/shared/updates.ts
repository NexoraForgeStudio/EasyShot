export interface UpdatePreferences {
  autoCheck: boolean;
  autoDownload: boolean;
}

export type UpdatePhase = 'unsupported' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  preferences: UpdatePreferences;
  // Whether this platform installs the signed release in place (macOS) or has to hand the installer to
  // the browser (an unsigned Windows build). The panel swaps its wording and its button on this.
  inAppInstall?: boolean;
  checkedAt?: string;
  latestVersion?: string;
  releaseDate?: string;
  releaseNotes?: string;
  // Resolved from the feed so the UI can hand the installer to the browser on platforms that refuse
  // to install an unsigned package in place.
  downloadUrl?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  error?: string;
}

export const autoCheckIntervalMs = 24 * 60 * 60 * 1000;
/** The public download page. It stays reachable even when the update feed has no release yet. */
export const officialDownloadUrl = 'https://easyshot.org/download/';

export function defaultUpdatePreferences(): UpdatePreferences {
  // macOS installs its signed release in place, so downloading automatically is the useful default.
  // Windows cannot install an unsigned package, where the same flag means "open the download page".
  return { autoCheck: true, autoDownload: true };
}

export function parseUpdatePreferences(value: unknown): UpdatePreferences {
  const keys = ['autoCheck', 'autoDownload'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))
    || keys.some(key => !(key in value))) throw new Error('更新设置格式无效');
  const record = value as Record<string, unknown>;
  for (const key of keys) if (typeof record[key] !== 'boolean') throw new Error('更新设置必须为开或关');
  return { autoCheck: record.autoCheck as boolean, autoDownload: record.autoDownload as boolean };
}

export function parseCheckedAt(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('更新检查时间无效');
  return value;
}

/** A launch only reaches for the feed once a day, and never when the user turned the check off. */
export function dueForAutoCheck(preferences: UpdatePreferences, checkedAt: string | undefined, now: number): boolean {
  if (!preferences.autoCheck) return false;
  if (checkedAt === undefined) return true;
  const at = Date.parse(checkedAt);
  if (!Number.isFinite(at)) return true;
  return now - at >= autoCheckIntervalMs;
}

export function releaseNotesText(value: unknown): string {
  const notes = typeof value === 'string' ? [value]
    : Array.isArray(value) ? value.map(item => (item && typeof item === 'object' && 'note' in item
      ? (item as { note: unknown }).note : item))
    : [];
  return notes.filter((note): note is string => typeof note === 'string' && note.trim().length > 0)
    .map(note => note.trim()).join('\n').slice(0, 4000);
}