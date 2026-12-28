import { useEffect, useRef, useState } from 'react';
import type { Annotation, EditorDocument } from '../shared/model';
import { highlightRecognitionDocument, matchHighlightHeight } from '../shared/smart-highlight';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function HighlightHeightControls({ document, annotationId, disabled, sample, apply, onBusy }: {
  document: EditorDocument; annotationId: string; disabled: boolean;
  sample: (document: EditorDocument) => string;
  apply: (expected: EditorDocument, annotation: Annotation) => void;
  onBusy: (busy: boolean) => void;
}) {
  const job = useRef<{ cancelled: boolean } | undefined>(undefined);
  const [loading, setLoading] = useState(false), [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState(0), [error, setError] = useState(''), [message, setMessage] = useState('');
  useEffect(() => {
    setLoading(false); setCancelling(false);
    const unsubscribe = window.easyshot.onOcrProgress(value => {
      if (job.current && !job.current.cancelled) setProgress(value.status === 'recognizing text' ? Math.round(value.progress * 100) : 0);
    });
    return () => {
      unsubscribe();
      const pending = job.current;
      if (!pending) return;
      pending.cancelled = true; job.current = undefined; onBusy(false);
      void window.easyshot.cancelOcr().then(result => {
        if (!result.ok) console.error('[EasyShot:highlight-cancel]', result.error);
      }).catch(error => console.error('[EasyShot:highlight-cancel]', error));
    };
  }, [document, annotationId]);

  async function match() {
    if (disabled || job.current) return;
    const request = { cancelled: false };
    job.current = request;
    setLoading(true); setProgress(0); setError(''); setMessage(''); onBusy(true);
    try {
      const context = highlightRecognitionDocument(document, annotationId);
      const result = await window.easyshot.recognizeText(sample(context), undefined, true);
      if (job.current !== request || request.cancelled) return;
      if (!result.ok) throw new Error(result.error);
      const next = matchHighlightHeight(document, annotationId, context.crop, result.value.lines);
      apply(document, next);
      setMessage(t('已匹配文字高度，横向范围不变；可撤销或继续手动调整。'));
    } catch (error) {
      if (job.current === request && !request.cancelled) setError(t('高度匹配失败：{error}', { error: error instanceof Error ? error.message : t('请重试或手动调整') }));
    } finally {
      if (job.current === request) {
        job.current = undefined; setLoading(false); setCancelling(false); onBusy(false);
      }
    }
  }
  async function cancel() {
    const request = job.current;
    if (!request || cancelling) return;
    request.cancelled = true; setCancelling(true); setError(''); setMessage(t('已取消高度匹配，原标记未改变。'));
    try {
      const result = await window.easyshot.cancelOcr();
      if (!result.ok) throw new Error(result.error);
    } catch (error) {
      if (job.current === request) setError(t('取消高度匹配失败：{error}', { error: error instanceof Error ? error.message : t('请重试') }));
    } finally { if (job.current === request) setCancelling(false); }
  }
  return <section className="highlight-height-controls" aria-label={t('荧光笔文字高度匹配')}>
    <h2>{t('文字高度匹配')}<InfoTip label={t('文字高度匹配说明')}>{t('手动触发本地 OCR，匹配与标记重叠的单行水平文字。只改纵向位置和高度，不改横向范围；上下各留文字高度的 10%（至少 1 px）。')}<br />{t('识别保留打码。低置信度、多行、倾斜或旋转无法可靠匹配时不修改；仍可用对象尺寸与移动控件手动调整。不会复制识别文字。')}</InfoTip></h2>
    <button type="button" className="button secondary full" disabled={disabled || loading} onClick={() => void match()}>{t('匹配文字高度')}</button>
    {loading && <div className="ocr-progress"><p aria-live="polite">{progress ? t('正在匹配文字高度 {progress}%', { progress }) : t('正在加载本地识别引擎与语言模型…')}</p><progress aria-label={t('文字高度匹配进度')} max={100} value={progress} /><button type="button" className="button secondary" disabled={cancelling} onClick={() => void cancel()}>{t('取消高度匹配')}</button></div>}
    {error && <p className="feature-error" role="alert">{error}</p>}
    {message && <p className="inspector-copy" aria-live="polite">{message}</p>}
  </section>;
}
