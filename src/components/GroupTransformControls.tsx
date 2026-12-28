import { useState } from 'react';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function GroupTransformControls({ disabled, apply }: { disabled: boolean; apply: (degrees: number, scale: number) => void }) {
  const [degrees, setDegrees] = useState('0'), [scale, setScale] = useState('100');
  return <fieldset disabled={disabled} className="object-controls" aria-label={t('整体旋转与等比缩放')}><legend className="tip-row">{t('整体旋转与等比缩放')}<InfoTip label={t('整体变换说明')}>{t('绕所选对象共同中心变换，保留相对位置、各自角度与图层。每次应用为一步撤销。尺寸、字号、线宽或边界超限时整组拒绝，不单独夹紧对象。')}</InfoTip></legend>
    <label className="object-field">{t('旋转增量 °')}<input aria-label={t('整体旋转角度')} type="number" step="any" value={degrees} onChange={e => setDegrees(e.target.value)} /></label>
    <label className="object-field">{t('缩放 %')}<input aria-label={t('整体缩放比例（%）')} type="number" min="0.01" step="any" value={scale} onChange={e => setScale(e.target.value)} /></label>
    <button className="button primary full" onClick={() => apply(degrees.trim() ? Number(degrees) : NaN, scale.trim() ? Number(scale) / 100 : NaN)}>{t('应用整体变换')}</button>
  </fieldset>;
}
