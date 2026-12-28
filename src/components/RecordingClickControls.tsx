import { useId } from 'react';
import type { RecordingClickAppearance } from '../shared/model';
import { t } from '../shared/messages';
import { defaultRecordingClickAppearance } from '../shared/recording-click';
import { ColorControl } from './ColorControl';
import { InfoTip } from './InfoTip';

export function RecordingClickControls({ value, disabled, scope, change, compact = false }: {
  value?: RecordingClickAppearance; disabled: boolean; scope?: string; change: (value: RecordingClickAppearance) => void; compact?: boolean;
}) {
  const appearance = value ?? defaultRecordingClickAppearance(), errorId = useId();
  const invalid = !Number.isInteger(appearance.diameter) || appearance.diameter < 8 || appearance.diameter > 128;
  return <fieldset disabled={disabled} aria-label={t('点击外观')}><legend>{t('点击外观')}{!compact && <InfoTip label={t('点击外观说明')}>
    {!value && t('保留旧版点击外观；修改任一项后使用独立圆形提示。')}
    {t('独立于光标颜色与尺寸，只显示最近一次点击，持续 650 毫秒。扩散淡出从所选直径增大至两倍并逐渐透明；静态提示保持大小与颜色。暂停与剪切边界清除提示。尺寸基于录屏输出像素，后期整体缩放时同比缩放。')}
  </InfoTip>}</legend>
    <div className="recognition-fields">
      <label>{t(compact ? '形状' : '点击形状')}<select aria-label={t('点击形状')} value={appearance.shape}
        onChange={event => change({ ...appearance, shape: event.target.value === 'filled' ? 'filled' : 'outline' })}>
        <option value="outline">{t('空心圆')}</option><option value="filled">{t('实心圆')}</option>
      </select></label>
      <label>{t(compact ? '动画' : '点击动画')}<select aria-label={t('点击动画')} value={appearance.animation}
        onChange={event => change({ ...appearance, animation: event.target.value === 'static' ? 'static' : 'expand-fade' })}>
        <option value="expand-fade">{t('扩散淡出')}</option><option value="static">{t('静态提示')}</option>
      </select></label>
      <label>{t(compact ? '直径（px）' : '点击直径（像素）')}<input aria-label={t('点击直径（像素）')} type="number" min="8" max="128" step="1" value={appearance.diameter}
        aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
        onChange={event => change({ ...appearance, diameter: Number(event.target.value) })} /></label>
      <ColorControl label={t('点击颜色')} value={appearance.color} disabled={disabled} scope={scope} compact={compact} change={color => change({ ...appearance, color })} />
    </div>
    {invalid && <p id={errorId} className="feature-error" role="alert">{t('点击直径须为 8–128 的整数像素。')}</p>}
  </fieldset>;
}
