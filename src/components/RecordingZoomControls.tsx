import { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowDownRight, ArrowUpLeft, ArrowUpRight, Checks, Circle, CrosshairSimple, HandTap, MagnifyingGlassPlus, Plus, Sparkle, Trash } from '@phosphor-icons/react';
import type { RecordingComposition, RecordingProject, RecordingTimeline, RecordingZoom } from '../shared/model';
import {
  defaultRecordingComposition,
  DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN,
  DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED,
  MAX_RECORDING_ZOOMS,
  parseRecordingComposition,
  recordingZoomCentreBounds,
} from '../shared/recording-composition';
import { t } from '../shared/messages';
import { recordingZoomAdd } from '../shared/recording-zoom-lane';
import { suggestRecordingZooms } from '../shared/recording-zoom-suggestions';

// Quick magnitudes and ramp lengths, stated as the multipliers this app actually accepts (1–4).
const LEVELS = [1.5, 2, 2.5, 3, 4];
const RAMPS = [['快速 150 ms', 150], ['平衡 350 ms', 350], ['平滑 700 ms', 700]] as const;

export function RecordingZoomControls({ timeline, project, head, disabled, preview, change, error, selected, onSelect, onUseRawScreen }: {
  timeline: RecordingTimeline; project: RecordingProject; head: number; disabled: boolean; preview?: string;
  change: (timeline: RecordingTimeline) => void; error: (error: string) => void;
  selected?: number; onSelect?: (index: number | undefined) => void; onUseRawScreen?: () => void;
}) {
  const [suggestions, setSuggestions] = useState<RecordingZoom[]>();
  useEffect(() => setSuggestions(undefined), [timeline, project.id]);
  const fallback = useMemo(() => defaultRecordingComposition(project.video), [project.id]);
  const composition = timeline.composition ?? fallback;
  const raw = timeline.source === 'screen', zoomLocked = disabled || !raw;
  const active = selected !== undefined && selected >= 0 && selected < composition.zooms.length ? selected : undefined;
  const positions = project.events.some(event => event.type === 'pointer' || event.type === 'click');
  const set = (value: RecordingComposition) => change({ ...timeline, composition: value });
  function zoom(index: number, update: Partial<RecordingZoom>) {
    set({ ...composition, zooms: composition.zooms.map((z, i) => i === index ? { ...z, ...update } : z) });
  }
  function centre(index: number, x: number, y: number, scale: number) {
    const bounds = recordingZoomCentreBounds(scale);
    zoom(index, { scale, x: Math.min(bounds.hi, Math.max(bounds.lo, x)), y: Math.min(bounds.hi, Math.max(bounds.lo, y)) });
  }
  const activeItem = active !== undefined ? composition.zooms[active] : undefined;
  return <section className="studio-control-group studio-zoom-group" aria-label={t('可编辑缩放区间')}>
    <div className="zoom-panel-top">
      <div className="zoom-panel-title">
        <MagnifyingGlassPlus size={16} weight="bold" />
        <h3>{activeItem ? t('缩放片段') : t('缩放区间')}</h3>
      </div>
      <div className="zoom-panel-top-actions" role="group" aria-label={t('缩放建议与添加')}>
        {activeItem && <span className="zoom-mode-badge">{t(activeItem.follow ? '自动' : '手动')}</span>}
        <button className="studio-icon-btn" type="button" title={t('生成缩放建议')} aria-label={t('生成缩放建议')}
          disabled={zoomLocked || !project.events.some(event => event.type === 'click') || composition.zooms.length >= MAX_RECORDING_ZOOMS}
          onClick={() => {
            try { setSuggestions(suggestRecordingZooms(timeline, project.durationMs, project.events, project.cursorCapture)); }
            catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
          }}><Sparkle size={14} /></button>
        <button className="studio-icon-btn primary" type="button" title={t('添加缩放区间')} aria-label={t('添加缩放区间')}
          disabled={zoomLocked || composition.zooms.length >= MAX_RECORDING_ZOOMS}
          onClick={() => {
            try { addZoom(); } catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
          }}><Plus size={14} weight="bold" /></button>
        {composition.zooms.length > 0 && <button className="studio-icon-btn danger" type="button" disabled={zoomLocked}
          title={t('删除所有缩放')} aria-label={t('删除所有缩放')}
          onClick={() => { set({ ...composition, zooms: [] });onSelect?.(undefined); }}><Trash size={14} /></button>}
      </div>
    </div>
    {!raw && onUseRawScreen && <div className="zoom-raw-cta">
      <button className="studio-primary full" type="button" disabled={disabled} onClick={onUseRawScreen}>{t('改用可编辑屏幕')}</button>
    </div>}
    {suggestions !== undefined && <div className="zoom-suggestions-box" aria-label={t('缩放建议预览')}>
      <p role="status" className="studio-readout">{suggestions.length ? t('已生成 {count} 条建议，尚未应用。修改时间线会清除本次预览，请重新生成。', { count: suggestions.length }) : t('没有可追加的建议：点击不在保留片段内、与现有区间冲突或已达 64 段。')}</p>
      {suggestions.length > 0 && <button className="studio-chip primary" disabled={zoomLocked} onClick={() => {
        try {
          const current = suggestRecordingZooms(timeline, project.durationMs, project.events, project.cursorCapture);
          set(parseRecordingComposition({ ...composition, zooms: [...composition.zooms, ...current] }, project.durationMs, project.events));
        } catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
      }}>{t('追加全部缩放建议')}</button>}
    </div>}
    {composition.zooms.length > 1 && <select className="studio-range-picker" aria-label={t('选择缩放区间')} value={active ?? 0}
      onChange={event => onSelect?.(Number(event.target.value))}>
      {composition.zooms.map((z,index) => <option key={index} value={index}>{t('区间 {index}', { index:index+1 })} · {z.scale}×</option>)}
    </select>}
    {active !== undefined ? <ol className="timeline-segments zoom-list">{composition.zooms.slice(active, active + 1).map((z, offset) => {
      const index = active + offset;
      const bounds = recordingZoomCentreBounds(z.scale), follow = z.follow, speed = z.followSpeed ?? DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED;
      const margin = z.focusMargin ?? DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN;
      const maxRamp = Math.max(0, Math.floor((z.end - z.start) / 2));
      return <li key={index} className={`zoom-item${index === selected ? ' selected' : ''}`}>
        <div className="zoom-segmented-mode" role="group" aria-label={t('缩放 {index} 对焦方式', { index: index + 1 })}>
          <button type="button" className="zoom-mode-segment" aria-pressed={!follow} aria-label={t('缩放 {index} 手动中心', { index: index + 1 })}
            disabled={zoomLocked} onClick={() => zoom(index, { follow: false })}><HandTap size={15} /><span>{t('手动')}</span></button>
          <button type="button" className="zoom-mode-segment" aria-pressed={follow} aria-label={t('缩放 {index} 跟随光标', { index: index + 1 })}
            disabled={zoomLocked || !positions} onClick={() => zoom(index, { follow: true, followSpeed: speed, focusMargin: margin })}><CrosshairSimple size={15} /><span>{t('自动')}</span></button>
        </div>

        <div className="zoom-section-divider" />

        <div className="zoom-control-block" role="group" aria-label={t('缩放 {index} 快捷设置', { index: index + 1 })}>
          <div className="zoom-block-head">
            <span className="zoom-block-label">{t('缩放级别')}</span>
            <label className="zoom-value-pill"><input disabled={zoomLocked} aria-label={t('缩放 {index} 倍率', { index: index + 1 })} type="number" min="1" max="4" step="0.1" value={z.scale}
              onChange={event => zoom(index, { scale: Number(event.target.value) })} /><span>x</span></label>
          </div>
          <div className="zoom-slider-line">
            <span className="zoom-slider-bound">1x</span>
            <input type="range" aria-label={t('缩放 {index} 倍率滑块', { index: index + 1 })} min="1" max="4" step="0.1" value={Math.min(4, Math.max(1, z.scale))}
              disabled={zoomLocked} onChange={event => centre(index, z.x, z.y, Number(event.target.value))} />
            <span className="zoom-slider-bound">4x</span>
          </div>
          <div className="zoom-preset-pills">
            {LEVELS.map(level => <button key={level} className="zoom-pill" type="button" aria-pressed={z.scale === level}
              aria-label={t('缩放到 {level}×', { level })} disabled={zoomLocked}
              onClick={() => centre(index, z.x, z.y, level)}>{level.toFixed(1)}x</button>)}
          </div>

          <div className="zoom-block-head" style={{ marginTop: 10 }}>
            <span className="zoom-block-label">{t('过渡平滑度')}</span>
            <label className="zoom-value-pill"><input disabled={zoomLocked} aria-label={t('缩放 {index} 进出动画（毫秒）', { index: index + 1 })} type="number" min="0"
              max={maxRamp} step="1" value={z.transition} onChange={event => zoom(index, { transition: Number(event.target.value) })} /><span>ms</span></label>
          </div>
          <div className="zoom-slider-line">
            <span className="zoom-slider-bound">{t('快')}</span>
            <input type="range" aria-label={t('缩放 {index} 过渡平滑滑块', { index: index + 1 })} min="0" max={Math.max(150, maxRamp)} step="10" value={Math.min(maxRamp, z.transition)}
              disabled={zoomLocked} onChange={event => zoom(index, { transition: Number(event.target.value) })} />
            <span className="zoom-slider-bound">{t('平滑')}</span>
          </div>
          <div className="zoom-preset-pills">
            {RAMPS.map(([label, ms]) => <button key={ms} className="zoom-pill" type="button" aria-pressed={z.transition === ms}
              aria-label={t(label)} disabled={zoomLocked}
              onClick={() => zoom(index, { transition: Math.min(ms, maxRamp) })}>{t(ms === 150 ? '快' : ms === 350 ? '平衡' : '平滑')}</button>)}
            <button className="studio-icon-btn" type="button" title={t('进出动画应用到全部区间')} aria-label={t('进出动画应用到全部区间')}
              disabled={zoomLocked || composition.zooms.length < 2}
              onClick={() => set({ ...composition, zooms: composition.zooms.map(other => ({ ...other, transition: z.transition })) })}><Checks size={14} /></button>
          </div>
        </div>

        <div className="zoom-section-divider" />

        {follow && <div className="zoom-follow-settings">
          <div className="frame-slider-row">
            <span className="frame-slider-label">{t('跟随速度')}</span>
            <input type="range" aria-label={t('缩放 {index} 跟随速度', { index: index + 1 })} min="0.2" max="1" step="0.05" value={speed}
              disabled={zoomLocked} onChange={event => zoom(index, { followSpeed: Number(event.target.value) })} />
            <span className="frame-slider-value">{speed.toFixed(2)}</span>
          </div>
          <div className="frame-slider-row">
            <span className="frame-slider-label">{t('焦点边界')}</span>
            <input type="range" aria-label={t('缩放 {index} 焦点边界', { index: index + 1 })} min="0.2" max="0.9" step="0.05" value={margin}
              disabled={zoomLocked} onChange={event => zoom(index, { focusMargin: Number(event.target.value) })} />
            <span className="frame-slider-value">{Math.round(margin * 100)}%</span>
          </div>
        </div>}
        {!follow && <div className="zoom-manual-settings">
          <span className="zoom-block-label">{t('缩放中心')}</span>
          <div className="zoom-centre-pad" style={{ aspectRatio: `${project.video.width} / ${project.video.height}`, ...(preview ? { backgroundImage: `url(${preview})`, backgroundSize: 'cover', backgroundPosition: 'center' } : {}) }}
            aria-label={t('缩放 {index} 中心选取', { index: index + 1 })} onPointerDown={event => {
              if (zoomLocked) return;
              event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
              const box = event.currentTarget.getBoundingClientRect();
              centre(index, (event.clientX - box.left) / Math.max(1, box.width), (event.clientY - box.top) / Math.max(1, box.height), z.scale);
            }}>
            <span className="zoom-centre-crop" style={{ left: `${(z.x - 0.5 / z.scale) * 100}%`, top: `${(z.y - 0.5 / z.scale) * 100}%`, width: `${100 / z.scale}%`, height: `${100 / z.scale}%` }} aria-hidden="true" />
            <span className="zoom-centre-safe" style={{ left: `${bounds.lo * 100}%`, top: `${bounds.lo * 100}%`, width: `${(bounds.hi - bounds.lo) * 100}%`, height: `${(bounds.hi - bounds.lo) * 100}%` }} aria-hidden="true" />
            <span className="zoom-centre-ring" style={{ left: `${z.x * 100}%`, top: `${z.y * 100}%` }} aria-hidden="true">
              <span className="zoom-centre-dot" />
            </span>
          </div>
          <div className="zoom-center-presets" role="group" aria-label={t('缩放 {index} 中心预设', { index: index + 1 })}>
            <button type="button" className="zoom-center-icon-btn" title={t('左上')} aria-label={t('左上')} disabled={zoomLocked} aria-pressed={Math.abs(z.x - bounds.lo) < 0.02 && Math.abs(z.y - bounds.lo) < 0.02} onClick={() => centre(index, bounds.lo, bounds.lo, z.scale)}><ArrowUpLeft size={15} /></button>
            <button type="button" className="zoom-center-icon-btn" title={t('右上角')} aria-label={t('右上角')} disabled={zoomLocked} aria-pressed={Math.abs(z.x - bounds.hi) < 0.02 && Math.abs(z.y - bounds.lo) < 0.02} onClick={() => centre(index, bounds.hi, bounds.lo, z.scale)}><ArrowUpRight size={15} /></button>
            <button type="button" className="zoom-center-icon-btn" title={t('中心')} aria-label={t('中心')} disabled={zoomLocked} aria-pressed={Math.abs(z.x - 0.5) < 0.02 && Math.abs(z.y - 0.5) < 0.02} onClick={() => centre(index, 0.5, 0.5, z.scale)}><Circle size={14} /></button>
            <button type="button" className="zoom-center-icon-btn" title={t('左下')} aria-label={t('左下')} disabled={zoomLocked} aria-pressed={Math.abs(z.x - bounds.lo) < 0.02 && Math.abs(z.y - bounds.hi) < 0.02} onClick={() => centre(index, bounds.lo, bounds.hi, z.scale)}><ArrowDownLeft size={15} /></button>
            <button type="button" className="zoom-center-icon-btn" title={t('右下角')} aria-label={t('右下角')} disabled={zoomLocked} aria-pressed={Math.abs(z.x - bounds.hi) < 0.02 && Math.abs(z.y - bounds.hi) < 0.02} onClick={() => centre(index, bounds.hi, bounds.hi, z.scale)}><ArrowDownRight size={15} /></button>
          </div>
          <div className="zoom-compact-coords">
            {(['x', 'y'] as const).map(key => <label key={key}><span>{key.toUpperCase()}%</span><input aria-label={t('缩放 {index} 中心 {axis}（%）', { index: index + 1, axis: key.toUpperCase() })}
              type="number" min="0" max="100" step="1" disabled={zoomLocked} value={Math.round(z[key] * 100)} onChange={event => centre(index, key === 'x' ? Number(event.target.value) / 100 : z.x, key === 'y' ? Number(event.target.value) / 100 : z.y, z.scale)} /></label>)}
          </div>
        </div>}

        <div className="zoom-item-foot">
          <button type="button" className="zoom-item-title" aria-pressed={index === selected} aria-label={t('选中缩放区间 {index}', { index: index + 1 })}
            disabled={zoomLocked} onClick={() => onSelect?.(index)}>#{index + 1}</button>
          {(['start', 'end'] as const).map(key => <label key={key} className="zoom-time-field"><span>{key === 'start' ? t('起点') : t('终点')}</span><input disabled={zoomLocked}
            aria-label={t('缩放 {index} {edge}（秒）', { index: index + 1, edge: t(key === 'start' ? '起点' : '终点') })} type="number" min="0" max={project.durationMs / 1000} step="0.001"
            value={z[key] / 1000} onChange={event => zoom(index, { [key]: Math.round(Number(event.target.value) * 1000) })} /></label>)}
          <label className="studio-check zoom-enable-check" title={t('启用')}><input aria-label={t('缩放 {index} 启用', { index: index + 1 })} type="checkbox" disabled={zoomLocked}
            checked={z.enabled !== false} onChange={event => zoom(index, { enabled: event.target.checked })} /></label>
          <button className="studio-icon-btn danger" type="button" disabled={zoomLocked} title={t('删除缩放区间')} aria-label={t('删除缩放区间 {index}', { index: index + 1 })}
            onClick={() => { set({ ...composition, zooms: composition.zooms.filter((_, i) => i !== index) });onSelect?.(undefined); }}><Trash size={14} /></button>
        </div>
      </li>;
    })}</ol> : <p className="studio-readout zoom-empty-note">{composition.zooms.length ? t('在时间线缩放轨或上方区间按钮里选择一段进行编辑。') : t('还没有缩放区间。点击时间线缩放轨的空白处添加一段，或把播放头停在要强调的画面后点“添加缩放区间”。')}</p>}
  </section>;

  function addZoom() {
    set(parseRecordingComposition({ ...composition, zooms: [...composition.zooms, recordingZoomAdd({ zooms: composition.zooms, head, durationMs: project.durationMs })] }, project.durationMs, project.events));
    onSelect?.(composition.zooms.length);
  }
}
