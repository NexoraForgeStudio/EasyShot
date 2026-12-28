import { t } from './messages/index.ts';
import type { RecordingCameraShape, RecordingTextLayer } from './model.js';
import { defaultRecordingTextLayer, parseRecordingTextLayer } from './recording-text.ts';

export type RecordingExportSizePreset = '720p' | '1080p' | 'square' | 'portrait';

export function watermarkTextLayer(id: string, duration: number): RecordingTextLayer {
  return parseRecordingTextLayer({
    ...defaultRecordingTextLayer(id, duration),
    text: 'EasyShot', x: .95, y: .9, size: 18, opacity: 65, weight: 'bold', align: 'right', color: '#ffffff', background: undefined,
  }, duration);
}

export function memeTextLayers(topId: string, bottomId: string, duration: number): RecordingTextLayer[] {
  const top = defaultRecordingTextLayer(topId, duration), bottom = defaultRecordingTextLayer(bottomId, duration);
  return [
    parseRecordingTextLayer({ ...top, text: t('上方标题'), x: .5, y: .12, size: 34, weight: 'bold', align: 'center', color: '#ffffff', background: '#000000' }, duration),
    parseRecordingTextLayer({ ...bottom, text: t('下方标题'), x: .5, y: .88, size: 34, weight: 'bold', align: 'center', color: '#ffffff', background: '#000000' }, duration),
  ];
}

export function cameraSplitScreen<T extends { visible: boolean; x: number; y: number; width: number; height: number; shape?: RecordingCameraShape }>(camera: T) {
  return { ...camera, visible: true, x: .5, y: 0, width: .5, height: 1, shape: 'rectangle' as const };
}

export function recordingExportSizePreset(id: RecordingExportSizePreset): { width: number; aspect: '16:9' | '1:1' | '9:16' } {
  switch (id) {
    case '720p': return { width: 1280, aspect: '16:9' };
    case '1080p': return { width: 1920, aspect: '16:9' };
    case 'square': return { width: 1080, aspect: '1:1' };
    case 'portrait': return { width: 1080, aspect: '9:16' };
    default: throw new Error(t('导出尺寸预设无效'));
  }
}
