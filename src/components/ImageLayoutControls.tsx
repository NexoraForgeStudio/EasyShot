import { useEffect, useState } from 'react';
import { ArrowClockwise, ArrowCounterClockwise, ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from '@phosphor-icons/react';
import { originalImageName } from '../shared/model';
import type { ImageLayer } from '../shared/model';
import type { ImagePose } from '../shared/image-layout';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function ImageLayoutControls({ layers, selected, disabled, select, apply, order, move, orientation = 1 }: {
  layers: ImageLayer[]; selected?: ImageLayer; disabled: boolean;
  select: (id: string) => void; apply: (pose: ImagePose) => void; order: (action: 'front' | 'back') => void;
  move: (dx: number, dy: number) => void; orientation?: 1 | -1;
}) {
  const [values, setValues] = useState({ x: '0', y: '0', scale: '100', rotation: '0' });
  useEffect(() => {
    if (selected) setValues({ x: String(Number(selected.x.toFixed(6))), y: String(Number(selected.y.toFixed(6))),
      scale: String(Number((selected.scale * 100).toFixed(6))), rotation: String(Number(selected.rotation.toFixed(6))) });
  }, [selected?.id, selected?.x, selected?.y, selected?.scale, selected?.rotation]);
  return <section className="image-layout-controls" aria-label={t('图片布局属性')}>
    <div className="object-field-row"><span className="field-title">{t('图片操作')}</span><InfoTip label={t('图片操作说明')}>
      {t('点击或拖动图片自由移动。拖动角点等比缩放，圆点旋转（Shift 吸附 15°）。方向键移动 1 px，Shift 移动 10 px；Esc 取消拖动。')}<br />
      {t('图片变换会带动所属标注。画布随拼图内容收紧。拖动时自动吸附，按住 Shift 暂停吸附。裁剪后请先恢复原图范围。标注和隐私层始终位于图片上方。')}
    </InfoTip></div>
    <ol className="image-layout-list">{layers.map((layer, i) => <li key={layer.id}>
      <button className="button secondary full" aria-label={t('选择图片 {index}', { index: i + 1 })} aria-pressed={selected?.id === layer.id} disabled={disabled} onClick={() => select(layer.id)}>{i + 1}. {layer.name === originalImageName ? t(originalImageName) : layer.name}</button>
    </li>)}</ol>
    {selected ? <>
      <div className="image-layout-fields">
      {([
        { key: 'x', label: '图片横向位置', unit: 'px' }, { key: 'y', label: '图片纵向位置', unit: 'px' },
        { key: 'scale', label: '图片缩放比例', unit: '%' }, { key: 'rotation', label: '图片旋转角度', unit: '°' },
      ] as const).map(field => <label key={field.key} className="object-field">{t(field.label)}<span>
        <input type="number" step="any" aria-label={t(field.label)} value={values[field.key]} disabled={disabled} onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))} /> {field.unit}
      </span></label>)}
      <button className="button primary full" disabled={disabled} onClick={() => apply({
        x: values.x.trim() ? Number(values.x) : NaN, y: values.y.trim() ? Number(values.y) : NaN,
        scale: values.scale.trim() ? Number(values.scale) / 100 : NaN, rotation: values.rotation.trim() ? Number(values.rotation) : NaN,
      })}>{t('应用图片变换')}</button>
      </div>
      <div className="object-moves inspector-move-actions">{([
        { aria: '图片左移', title: '图片左移 1 px', x: -1, y: 0, icon: ArrowLeft },
        { aria: '图片上移', title: '图片上移 1 px', x: 0, y: -1, icon: ArrowUp },
        { aria: '图片下移', title: '图片下移 1 px', x: 0, y: 1, icon: ArrowDown },
        { aria: '图片右移', title: '图片右移 1 px', x: 1, y: 0, icon: ArrowRight },
      ] as const).map(item => <button key={item.aria} aria-label={t(item.aria)} title={t(item.title)} disabled={disabled} onClick={() => move(item.x, item.y)}><item.icon size={14} /></button>)}</div>
      <div className="object-order-actions">
        <button aria-label={t('置顶图片')} disabled={disabled || layers[layers.length - 1].id === selected.id} onClick={() => order('front')}>{t('顶层')}</button>
        <button aria-label={t('置底图片')} disabled={disabled || layers[0].id === selected.id} onClick={() => order('back')}>{t('底层')}</button>
        <button aria-label={t('图片左转 90°')} title={t('图片左转 90°')} disabled={disabled} onClick={() => apply({ rotation: selected.rotation - 90 * orientation })}><ArrowCounterClockwise size={14} /></button>
        <button aria-label={t('图片右转 90°')} title={t('图片右转 90°')} disabled={disabled} onClick={() => apply({ rotation: selected.rotation + 90 * orientation })}><ArrowClockwise size={14} /></button>
      </div>
      <p className="inspector-footnote">{t('敏感内容检查')}<InfoTip label={t('图片隐私说明')}>{t('移动、缩放或旋转图片与打码会改变遮盖范围，请检查所有敏感内容后再分享。')}</InfoTip></p>
    </> : <p className="inspector-copy">{t('点击图片或列表选中要调整的图片。')}</p>}
  </section>;
}
