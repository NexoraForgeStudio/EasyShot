import { legacyCredit } from './legacy-media.ts';
import type { RecordingVideoOverlayAsset, RecordingVideoOverlayLayer } from './model.js';
import { t } from './messages/index.ts';

export const MAX_RECORDING_VIDEO_OVERLAYS = 4;
export const MAX_RECORDING_VIDEO_OVERLAY_BYTES = 100 * 1024 * 1024;

function object(value: unknown, keys: string[], message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(message);
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t('{label}须为 {min} 至 {max} 的整数', { label: t(label), min, max }));
  return value;
}
function percent(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new Error(t('{label}须为整数百分比', { label: t(label) }));
  return Math.round(value * 100) / 100;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error(t('视频叠加标识无效'));
  return value;
}

export function parseRecordingVideoOverlayAsset(value: unknown): RecordingVideoOverlayAsset {
  const v = object(value, ['fileName', 'bytes', 'sha256', 'durationMs', 'width', 'height', 'name', 'stock'], t('视频素材字段无效'));
  if (typeof v.fileName !== 'string' || !/^overlay-[a-f0-9]{64}\.video$/.test(v.fileName)) throw new Error(t('视频素材文件名无效'));
  if (typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.sha256) || v.fileName !== `overlay-${v.sha256}.video`) throw new Error(t('视频素材校验值无效'));
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 200 || /[\/\\\x00-\x1f\x7f]/.test(v.name)) throw new Error(t('视频素材名称无效'));
  return {
    fileName: v.fileName, ...legacyCredit(v.stock, 'video'), bytes: integer(v.bytes, 4, MAX_RECORDING_VIDEO_OVERLAY_BYTES, '视频素材大小'),
    sha256: v.sha256, durationMs: integer(v.durationMs, 100, 30 * 60 * 1000, '视频素材时长'),
    width: integer(v.width, 1, 8192, '视频素材宽度'), height: integer(v.height, 1, 8192, '视频素材高度'), name: v.name.trim(),
  };
}

export function parseRecordingVideoOverlay(value: unknown, duration: number): RecordingVideoOverlayLayer {
  const v = object(value, ['id', 'start', 'end', 'lane', 'x', 'y', 'width', 'height', 'opacity', 'asset'], t('视频叠加图层字段无效'));
  const start = integer(v.start, 0, duration, '视频叠加起点'), end = integer(v.end, 0, duration, '视频叠加终点');
  if (end - start < 100) throw new Error(t('视频叠加至少显示 100 毫秒'));
  return {
    id: id(v.id), start, end,
    ...(v.lane === undefined ? {} : { lane: integer(v.lane, 0, MAX_RECORDING_VIDEO_OVERLAYS - 1, '视频叠加轨道') }),
    x: percent(v.x, 0, 1, '视频叠加横坐标'), y: percent(v.y, 0, 1, '视频叠加纵坐标'),
    width: percent(v.width, .02, 1, '视频叠加宽度'), height: percent(v.height, .02, 1, '视频叠加高度'),
    opacity: integer(v.opacity, 1, 100, '视频叠加不透明度'), asset: parseRecordingVideoOverlayAsset(v.asset),
  };
}

export function parseRecordingVideoOverlays(value: unknown, duration: number): RecordingVideoOverlayLayer[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_RECORDING_VIDEO_OVERLAYS) throw new Error(t('视频叠加最多 {count} 层', { count: MAX_RECORDING_VIDEO_OVERLAYS }));
  const layers = value.map(layer => parseRecordingVideoOverlay(layer, duration));
  if (new Set(layers.map(layer => layer.id)).size !== layers.length) throw new Error(t('视频叠加标识不能重复'));
  return layers;
}

export function recordingVideoOverlayStage(layer: RecordingVideoOverlayLayer, index: number, videoWidth: number, videoHeight: number, input: string, output: string): string {
  const width = Math.max(2, Math.round(videoWidth * layer.width)), height = Math.max(2, Math.round(videoHeight * layer.height));
  const x = Math.round(videoWidth * layer.x - width / 2), y = Math.round(videoHeight * layer.y - height / 2);
  const start = Number((layer.start / 1000).toFixed(3)), end = Number((layer.end / 1000).toFixed(3));
  return `[${input}]setpts=PTS-STARTPTS,scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease,format=rgba,pad=w=${width}:h=${height}:x=(ow-iw)/2:y=(oh-ih)/2:color=black@0,colorchannelmixer=aa=${Number((layer.opacity / 100).toFixed(2))},setpts=PTS-STARTPTS+${start}/TB[overlayVideo${index}];[${output}][overlayVideo${index}]overlay@video${index}=x=${x}:y=${y}:eof_action=pass:enable='between(t,${start},${end})'[videoOverlay${index}]`;
}
