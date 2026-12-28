import { useEffect, useState } from 'react';
import { ArrowClockwise, ArrowCounterClockwise, ArrowsClockwise, ArrowUUpLeft, Check, FlipHorizontal, FlipVertical } from '@phosphor-icons/react';
import type { RecordingGeometry, RecordingProject, RecordingTimeline } from '../shared/model';
import { t } from '../shared/messages';
import { recordingPostSize } from '../shared/recording-post';

export function RecordingPostControls({ timeline, project, disabled, change, error }: {
  timeline: RecordingTimeline; project: RecordingProject; disabled: boolean;
  change: (timeline: RecordingTimeline) => void; error: (message: string) => void;
}) {
  const full = { x: 0, y: 0, width: project.video.width, height: project.video.height };
  const [crop, setCrop] = useState(timeline.crop ?? full);
  useEffect(() => setCrop(timeline.crop ?? full), [timeline.crop, project.id]);
  const geometry = timeline.geometry ?? { rotation: 0, flipHorizontal: false, flipVertical: false };
  const setGeometry = (update: Partial<RecordingGeometry>) => change({ ...timeline, geometry: { ...geometry, ...update } });
  let oriented: string;
  try {
    const size = recordingPostSize(project.video, timeline.crop, geometry);
    oriented = `${size.width} × ${size.height}`;
  } catch (failure) { oriented = failure instanceof Error ? failure.message : String(failure); }
  function applyCrop() {
    try { recordingPostSize(project.video, crop);change({ ...timeline, crop }); }
    catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
  }
  return <>
      <section className="studio-control-group" aria-label={t('画面方向')}>
        <h3>{t('画面方向')}</h3>
        <div className="zoom-center-presets geometry-presets">
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('不旋转')} aria-label={t('不旋转')} aria-pressed={geometry.rotation === 0} onClick={() => setGeometry({ rotation: 0 })}>0°</button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('顺时针 90°')} aria-label={t('顺时针 90°')} aria-pressed={geometry.rotation === 90} onClick={() => setGeometry({ rotation: 90 })}><ArrowClockwise size={15} /></button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('翻转 180°')} aria-label={t('翻转 180°')} aria-pressed={geometry.rotation === 180} onClick={() => setGeometry({ rotation: 180 })}><ArrowsClockwise size={15} /></button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('逆时针 90°')} aria-label={t('逆时针 90°')} aria-pressed={geometry.rotation === 270} onClick={() => setGeometry({ rotation: 270 })}><ArrowCounterClockwise size={15} /></button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('水平镜像')} aria-label={t('水平镜像')} aria-pressed={geometry.flipHorizontal} onClick={() => setGeometry({ flipHorizontal: !geometry.flipHorizontal })}><FlipHorizontal size={15} /></button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('垂直镜像')} aria-label={t('垂直镜像')} aria-pressed={geometry.flipVertical} onClick={() => setGeometry({ flipVertical: !geometry.flipVertical })}><FlipVertical size={15} /></button>
          <button type="button" disabled={disabled} className="zoom-center-icon-btn" title={t('恢复原始方向')} aria-label={t('恢复原始方向')} onClick={() => setGeometry({ rotation: 0, flipHorizontal: false, flipVertical: false })}><ArrowUUpLeft size={15} /></button>
        </div>
        <p role="status" className="studio-readout compact-status">{t('方向后输出：{size}', { size: oriented })}</p>
      </section>
      <section className="studio-control-group" aria-label={t('后期画面裁剪')}>
        <div className="zoom-panel-top">
          <h3>{t('后期画面裁剪')}</h3>
          <div className="zoom-panel-top-actions">
            <button type="button" className="studio-icon-btn primary" title={t('应用后期裁剪')} aria-label={t('应用后期裁剪')} disabled={disabled} onClick={applyCrop}><Check size={14} weight="bold" /></button>
            <button type="button" className="studio-icon-btn" title={t('恢复全幅裁剪')} aria-label={t('恢复全幅裁剪')} disabled={disabled} onClick={() => { setCrop(full);change({ ...timeline, crop: full }); }}><ArrowUUpLeft size={14} /></button>
          </div>
        </div>
        <div className="zoom-compact-coords crop-four-grid">{(['x', 'y', 'width', 'height'] as const).map((key, i) => <label key={key}><span>{['X', 'Y', 'W', 'H'][i]!}</span>
          <input disabled={disabled} aria-label={t(['后期裁剪 X', '后期裁剪 Y', '后期裁剪宽度', '后期裁剪高度'][i]!)} type="number" min={i < 2 ? 0 : 2} step="1" value={crop[key]} onChange={event => setCrop(current => ({ ...current, [key]: Number(event.target.value) }))} /></label>)}</div>
      </section>
  </>;
}
