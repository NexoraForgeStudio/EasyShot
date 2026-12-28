import { useEffect, useRef, useState } from 'react';
import { Check, Copy, PushPin } from '@phosphor-icons/react';
import { recognizeQr } from '../qr';
import { useLocale } from '../locale';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

type RecognitionKind = 'ocr' | 'qr';

export function RecognitionViewer({ uuid }: { uuid: string }) {
  // Subscribing here re-renders this window's whole tree when the language changes.
  useLocale();
  const [kind, setKind] = useState<RecognitionKind>('ocr');
  const [loading, setLoading] = useState(true);
  const [cancelled, setCancelled] = useState(false);
  const [done, setDone] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const [pinnable, setPinnable] = useState(false);
  const [pinned, setPinned] = useState(false);
  const cancelledRef = useRef(false);
  const kindRef = useRef<RecognitionKind>('ocr');
  const qrAbort = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    let active = true;
    cancelledRef.current = false;
    (async () => {
      const jobResult = await window.easyshot.getRecognitionJob(uuid);
      if (!active) return;
      if (!jobResult.ok) throw new Error(jobResult.error);
      if (!jobResult.value) throw new Error(t('识别数据已过期，请重新识别'));
      const job = jobResult.value;
      kindRef.current = job.kind;
      setKind(job.kind);
      setPinnable(job.pinnable);
      const preferences = await window.easyshot.recognitionPreferences();
      if (!active || cancelledRef.current) return;
      if (!preferences.ok) throw new Error(preferences.error);
      const preference = preferences.value;
      if (job.kind === 'ocr') {
        const result = await window.easyshot.recognizeText(job.dataUrl, preference.languages);
        if (!active || cancelledRef.current) return;
        if (!result.ok) throw new Error(result.error);
        setText(result.value.text);
        setDone(true);
        if (result.value.text && preference.ocrAction === 'copy') {
          const copiedText = await window.easyshot.viewerCopyText(result.value.text);
          if (!active) return;
          if (copiedText.ok) setMessage(t('已自动复制文字到剪贴板，请核对结果'));
          else setCopyError(copiedText.error);
        }
      } else {
        const controller = new AbortController();
        qrAbort.current = controller;
        const value = await recognizeQr(job.dataUrl, controller.signal);
        if (!active || cancelledRef.current) return;
        setText(value ?? '');
        setDone(true);
        if (value && preference.qrAction === 'copy') {
          const copiedText = await window.easyshot.viewerCopyText(value);
          if (!active) return;
          if (copiedText.ok) setMessage(t('已自动复制二维码内容到剪贴板，请核对结果'));
          else setCopyError(copiedText.error);
        }
      }
    })().catch(err => {
      if (!active) return;
      if (cancelledRef.current) {
        setCancelled(true);
        setMessage(t(kindRef.current === 'qr' ? '已取消二维码识别' : '已取消文字识别'));
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; qrAbort.current?.abort(); };
  }, [uuid]);

  async function cancel() {
    cancelledRef.current = true;
    setCancelled(true);
    setMessage(t(kindRef.current === 'qr' ? '已取消二维码识别' : '已取消文字识别'));
    setLoading(false);
    if (kindRef.current === 'qr') qrAbort.current?.abort();
    else await window.easyshot.cancelOcr();
  }

  async function copy() {
    if (!text) return;
    try {
      const result = await window.easyshot.viewerCopyText(text);
      if (!result.ok) { setCopyError(result.error); return; }
      setCopied(true);
      setCopyError('');
      setTimeout(() => setCopied(false), 2000);
    } catch (err) { setCopyError(err instanceof Error ? err.message : String(err)); }
  }

  async function togglePin() {
    try {
      const result = await window.easyshot.setRecognitionViewerPinned(!pinned);
      if (result.ok) setPinned(result.value);
    } catch { setPinned(false); }
  }

  const title = t(kind === 'qr' ? '二维码识别结果' : '文字识别结果');
  const description = t(kind === 'qr'
    ? '只读取本次识别所用的图片像素；临时图片不写入截图历史，也不会替换当前编辑内容。一次读取一个二维码，多码请先裁剪。内容仅显示和复制，不自动打开网址或执行操作。'
    : '完全离线。只读取本次识别所用的图片像素，不读取已遮盖的原始像素；临时图片不写入截图历史，也不会替换当前编辑内容。可自动或手动复制结果。');
  return <div className="ocr-viewer">
    <header className={`ocr-viewer-bar${navigator.platform.includes('Mac') ? ' is-mac' : ''}`}>
      {/* The bar holds actions only, but the window still needs a name for screen readers and the
          macOS window list; the heading carries it without taking a row. */}
      <h1 className="sr-only">{title}</h1>
      <div className="ocr-viewer-actions">
        <InfoTip label={t(kind === 'qr' ? '二维码识别说明' : '文字识别说明')}>{description}</InfoTip>
        {pinnable && <button type="button" className={`ocr-pin${pinned ? ' is-pinned' : ''}`}
          aria-label={t(pinned ? '取消固定#editor' : '固定到编辑器窗口')} title={t(pinned ? '取消固定#editor' : '固定到编辑器窗口')}
          aria-pressed={pinned} onClick={() => void togglePin()}>
          <PushPin size={15} weight={pinned ? 'fill' : 'regular'} aria-hidden="true" />
        </button>}
        <button type="button" className={`ocr-copy${copied ? ' is-copied' : ''}`}
          aria-label={t(copied ? '已复制' : '复制')} title={t(copied ? '已复制' : '复制')}
          disabled={loading || !!error || cancelled || !text} onClick={() => void copy()}>
          {copied ? <Check size={15} weight="bold" aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
    </header>
    <div className={`ocr-viewer-body${loading ? ' is-loading' : ''}`}>
      <div className="ocr-viewer-content">
        {loading && <div className="ocr-progress">
          <p className="ocr-status" role="status">
            <span className="ocr-spinner" aria-hidden="true" />
            {t(kind === 'qr' ? '正在本地识别二维码…' : '正在加载本地识别引擎与语言模型…')}
          </p>
          <button className="button ocr-cancel" onClick={() => void cancel()}>{t(kind === 'qr' ? '取消二维码识别' : '取消识别')}</button>
        </div>}
        {cancelled && <p className="ocr-viewer-hint" role="status">{message}</p>}
        {error && <p className="ocr-viewer-error" role="alert">{error}</p>}
        {!error && copyError && <p className="ocr-viewer-error" role="alert">{t('自动复制失败：{error}。可核对后手动复制。', { error: copyError })}</p>}
        {!cancelled && message && <p className="feature-success" role="status">{message}</p>}
        {done && !text && !error && <p className="ocr-viewer-hint" role="status">
          {t(kind === 'qr' ? '未识别到二维码。请裁剪到清晰的单个二维码，并保留四周空白后重试。' : '未识别到文字。请检查图片清晰度，或裁剪到需要识别的区域。')}
        </p>}
        {text && <pre className="ocr-viewer-text" aria-label={t(kind === 'qr' ? '二维码内容' : '识别文字#result')} tabIndex={0}>{text}</pre>}
      </div>
    </div>
  </div>;
}
