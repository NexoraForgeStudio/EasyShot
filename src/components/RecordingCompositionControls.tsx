import { useMemo } from 'react';
import { ArrowsLeftRight, CornersIn, CornersOut } from '@phosphor-icons/react';
import type { RecordingAspectRatio, RecordingComposition, RecordingProject, RecordingTimeline } from '../shared/model';
import { defaultRecordingComposition, RECORDING_ASPECTS, recordingCompositionLayout } from '../shared/recording-composition';
import { t } from '../shared/messages';
import { FrameControls } from './FrameControls';
import { recordingPostSize } from '../shared/recording-post';
import { recordingExportSizePreset } from '../shared/recording-creator-presets';

const SIZE_PRESETS = [['720p', '720p 横屏', '720p (16:9)'], ['1080p', '1080p 横屏', '1080p (16:9)'], ['square', '方形 1080', '1080 (1:1)'], ['portrait', '竖屏 1080', '1080 (9:16)']] as const;
const SCALE_PRESETS = [100, 90, 80, 60, 50, 40, 30, 20];

export function RecordingCompositionControls({ timeline, project, disabled, preview, change }: {
  timeline: RecordingTimeline; project: RecordingProject; disabled: boolean; preview?: string;
  change: (timeline: RecordingTimeline) => void; error: (error: string) => void;
}) {
  const fallback = useMemo(() => defaultRecordingComposition(project.video), [project.id]);
  const composition = timeline.composition ?? fallback;
  const set = (value: RecordingComposition) => change({ ...timeline, composition: value });
  const baseSize = useMemo(() => {
    try { return recordingPostSize(project.video, timeline.crop, timeline.geometry); }
    catch { return { width: project.video.width, height: project.video.height }; }
  }, [project.video, timeline.crop, timeline.geometry]);
  const swappedAspect: RecordingAspectRatio | undefined = composition.aspect === '16:9' ? '9:16'
    : composition.aspect === '9:16' ? '16:9'
      : composition.aspect === '4:3' ? '3:4'
        : composition.aspect === '3:4' ? '4:3' : undefined;
  const sizePreset = SIZE_PRESETS.find(([id]) => {
    const preset = recordingExportSizePreset(id);
    return composition.enabled && composition.aspect === preset.aspect && composition.width === preset.width;
  });
  const scalePreset = SCALE_PRESETS.find(percent => composition.enabled && composition.aspect === 'native'
    && composition.width === Math.max(32, Math.round(baseSize.width * percent / 100 / 2) * 2));
  const presetValue = sizePreset?.[0] ?? (scalePreset === undefined ? '' : `scale-${scalePreset}`);
  let dimensions: string, framing = '';
  try {
    const layout = recordingCompositionLayout(composition, baseSize);
    dimensions = `${layout.width} × ${layout.height}`;
    if (layout.cover) framing = ` · ${t('填充放大至 {width} × {height} 后居中裁切', { width: layout.cover.width, height: layout.cover.height })}`;
  } catch (failure) { dimensions = failure instanceof Error ? failure.message : String(failure); }
  return <>
    <section className="studio-control-group" aria-label={t('输出构图')}>
      <div className="zoom-panel-top">
        <div className="zoom-panel-title">
          <h3>{t('画幅')}</h3>
        </div>
        <label className="studio-check studio-frame-switch" title={t('启用视频背景与构图')}><input aria-label={t('启用视频背景与构图')} type="checkbox" disabled={disabled} checked={composition.enabled} onChange={event => set({ ...composition, enabled: event.target.checked })} /></label>
      </div>
      <div className="studio-ratios" role="group" aria-label={t('画幅')}>
        {(['native', '16:9', '9:16', '1:1', '4:3'] as const).map(aspect =>
          <button type="button" key={aspect} disabled={disabled} aria-pressed={(composition.enabled ? composition.aspect : 'native') === aspect}
            onClick={() => set({ ...composition, enabled: true, aspect, height: undefined })}>
            {aspect === 'native' ? t('原片比例') : aspect}
          </button>)}
      </div>
      <div className="zoom-segmented-mode" role="group" aria-label={t('画幅填充方式')}>
        <button className="zoom-mode-segment" type="button" aria-pressed={composition.fit !== 'cover'} aria-label={t('适应画幅')} title={t('适应·完整留边')} disabled={disabled || !composition.enabled} onClick={() => set({ ...composition, fit: undefined })}><CornersIn size={15} /><span>{t('适应')}</span></button>
        <button className="zoom-mode-segment" type="button" aria-pressed={composition.fit === 'cover'} aria-label={t('填充画幅')} title={t('填充·放大裁切')} disabled={disabled || !composition.enabled} onClick={() => set({ ...composition, fit: 'cover' })}><CornersOut size={15} /><span>{t('填充')}</span></button>
      </div>
    </section>
    <section className="studio-control-group" aria-label={t('录屏背景设置')}>
      <FrameControls slidersFirst value={composition.frame} preview={preview} crop={{ x: 0, y: 0, width: timeline.crop?.width ?? project.video.width, height: timeline.crop?.height ?? project.video.height }} disabled={disabled}
        apply={frame => {
          const none = frame.background === 'transparent' && frame.padding === 0 && frame.radius === 0 && frame.shadow === 'none';
          const padding = frame.background !== 'transparent' && frame.padding === 0 && (!composition.enabled || composition.frame.background === 'transparent')
            ? Math.min(fallback.frame.padding, Math.floor(Math.min(baseSize.width, baseSize.height) / 10)) : frame.padding;
          const next = { ...composition, enabled: !none, frame: { ...frame, padding } };
          set(next);
          return next.frame;
        }} />
    </section>
    <section className="studio-control-group" aria-label={t('输出尺寸')}>
      <h3>{t('输出尺寸')}</h3>
      <div className="recognition-fields">
        <label>{t('画幅')}<select aria-label={t('视频输出画幅')} disabled={disabled || !composition.enabled} value={composition.aspect} onChange={event => {
          const aspect = event.target.value as RecordingAspectRatio;
          if (!RECORDING_ASPECTS.includes(aspect)) return;
          let defaultHeight = Math.max(32, Math.round(composition.width / 2) * 2);
          try { defaultHeight = recordingCompositionLayout(composition, recordingPostSize(project.video, timeline.crop, timeline.geometry)).height; } catch { /* keep the fallback */ }
          set({ ...composition, aspect, ...(aspect === 'custom' ? { height: composition.height ?? defaultHeight } : { height: undefined }) });
        }}><option value="native">{t('原片比例')}</option><option value="4:3">4:3</option><option value="16:9">16:9</option><option value="1:1">1:1</option><option value="3:4">3:4</option><option value="9:16">9:16</option><option value="custom">{t('自定义尺寸')}</option></select></label>
        <label>W (px)<input aria-label={t('构图输出宽度（像素）')} type="number" min="32" max="8192" step="2" disabled={disabled || !composition.enabled} value={composition.width} onChange={event => set({ ...composition, width: Number(event.target.value) })} /></label>
        {composition.aspect === 'custom' && <label>H (px)<input aria-label={t('构图输出高度（像素）')} type="number" min="32" max="8192" step="2" disabled={disabled || !composition.enabled} value={composition.height ?? ''} onChange={event => set({ ...composition, height: Number(event.target.value) })} /></label>}
      </div>
      <div className="recognition-fields studio-size-presets">
        <label>{t('尺寸预设')}<select aria-label={t('视频尺寸预设')} disabled={disabled} value={presetValue} onChange={event => {
          const percent = SCALE_PRESETS.find(percent => event.target.value === `scale-${percent}`);
          if (percent !== undefined) {
            set({ ...composition, enabled: true, aspect: 'native', width: Math.max(32, Math.round(baseSize.width * percent / 100 / 2) * 2), height: undefined });
            return;
          }
          const selected = SIZE_PRESETS.find(([id]) => id === event.target.value);
          if (!selected) return;
          const preset = recordingExportSizePreset(selected[0]);
          set({ ...composition, enabled: true, aspect: preset.aspect, width: preset.width, height: undefined });
        }}>
          <option value="">{t('自定义')}</option>
          <optgroup label={t('常用导出尺寸')}>{SIZE_PRESETS.map(([id, label, short]) => <option key={id} value={id} title={t(label)}>{short}</option>)}</optgroup>
          <optgroup label={t('按原片缩放')}>{SCALE_PRESETS.map(percent => <option key={percent} value={`scale-${percent}`}>{percent}%</option>)}</optgroup>
        </select></label>
        {swappedAspect && <button className="studio-icon-btn" type="button" title={t('切换画幅横竖向')} aria-label={t('切换画幅横竖向')} disabled={disabled || !composition.enabled} onClick={() => set({ ...composition, aspect: swappedAspect, height: undefined })}><ArrowsLeftRight size={14} /></button>}
      </div>
      <p role="status" className="studio-readout compact-status">{t('构图输出：{dimensions}{framing}', { dimensions, framing })}</p>
    </section>
  </>;
}
