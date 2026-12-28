import type { RecordingPreferences, RecordingShortcutAppearance } from './model.js';
import { defaultRecordingClickAppearance, parseRecordingClickAppearance } from './recording-click.ts';
import { parseRecordingShortcutAppearance } from './recording-shortcut.ts';
import { parseRecordingCameraShape } from './recording-camera.ts';
import { parseRecordingQuality } from './recording-quality.ts';
import { parseRecordingVideo } from './recording-video.ts';

const defaultShortcutAppearance: RecordingShortcutAppearance = { position: 'bottom-center', size: 24, theme: 'dark' };

/** Unset appearance fields keep new recordings on the older project version, so defaults are not written back. */
export function isDefaultShortcutAppearance(value: RecordingShortcutAppearance): boolean {
  return value.position === defaultShortcutAppearance.position && value.size === defaultShortcutAppearance.size && value.theme === defaultShortcutAppearance.theme;
}

export function defaultRecordingPreferences(): RecordingPreferences {
  return {
    microphone: false, systemAudio: false,
    camera: false, cameraCorner: 'right', cameraShape: 'rounded', showCameraMonitor: true,
    clicks: false, clickAppearance: defaultRecordingClickAppearance(),
    shortcuts: false, shortcutAppearance: defaultShortcutAppearance,
    zoom: false, sizeMode: 'native', outputWidth: 1920, fps: 30, output: 'video', annotations: false, dimOutsideSelection: false,
    stopMotion: false, stopMotionInterval: 500, countdownSeconds: 3,
  };
}

const PREFERENCES = ['microphone', 'systemAudio', 'camera', 'cameraCorner', 'cameraShape', 'showCameraMonitor',
  'clicks', 'clickAppearance', 'shortcuts', 'shortcutAppearance', 'zoom', 'sizeMode', 'outputWidth', 'fps', 'quality',
  'output', 'annotations', 'dimOutsideSelection', 'stopMotion', 'stopMotionInterval', 'countdownSeconds'] as const;
type Key = (typeof PREFERENCES)[number];

function one<T>(value: unknown, name: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error(`录屏偏好中的${name}设置无效`);
  return value as T;
}
function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`录屏偏好中的${name}必须是开或关`);
  return value;
}
function whole(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`录屏偏好中的${name}须为 ${min}–${max} 的整数`);
  }
  return value;
}

export function parseRecordingPreferences(value: unknown): RecordingPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('录屏偏好设置无效');
  const v = value as Record<string, unknown>;
  for (const key of PREFERENCES) if (!['quality', 'output', 'annotations', 'dimOutsideSelection', 'countdownSeconds'].includes(key) && !(key in v)) throw new Error(`录屏偏好缺少设置项：${key}`);
  if (Object.keys(v).some(key => !PREFERENCES.includes(key as Key))) throw new Error('录屏偏好包含未知设置项');
  const sizeMode = one(v.sizeMode, '输出尺寸', ['native', 'width'] as const);
  const outputWidth = whole(v.outputWidth, '输出宽度', 16, 7680);
  if (outputWidth % 2 !== 0) throw new Error('录屏偏好中的输出宽度必须是偶数');
  // Reuse recording validation to enforce the same frame rate and pixel limits at export.
  const { fps } = parseRecordingVideo({ fps: v.fps, ...(sizeMode === 'width' ? { width: outputWidth } : {}) });
  return {
    microphone: flag(v.microphone, '麦克风'), systemAudio: flag(v.systemAudio, '系统音频'),
    camera: flag(v.camera, '摄像头画中画'), cameraCorner: one(v.cameraCorner, '摄像头位置', ['left', 'right'] as const),
    cameraShape: parseRecordingCameraShape(v.cameraShape), showCameraMonitor: flag(v.showCameraMonitor, '人像悬浮窗'),
    clicks: flag(v.clicks, '鼠标点击'), clickAppearance: parseRecordingClickAppearance(v.clickAppearance),
    shortcuts: flag(v.shortcuts, '快捷键'), shortcutAppearance: parseRecordingShortcutAppearance(v.shortcutAppearance),
    zoom: flag(v.zoom, '缩放强调'), sizeMode, outputWidth, fps,
    ...(v.quality === undefined ? {} : { quality: parseRecordingQuality(v.quality) }),
    output: v.output === undefined ? 'video' : one(v.output, '输出格式', ['video', 'gif'] as const),
    annotations: v.annotations === undefined ? false : flag(v.annotations, '实时标注'),
    dimOutsideSelection: v.dimOutsideSelection === undefined ? false : flag(v.dimOutsideSelection, '选区外压暗'),
    stopMotion: flag(v.stopMotion, '定格相机'), stopMotionInterval: whole(v.stopMotionInterval, '定格间隔', 100, 10000),
    countdownSeconds: v.countdownSeconds === undefined ? 3 : one(v.countdownSeconds, '开始倒计时', [0, 3, 5, 10] as const),
  };
}
