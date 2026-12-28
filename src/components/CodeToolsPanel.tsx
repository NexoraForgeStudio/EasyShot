import { useEffect, useRef, useState } from 'react';
import { FeatureDialog } from './FeatureDialog';
import { generateQr, scanCodes } from '../code-tools';
import { validateCodeBatch } from '../shared/code-tools';
import type { CodeResult } from '../shared/code-tools';

interface Row { name: string; codes: CodeResult[]; error?: string }
export function CodeToolsPanel({ png, close }: { png?: string; close: () => void }) {
  const [tab, setTab] = useState<'scan' | 'generate'>('scan'), [files, setFiles] = useState<File[]>([]);
  const [rows, setRows] = useState<Row[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [text, setText] = useState(''), [size, setSize] = useState(384), [generated, setGenerated] = useState<string>();
  const controller = useRef<AbortController | undefined>(undefined), mounted = useRef(true);
  useEffect(() => { mounted.current = true;return () => { mounted.current = false;controller.current?.abort(); }; }, []);
  useEffect(() => setGenerated(undefined), [text, size]);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const current = new AbortController();controller.current = current;setBusy(true);setError('');setMessage('');
    try { await action(current.signal); }
    catch (failure) { if (mounted.current) setError(current.signal.aborted ? '已取消操作；已完成的识别结果保留，未处理图片不计为成功。' : failure instanceof Error ? failure.message : String(failure)); }
    finally { if (mounted.current) { setBusy(false);controller.current = undefined; } }
  }
  async function scan(currentImage = false) {
    setRows([]);
    await run(async signal => {
      if (!currentImage) validateCodeBatch(files);
      const inputs = currentImage && png ? [{ name: '当前成图', source: png }] : files.map(file => ({ name: file.name, file }));
      if (!inputs.length) throw new Error('没有可识别的图片');
      for (const input of inputs) {
        signal.throwIfAborted();
        const source = 'source' in input ? input.source : URL.createObjectURL(input.file);
        try {
          const codes = await scanCodes(source, signal);signal.throwIfAborted();
          if (mounted.current) setRows(current => [...current, { name: input.name, codes }]);
        } catch (failure) {
          if (signal.aborted) throw failure;
          if (mounted.current) setRows(current => [...current, { name: input.name, codes: [], error: failure instanceof Error ? failure.message : String(failure) }]);
        } finally { if ('file' in input) URL.revokeObjectURL(source); }
      }
      if (mounted.current) setMessage('本批处理已结束，请逐图核对结果或错误；未发现码不代表图片中没有码。');
    });
  }
  async function copy(value: string) {
    setError('');setMessage('');
    try { const result = await window.easyshot.copyText(value);if (!result.ok) throw new Error(result.error);setMessage('已复制识别内容，不会打开链接或执行操作。'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  return <FeatureDialog title="条码与二维码工具" close={close} preventClose={busy} description={<>
    完全离线；识别内容仅作纯文本显示／复制，不执行网址、脚本或指令。不改动当前编辑内容，不写截图历史。
    {tab === 'scan' ? <>支持 QR、Code 128/39、EAN-13/8、UPC-A/E、ITF、Codabar、PDF417、Data Matrix、Aztec。同图最多 64 码，按位置列出，重复内容保留。每批最多 20 图／100 MB，每图最多 50 MB／2000 万像素，每图工作线程最长 15 秒。模糊、遮挡或不支持的格式可能无法识别。EAN/UPC 使用引擎的标准化数字：UPC-A 可能以带前导 0 的 EAN-13 显示，UPC-E 会展开为等价的完整编号；不会为匹配印刷文字而截断或猜测数字。</>
      : '1–2000 个 UTF-8 字节；128–2048 px，M 级纠错。整数模块居中并保留至少 4 模块静区，每模块至少 2 px；内容过密时请增加尺寸。只生成普通二维码，不生成支付或登录授权。'}
  </>}>
    <div className="feature-content">
      <div className="feature-tabs" role="tablist" aria-label="条码工具模式"><button role="tab" aria-selected={tab === 'scan'} disabled={busy} onClick={() => { setTab('scan');setError(''); }}>批量识别</button><button role="tab" aria-selected={tab === 'generate'} disabled={busy} onClick={() => { setTab('generate');setError(''); }}>生成二维码</button></div>
      {error && <p className="feature-error" role="alert">{error}</p>}{message && <p className="feature-success" role="status">{message}</p>}
      {busy && <p role="status">正在本地处理… <button className="button secondary" onClick={() => controller.current?.abort()}>取消条码操作</button></p>}
      {tab === 'scan' ? <>
        <label className="feature-field">选择本地图片<input aria-label="批量扫码图片" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={event => {
          setError('');setRows([]);setFiles([]);
          try { const next = Array.from(event.target.files ?? []);validateCodeBatch(next);setFiles(next); }
          catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
        }} /></label>
        <p>已选 {files.length} 张图片</p>
        <div className="feature-actions"><button className="button primary" disabled={busy || !files.length} onClick={() => void scan()}>开始批量识别</button><button className="button secondary" disabled={busy || !png} onClick={() => void scan(true)}>识别当前成图全部码</button>
          <button className="button secondary" disabled={busy || !rows.some(r => r.codes.length)} onClick={() => void copy(JSON.stringify(rows.flatMap(row => row.codes.map(code => ({ file: row.name, ...code }))), null, 2))}>复制全部识别结果 JSON</button></div>
        {rows.map((row, rowIndex) => <section className="code-result-row" aria-label={`扫码图片 ${rowIndex + 1}`} key={rowIndex}><h3>{row.name}</h3>
          {row.error ? <p className="feature-error" role="alert">{row.error}</p> : !row.codes.length ? <p role="status">未识别到支持的码。</p> : row.codes.map((code, index) => <div key={index}>
            <p>{code.format} · 左上位置 {code.position.topLeft.x}, {code.position.topLeft.y}</p><pre className="ocr-result" tabIndex={0}>{code.text}</pre>
            <button className="button secondary" aria-label={`复制 ${row.name} 结果 ${index + 1}`} disabled={busy} onClick={() => void copy(code.text)}>复制内容</button>
          </div>)}</section>)}
      </> : <>
        <label className="feature-field">内容<textarea aria-label="二维码生成内容" rows={5} disabled={busy} value={text} onChange={event => setText(event.target.value)} /></label>
        <label className="feature-field">边长 px<input aria-label="二维码边长（像素）" type="number" min="128" max="2048" step="1" value={size} disabled={busy} onChange={event => setSize(Number(event.target.value))} /></label>
        <button className="button primary" disabled={busy || !text} onClick={() => { setGenerated(undefined);void run(async signal => { const png = await generateQr(text, size, signal);signal.throwIfAborted();if (mounted.current) setGenerated(png); }); }}>生成二维码图片</button>
        {generated && <img className="code-generated" src={generated} alt="生成的二维码" aria-label="生成的二维码" />}
        <div className="feature-actions"><button className="button secondary" disabled={busy || !generated} onClick={() => void run(async () => { const result = await window.easyshot.saveImage(generated!);if (!result.ok) throw new Error(result.error);if (result.value) setMessage('二维码 PNG 已保存'); })}>保存二维码 PNG</button>
          <button className="button secondary" disabled={busy || !generated} onClick={() => void run(async () => { const result = await window.easyshot.copyImage(generated!);if (!result.ok) throw new Error(result.error);setMessage('二维码图片已复制'); })}>复制二维码图片</button></div>
      </>}
    </div>
  </FeatureDialog>;
}
