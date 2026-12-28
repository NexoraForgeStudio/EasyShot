import { ArrowCounterClockwise } from '@phosphor-icons/react';
import { defaultMockup, mockupPresets, mockupForPreset } from '../shared/mockup';
import type { MockupPreset } from '../shared/mockup';
import type { MockupStyle } from '../shared/model';
import { t } from '../shared/messages';

export function MockupPresetStrip({ value, disabled, apply }: {
  value?: MockupStyle;
  disabled: boolean;
  apply: (preset: MockupPreset) => void;
}) {
  return <div className="mockup-preset-strip" role="toolbar" aria-label={t('样机预设')}>
    {mockupPresets.map(preset => {
      const selected = value?.presetId === preset.id;
      return <button key={preset.id} type="button" className="mockup-preset" aria-label={preset.name}
        aria-pressed={selected} disabled={disabled} onClick={() => apply(preset)}>
        <span className="mockup-preset-art" style={{ perspective: `${150 + preset.perspective * 180}px` }} aria-hidden="true">
          <span className="mockup-preset-card" style={{ transform:
            `rotateY(${preset.rotationY}deg) rotateX(${-preset.rotationX}deg) rotateZ(${preset.rotationZ}deg)` }} />
        </span>
        <span className="mockup-preset-name">{preset.name}</span>
      </button>;
    })}
  </div>;
}

const sliders = [
  { key: 'rotationX', label: 'X', min: -45, max: 45, step: 1, unit: '°' },
  { key: 'rotationY', label: 'Y', min: -45, max: 45, step: 1, unit: '°' },
  { key: 'rotationZ', label: 'Z', min: -180, max: 180, step: 1, unit: '°' },
  { key: 'perspective', label: '深度', min: 0.1, max: 1, step: 0.05, unit: '' },
] as const;

export function MockupControls({ value, disabled, apply }: {
  value?: MockupStyle;
  disabled: boolean;
  apply: (value: MockupStyle) => void;
}) {
  const mockup = value ?? defaultMockup;
  return <section className="mockup-controls" aria-label={t('样机调整')}>
    <div className="mockup-controls-heading">
      <h2>{t('旋转')}</h2>
      <button type="button" aria-label={t('重置样机')} title={t('重置样机')} disabled={disabled}
        onClick={() => apply(defaultMockup)}><ArrowCounterClockwise size={13} /></button>
    </div>
    {sliders.map(item => <label className="mockup-slider-row" key={item.key}>
      <span>{item.label === '深度' ? t('透视') : item.label}</span>
      <input type="range" aria-label={item.label === '深度' ? t('样机透视深度') : t('{axis} 轴旋转', { axis: item.label })}
        min={item.min} max={item.max} step={item.step} value={mockup[item.key]} disabled={disabled}
        onChange={event => apply({ ...mockup, presetId: 'custom', [item.key]: Number(event.target.value) })} />
      <span className="mockup-slider-value">{item.key === 'perspective' ? mockup[item.key].toFixed(2) : `${mockup[item.key]}°`}</span>
    </label>)}
    <button type="button" className="mockup-flat-button" aria-pressed={mockup.presetId === 'flat'} disabled={disabled}
      onClick={() => apply(mockupForPreset(mockupPresets[0]))}>{t('恢复平面')}</button>
  </section>;
}
