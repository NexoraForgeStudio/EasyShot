import type { ReactNode } from 'react';
import { Eye, EyeSlash, LockSimple, LockSimpleOpen, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import { t } from '../shared/messages';

export interface TrackControl {
  id: 'lock' | 'hide' | 'mute';
  label: string;
  pressed: boolean;
  onToggle?: () => void;
  note?: string;
}

/** One lane header row, driven by what that track kind can actually do; a control without a handler renders greyed out. */
export function TrackControls({ className, disabled, controls, extra }: {
  className?: string; disabled: boolean; controls: TrackControl[]; extra?: ReactNode;
}) {
  return <div className={`studio-lane-label studio-track-controls${className ? ` ${className}` : ''}`}>
    {controls.map(control => {
      const enabled = !!control.onToggle;
      return <button key={control.id} type="button" aria-label={control.label} aria-pressed={control.pressed}
        disabled={disabled || !enabled} title={enabled ? control.label : control.note ?? t('{label}（此轨道不适用）', { label: control.label })}
        onClick={control.onToggle}>{controlIcon(control.id, control.pressed)}</button>;
    })}
    {extra}
  </div>;
}

function controlIcon(id: TrackControl['id'], pressed: boolean): ReactNode {
  if (id === 'lock') return pressed ? <LockSimple size={14} /> : <LockSimpleOpen size={14} />;
  if (id === 'hide') return pressed ? <EyeSlash size={14} /> : <Eye size={14} />;
  return pressed ? <SpeakerSlash size={14} /> : <SpeakerHigh size={14} />;
}
