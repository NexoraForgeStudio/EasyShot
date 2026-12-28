import { useEffect, useRef, useState } from 'react';
import type { Point, ToolWindowData } from '../shared/model';
import { magnifierPanel, regionMagnifierPosition, regionMagnifierSample } from '../shared/region-precision';
import { drawRegionMagnifier } from '../region-precision';
import { t } from '../shared/messages';

export function RegionPrecision({ point, data, snapshot, lens, guides }: {
  point: Point; data: ToolWindowData; snapshot: HTMLImageElement | null; lens: boolean; guides: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), [error, setError] = useState('');
  const sample = regionMagnifierSample(point, data, { width: data.imageWidth, height: data.imageHeight });
  const position = regionMagnifierPosition({ x: point.x / data.width * window.innerWidth, y: point.y / data.height * window.innerHeight },
    { width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    if (!lens || !snapshot || !canvas.current) return;
    try { drawRegionMagnifier(canvas.current, snapshot, sample); setError(''); }
    catch (error) { setError(error instanceof Error ? error.message : t('无法读取放大镜像素，请取消后重试')); }
  }, [point.x, point.y, data.width, data.height, data.imageWidth, data.imageHeight, snapshot, lens]);
  const origin = data.displayBounds;
  const logical = `${Number(((origin?.x ?? 0) + point.x).toFixed(1))}, ${Number(((origin?.y ?? 0) + point.y).toFixed(1))}`;
  return <>
    {guides && <div className="region-crosshair" aria-hidden="true">
      <span className="region-crosshair-h" style={{ top: `${point.y / data.height * 100}%` }} />
      <span className="region-crosshair-v" style={{ left: `${point.x / data.width * 100}%` }} />
    </div>}
    {lens && <aside className="region-magnifier" aria-label={t('选区精确辅助')} style={{ left: position.x, top: position.y, width: magnifierPanel.width, height: magnifierPanel.height }}>
      <strong>{t('像素放大镜 · 12×')}</strong>
      {snapshot ? <div className="region-magnifier-image"><canvas ref={canvas} role="img" aria-label={t('选区像素放大镜')} /><span className="region-magnifier-center" aria-hidden="true" /></div>
        : <p aria-live="polite">{t('等待屏幕快照加载…')}</p>}
      <p>{t('源像素 {x}, {y}', { x: sample.pixel.x, y: sample.pixel.y })}</p>
      <p>{origin ? t('屏幕逻辑') : t('本屏逻辑')} {logical}</p>
      {error && <p role="alert">{error}</p>}
    </aside>}
  </>;
}
