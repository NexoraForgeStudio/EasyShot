import { UploadSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { t } from '../shared/messages';
import type { StudioSpeech } from '../shared/model';

const defaults = {
  azure:{base:'eastasia',voice:'zh-CN-XiaoxiaoNeural',model:'azure'},
  volc:{base:'',voice:'',model:'volcano_tts'},
  local:{base:'http://127.0.0.1:8000/v1',voice:'',model:''},
};

export function StudioVoice({generate,locked}:{generate:(text:string,options?:StudioSpeech)=>void;locked:boolean}){
  const [provider,select]=useState<StudioSpeech['provider']>('local');
  const [fields,set]=useState({...defaults.local,key:''});
  const [text,write]=useState('');
  const remote=provider==='azure'||provider==='volc';
  const valid=(fields.base.trim()&&fields.voice.trim()&&fields.model.trim()&&(!remote||fields.key.trim()));
  function input(k:keyof typeof fields,label:string){
    return <label>{label}<input aria-label={label} type={k==='key'?'password':'text'} autoComplete="off"
      value={fields[k]} onChange={e=>set({...fields,[k]:e.target.value})}/></label>;
  }
  return <>
    <button className="voice-import" type="button" disabled={locked} onClick={()=>generate('')}><UploadSimple size={16}/>{t('导入录音')}</button>
    <details className="studio-service">
    <summary>{t('其他语音服务')}</summary>
    <select aria-label={t('配音来源')} value={provider} onChange={e=>{
      const next=e.target.value as typeof provider;
      select(next);set({...defaults[next],key:''});
    }}>
      <option value="local">{t('本地语音服务')}</option>
      <option value="azure">Microsoft Azure Speech</option>
      <option value="volc">{t('火山引擎 TTS v1')}</option>
    </select>
      {input('base',provider==='azure'?t('区域 ID'):provider==='volc'?'App ID':'Base URL')}
      {provider!=='azure' && input('model',provider==='volc'?'Cluster':t('模型 ID'))}
      {input('voice',t('音色 ID'))}
      {input('key',provider==='volc'?'Access Token':'API Key')}
      <small>{remote?t('文案将发送至所选服务，可能产生费用。密钥不写入项目。'):t('仅限本机 OpenAI 兼容语音接口，需返回 WAV。密钥可选。')}</small>
    <textarea rows={3} maxLength={300} value={text} placeholder={t('输入旁白文案')} aria-label={t('输入旁白文案')} onChange={e=>write(e.target.value)}/>
    <button type="button" disabled={locked||!valid||!text.trim()} onClick={()=>{
      const words=text.trim().replace(/\s+/g,' ');
      generate(words,{...fields,provider,text:words});
    }}>{remote?t('发送并生成旁白'):t('生成旁白')}</button>
  </details></>;
}
