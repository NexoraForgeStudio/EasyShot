import { useEffect, useRef, useState } from 'react';
import type { ImageExportOptions } from '../shared/model';
import { parseImageExport } from '../shared/image-export';
import { ColorControl } from './ColorControl';
import { InfoTip } from './InfoTip';
import { t } from '../shared/messages';

export function ImageExportControls({ value, natural, disabled, attempt, change }: {
  value: ImageExportOptions; natural: { width: number; height: number }; disabled: boolean; attempt: number; change: (value: ImageExportOptions) => void;
}) {
  const [locked, setLocked] = useState(true);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const width = value.width ?? natural.width, height = value.height ?? natural.height;
  const quality = value.quality ?? 90;
  let error = '';
  try { parseImageExport(value, natural); }
  catch (caught) { error = caught instanceof Error ? caught.message : t('导出设置无效'); }
  useEffect(() => {
    // Focus only after saving, never while a field is being corrected.
    if (attempt && error) errorRef.current?.focus();
  }, [attempt]);
  function dimension(axis: 'width' | 'height', number: number, keepRatio = locked) {
    let nextWidth = axis === 'width' ? number : width, nextHeight = axis === 'height' ? number : height;
    if (keepRatio && Number.isFinite(number)) {
      if (axis === 'width') nextHeight = Math.max(1, Math.round(number * natural.height / natural.width));
      else nextWidth = Math.max(1, Math.round(number * natural.width / natural.height));
    }
    change({ ...value, width: nextWidth, height: nextHeight });
  }
  const badSize = ![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 30000) || width * height > 80_000_000;
  return <section className="image-export-controls" aria-label={t('文件导出设置')}>
    <div className="export-format-title"><label htmlFor="image-export-format">{t('格式')}</label><InfoTip label={t('文件导出说明')}>{t('仅影响保存文件与 ⌘ / Ctrl S；预览、复制、贴图、快捷浮窗、OCR 和项目仍保留原始成图尺寸。')}<br />{t('包含裁剪、标注与背景后整体缩放。每边 1–30000 px、最多 8000 万像素及 50 MB。裁剪／留白／图片输出比例改变后尺寸自动恢复；设置不写入项目或撤销记录。')}</InfoTip></div>
    <select id="image-export-format" aria-label={t('导出格式')} disabled={disabled} value={value.format} onChange={event => {
      if (event.target.value === 'png' || event.target.value === 'jpeg') change({ format: event.target.value, width: value.width, height: value.height });
    }}><option value="png">{t('PNG · 保留透明度')}</option><option value="jpeg">{t('JPEG · 有损压缩')}</option></select>
    <label className="export-ratio"><input type="checkbox" aria-label={t('保持导出比例')} disabled={disabled} checked={locked} onChange={event => {
      setLocked(event.currentTarget.checked);
      if (event.currentTarget.checked) dimension('width', width, true);
    }} />{t('保持成图比例')}</label>
    <div className="frame-numbers">
      <label>{t('宽 px')}<input aria-label={t('导出宽度')} type="number" min="1" max="30000" step="1" disabled={disabled} value={Number.isFinite(width) ? width : ''} aria-invalid={badSize} aria-describedby="image-export-error" onChange={event => dimension('width', event.currentTarget.valueAsNumber)} /></label>
      <label>{t('高 px')}<input aria-label={t('导出高度')} type="number" min="1" max="30000" step="1" disabled={disabled} value={Number.isFinite(height) ? height : ''} aria-invalid={badSize} aria-describedby="image-export-error" onChange={event => dimension('height', event.currentTarget.valueAsNumber)} /></label>
    </div>
    {value.format === 'jpeg' && <>
      <label>{t('JPEG 质量（1–100）')}<input aria-label={t('JPEG 质量')} type="number" min="1" max="100" step="1" disabled={disabled} value={Number.isFinite(quality) ? quality : ''} aria-invalid={!Number.isInteger(quality) || quality < 1 || quality > 100} aria-describedby="image-export-error" onChange={event => change({ ...value, quality: event.currentTarget.valueAsNumber })} /></label>
      <ColorControl scope={value} label={t('JPEG 透明底色')} value={value.matte ?? '#ffffff'} disabled={disabled} change={matte => change({ ...value, matte })} />
      <p className="tip-row">{t('底色与质量')}<InfoTip label={t('JPEG 底色说明')}>{t('JPEG 不支持透明度；透明区域合成到底色后再编码。默认白色，质量 90。')}</InfoTip></p>
    </>}
    <button className="button secondary full" disabled={disabled} onClick={() => {
      const { width: _width, height: _height, ...settings } = value; change(settings);
    }}>{t('恢复原始导出尺寸')}</button>
    <p id="image-export-error" className="frame-error" ref={errorRef} tabIndex={-1} aria-live="polite">{error}</p>
  </section>;
}
