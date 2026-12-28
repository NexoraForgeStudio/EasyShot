import { useEffect, useState, useSyncExternalStore } from 'react';
import { ArrowClockwise, Check, DownloadSimple, Stop } from '@phosphor-icons/react';
import { t } from '../shared/messages';
import type { ModelStatus, StudioAPI } from '../shared/model';

// Session-only. Never serialize credentials into preferences, projects or localStorage.
let connection:StudioAPI|undefined;
export function studioConnection(){ return connection; }
export function preferredStudioModel(names: string[]) {
  const saved = localStorage.getItem('studio.model');
  return saved && names.includes(saved) ? saved : names[0] ?? '';
}

const catalogue = [
  ['qwen2.5:7b', '4.7 GB', '剪辑指令与文案'],
  ['qwen2.5vl:7b', '6 GB', '画面分析与视觉搜索'],
  ['whisper:base', '145 MB', '语音转字幕'],
] as const;

// Both surfaces observe the same transfer, even after the original panel closes.
let downloading = '';
const observers = new Set<() => void>();
function subscribe(callback: () => void) {
  observers.add(callback);
  return () => { observers.delete(callback); };
}
function transfer(name: string) {
  downloading = name;
  observers.forEach(callback => callback());
}

export function StudioModels({choose, refresh}: {choose?: (name:string)=>void; refresh?: ()=>Promise<void>}) {
  const [config,setConfig]=useState<StudioAPI>(connection??{base:'https://api.openai.com/v1',model:'',key:''});
  const [saved,setSaved]=useState(!!connection);
  const [info,setInfo] = useState<ModelStatus>();
  const [selected,setSelected] = useState('');
  const [error,setError] = useState('');
  const [starting,setStarting] = useState(false);
  async function connect(installed:boolean) {
    setStarting(true);setError('');
    try {
      const result = installed ? await window.easyshot.startOllama() : await window.easyshot.openExternal('https://ollama.com/download');
      if (!result.ok) throw Error();
    } catch {
      setError(installed ? t('启动失败，请手动运行 ollama serve 后刷新。') : t('请在浏览器访问 https://ollama.com/download'));
    } finally { setStarting(false);reload(value=>value+1); }
  }
  const busy = useSyncExternalStore(subscribe, () => downloading);
  const [revision,reload] = useState(0);
  useEffect(() => {
    if (busy) return;
    let stale = false;
    void window.easyshot.modelStatus().then(status => {
      if (stale) return;
      if (!status.ok) { setError(status.error); return; }
      setInfo(status.value);
      setSelected(preferredStudioModel(status.value.models ?? []));
      void refresh?.();
    });
    return () => { stale = true; };
  }, [busy, revision]);
  function select(name:string) {
    localStorage.setItem('studio.model',name);
    setSelected(name);
    choose?.(name);
  }
  async function install(name:string) {
    if (downloading) return;
    transfer(name);setError('');
    try {
      const result=await window.easyshot.installModel(name);
      if (!result.ok) setError(t('下载未完成，请检查网络和本地运行环境后重试。'));
    } catch { setError(t('下载未完成，请检查网络和本地运行环境后重试。')); }
    finally { transfer(''); }
  }
  return <section className="studio-model-list">
    <header><strong>{t('本地模型')}</strong>
      <button disabled={!!busy} aria-label={t('刷新模型列表')} title={t('刷新模型列表')} onClick={()=>{setError('');reload(value=>value+1);}}><ArrowClockwise size={16}/></button>
    </header>
    {busy && <div><span>{busy}</span><progress/><button onClick={()=>window.easyshot.stopModel()} aria-label={t('停止下载')}><Stop/>{t('停止下载')}</button></div>}
    {info && <>
      <p role="status">{info.models ? t('Ollama 已连接') : info.installed ? t('Ollama 已安装，服务未连接') : t('未找到 Ollama，可手动启动后刷新。')}</p>
      {!info.models && <button disabled={starting} onClick={()=>connect(info.installed)}>{starting ? t('正在连接…') : info.installed ? t('启动 Ollama') : t('下载 Ollama ↗')}</button>}
      {!choose && !!info.models?.length && <label>{t('默认剪辑模型')}
        <select value={selected} onChange={e=>select(e.target.value)}>{info.models.map(name=><option key={name}>{name}</option>)}</select>
      </label>}
      <p>{t('可在 Ollama 中自行下载其他本地模型，然后刷新列表。画面分析需要视觉模型，语音转写使用 Whisper。')}</p>
      {catalogue.map(([name,size,description])=>{
        const voice=name==='whisper:base', ready=voice?info.whisper:info.models?.includes(name);
        return <div key={name}>
          <span>{name}<small>{t(description)}</small></span>
          {!voice && !info.models && info.cached.includes(name) ? <small>{t('已缓存，待连接验证')}</small> : ready ? <button disabled={voice||!!busy||(!choose && name===selected)} aria-label={name} onClick={()=>select(name)}>
            <Check size={15}/>{voice?t('已安装'):name===selected?t('已选用'):t('选用')}</button>
          : <button disabled={!!busy||(!voice&&!info.models)} aria-label={t('下载模型')+' '+name} onClick={()=>install(name)}><DownloadSimple size={15}/>{size}</button>}
        </div>;
      })}
      {!info.python && <small>{t('Whisper 需要 Python 环境，请参阅 README')}</small>}
    </>}
    {error && <small role="alert">{error}</small>}
    <details className="studio-service">
      <summary>{t('剪辑指令 API')}{saved?' ✓':''}</summary>
      <p>{t('兼容 OpenAI Chat Completions。配置仅本次运行有效，需要在对话框手动选择。')}</p>
      {(['base','model','key'] as const).map(k=><input key={k} autoComplete="off" type={k==='key'?'password':'text'}
        aria-label={k==='base'?'Base URL':k==='model'?t('模型 ID'):'API Key'} placeholder={k==='base'?'Base URL':k==='model'?t('模型 ID'):'API Key'}
        value={config[k]} onChange={e=>{setConfig({...config,...(k==='base'?{key:''}:{}),[k]:e.target.value});setSaved(false);}}/>)}
      <button disabled={!config.model.trim()||!config.base.trim()||saved} onClick={()=>{connection=config;setSaved(true);window.dispatchEvent(new Event('studio-api'));}}>{t('保存本次配置')}</button>
      <button onClick={()=>{connection=undefined;setConfig({base:'',model:'',key:''});setSaved(false);window.dispatchEvent(new Event('studio-api'));}}>{t('清除配置')}</button>
    </details>
  </section>;
}
