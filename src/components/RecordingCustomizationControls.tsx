import { useId } from 'react';
import type { RecordingQuality, RecordingShortcutAppearance } from '../shared/model';
import { t } from '../shared/messages';
import { parseRecordingShortcutAppearance } from '../shared/recording-shortcut';
import { parseRecordingQuality } from '../shared/recording-quality';
import { InfoTip } from './InfoTip';

export const defaultShortcutAppearance: RecordingShortcutAppearance = { position: 'bottom-center', size: 24, theme: 'dark' };
export function RecordingShortcutControls({ value, disabled, change, error, compact = false }: {
  value?: RecordingShortcutAppearance; disabled: boolean; change: (value: RecordingShortcutAppearance) => void; error: (message: string) => void; compact?: boolean;
}) {
  const appearance = value ?? defaultShortcutAppearance, id = useId();
  const invalid = !Number.isInteger(appearance.size) || appearance.size < 12 || appearance.size > 64;
  function select(value: unknown) {
    try { change(parseRecordingShortcutAppearance(value)); }
    catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
  }
  return <fieldset disabled={disabled} aria-label={t('快捷键提示外观')}><legend>{t('快捷键提示外观')}{!compact && <InfoTip label={t('快捷键提示说明')}>
    {!value && t('保留原有提示；修改外观后使用独立配置。未配置的旧时间线不重建快捷键。')}
    {t('只显示最近一次允许的 Cmd/Ctrl/Alt 组合键，持续 1600 毫秒；不收集普通文字。独立图层不跨暂停或剪切，最多 64 种不同组合。字号按录屏输出像素计算，提示过宽时压缩文字以适应画面；字号过高则明确报错。')}
  </InfoTip>}</legend>
    <div className="recognition-fields">
      <label>{t(compact ? '位置' : '快捷键提示位置')}<select aria-label={t('快捷键提示位置')} value={appearance.position} onChange={event => select({ ...appearance, position: event.target.value })}>
        <option value="top-left">{t('左上')}</option><option value="top-center">{t('上方居中')}</option><option value="top-right">{t('右上')}</option>
        <option value="bottom-left">{t('左下')}</option><option value="bottom-center">{t('下方居中')}</option><option value="bottom-right">{t('右下')}</option>
      </select></label>
      <label>{t(compact ? '样式' : '快捷键提示样式')}<select aria-label={t('快捷键提示样式')} value={appearance.theme} onChange={event => select({ ...appearance, theme: event.target.value })}>
        <option value="dark">{t('深色')}</option><option value="light">{t('浅色')}</option>
      </select></label>
      <label>{t(compact ? '字号（px）' : '快捷键提示字号（像素）')}<input aria-label={t('快捷键提示字号（像素）')} type="number" min="12" max="64" step="1" value={appearance.size}
        aria-invalid={invalid} aria-describedby={invalid ? id : undefined} onChange={event => change({ ...appearance, size: Number(event.target.value) })} /></label>
    </div>
    {invalid && <p id={id} className="feature-error" role="alert">{t('快捷键字号须为 12–64 的整数像素。')}</p>}
  </fieldset>;
}
export function RecordingQualityControl({ label, value, disabled, change, error }: {
  label: string; value?: RecordingQuality; disabled: boolean; change: (value: RecordingQuality) => void; error: (message: string) => void;
}) {
  return <div className="tip-row recording-quality"><label>{label}<select aria-label={label} disabled={disabled} value={value ?? 'standard'} onChange={event => {
    try { change(parseRecordingQuality(event.target.value)); }
    catch (failure) { error(failure instanceof Error ? failure.message : String(failure)); }
  }}>
    <option value="low">{t('低 · 2 Mbps')}</option><option value="standard">{t('标准 · 6 Mbps')}</option><option value="high">{t('高 · 12 Mbps')}</option>
  </select></label>
    <InfoTip label={t('录制质量说明')}>{t('WebM 录制与 MP4 使用所选目标码率；并非文件大小或硬件性能保证。GIF 低／标准／高分别为 8／12／20 FPS、最长边 640／960／1280 像素，低档最多 128 色，其余 256 色。默认标准不改变原有输出；原片不被改写，单次导出上限 1 GiB。')}</InfoTip>
  </div>;
}
