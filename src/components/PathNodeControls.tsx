import { useEffect, useState } from 'react';
import type { Annotation, Point } from '../shared/model';
import { annotationNodes } from '../shared/annotation-group';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function PathNodeControls({ annotation, disabled, index, select, apply, insert, remove }: {
  annotation: Annotation; disabled: boolean; index: number; select: (index: number) => void;
  apply: (point: Point) => void; insert: () => void; remove: () => void;
}) {
  const points = annotationNodes(annotation), node = points[index] ?? points[0];
  const [x, setX] = useState(String(node.x)), [y, setY] = useState(String(node.y));
  useEffect(() => { setX(String(node.x));setY(String(node.y)); }, [annotation, index]);
  return <fieldset disabled={disabled} className="object-controls" aria-label={t('路径节点')}><legend className="tip-row">{t('路径节点')}<InfoTip label={t('路径节点说明')}>{t('共 {count} 个节点。坐标为原图可见位置；可拖动画布上的节点，或方向键移动（Shift：10 px）。修改旋转路径时将旋转合并入节点，其他可见节点不动。', { count: points.length })}</InfoTip></legend>
    <label className="object-field">{t('节点序号')}<input aria-label={t('节点序号')} type="number" min="1" max={points.length} step="1" value={index + 1} onChange={e => {
      const value = Number(e.target.value);if (Number.isInteger(value) && value >= 1 && value <= points.length) select(value - 1);
    }} /></label>
    {annotation.arrowStyle === 'curve' && <>
      <p className="tip-row">{t('曲线端点与控制点')}<InfoTip label={t('曲线控制点说明')}>{t('节点 1、2 为起点和终点，节点 3 控制弯曲程度；控制点不在曲线上。')}</InfoTip></p>
      <button className="button secondary full" onClick={() => select(2)}>{t('编辑弯曲控制点')}</button>
    </>}
    <label className="object-field">X<input aria-label={t('节点 X')} type="number" step="any" value={x} onChange={e => setX(e.target.value)} /></label>
    <label className="object-field">Y<input aria-label={t('节点 Y')} type="number" step="any" value={y} onChange={e => setY(e.target.value)} /></label>
    <button className="button primary full" onClick={() => apply({ x: x.trim() ? Number(x) : NaN, y: y.trim() ? Number(y) : NaN })}>{t('应用节点坐标')}</button>
    {annotation.type === 'freehand' && <>
      <button className="button secondary full" disabled={points.length >= 4096} onClick={insert}>{t('在节点后插入中点')}</button>
      <button className="button secondary full" disabled={points.length <= 1} onClick={remove}>{t('删除当前节点')}</button>
    </>}
  </fieldset>;
}
