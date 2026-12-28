import type { RecordingPicture, RecordingPictureTransform, RecordingTimeline } from '../shared/model';
import { defaultRecordingPictureTransform, normalizeRecordingPicture, parseRecordingPicture } from '../shared/recording-picture';
import { t } from '../shared/messages';

function Slider({ label, value, min, max, unit, disabled, change }: {
  label: string; value: number; min: number; max: number; unit: string; disabled: boolean; change: (value: number) => void;
}) {
  return <div className="frame-slider-row"><span className="frame-slider-label">{label}</span>
    <input aria-label={label} type="range" min={min} max={max} step="1" value={value} disabled={disabled}
      onChange={event => change(Number(event.target.value))} />
    <span className="frame-slider-value">{value}{unit}</span></div>;
}

export function RecordingPictureControls({ timeline, disabled, change, error }: {
  timeline: RecordingTimeline; disabled: boolean;
  change: (timeline: RecordingTimeline) => void; error: (message: string) => void;
}) {
  const picture = normalizeRecordingPicture(timeline.picture) ?? {};
  const transform = picture.transform ?? defaultRecordingPictureTransform;
  function commit(next: RecordingPicture) {
    try {
      change({ ...timeline, picture: normalizeRecordingPicture(parseRecordingPicture(next)) });
      error('');
    } catch (failure) { error(failure instanceof Error ? failure.message : t('画面效果无效')); }
  }
  function setTransform(update: Partial<RecordingPictureTransform>) {
    commit({ ...picture, transform: { ...transform, ...update } });
  }

  return <section className="studio-control-group" aria-label={t('画面位置与缩放')}>
    <h3>{t('位置与缩放')}</h3>
    <Slider label={t('位置 X')} value={transform.x} min={-200} max={200} unit="%" disabled={disabled} change={x => setTransform({ x })} />
    <Slider label={t('位置 Y')} value={transform.y} min={-200} max={200} unit="%" disabled={disabled} change={y => setTransform({ y })} />
    <Slider label={t('缩放')} value={transform.scale} min={10} max={400} unit="%" disabled={disabled} change={scale => setTransform({ scale })} />
    <Slider label={t('角度')} value={transform.rotation} min={-180} max={180} unit="°" disabled={disabled} change={rotation => setTransform({ rotation })} />
    <p role="status" className="studio-readout">{t('画面变换：X {x}% · Y {y}% · 缩放 {scale}% · 旋转 {rotation}°', { x: transform.x, y: transform.y, scale: transform.scale, rotation: transform.rotation })}</p>
    <div className="feature-actions">
      <button className="studio-chip" type="button" disabled={disabled || !picture.transform} onClick={() => { const { transform: _, ...rest } = picture; commit(rest); }}>{t('重置位置与缩放')}</button>
    </div>
  </section>;
}
