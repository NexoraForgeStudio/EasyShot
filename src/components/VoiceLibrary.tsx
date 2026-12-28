import { currentLocale } from '../shared/locale-state';
import { useRef,useState,useSyncExternalStore } from 'react';
import { t } from '../shared/messages';
import { isSpeechCaption } from '../shared/recording-text';
import { timelineDuration } from '../shared/recording-timeline';
import type { RecordingTimeline,VoiceRequest } from '../shared/model';

import { edgeCatalogue,edgeLanguage } from '../shared/edge-voices';
import { Play,Stop } from '@phosphor-icons/react';

const chinese:Record<string,string>={
  Xiaoxiao:'晓晓',Xiaoyi:'晓伊',Yunjian:'云健',Yunxi:'云希',Yunxia:'云夏',Yunyang:'云扬',
  Xiaobei:'晓北（辽宁）',Xiaoni:'晓妮（陕西）',HiuGaai:'曉佳',HiuMaan:'曉曼',WanLung:'雲龍',
  HsiaoChen:'曉臻',HsiaoYu:'曉雨',YunJhe:'雲哲'
};
const ids=edgeCatalogue.map(([id])=>String(id));
const locales=[...new Set(ids.map(edgeLanguage))];
const preferred=['zh-CN','zh-HK','zh-TW','en-US','en-GB','ja-JP','ko-KR'];
const names=new Map<string,Intl.DisplayNames>();
function languageName(code:string){
  const locale=currentLocale();
  if(code==='zh-CN')return t('普通话（中国大陆）');
  if(code==='zh-HK')return t('粤语（香港）');
  if(code==='zh-TW')return t('普通话（台湾）');
  if(!names.has(locale))names.set(locale,new Intl.DisplayNames([locale],{type:'language'}));
  return names.get(locale)?.of(code)??code;
}
const shortName=(id:string)=>id.split('-').at(-1)!.replace(/Neural$/,'');
const lastVoices=new Map<string,string>();
let lastEdge='zh-CN-XiaoxiaoNeural';
function defaultVoice(locale:string){
  return lastVoices.get(locale)??(locale==='en-US'?'en-US-AriaNeural':ids.find(id=>edgeLanguage(id)===locale)!);
}
type Choice=Omit<VoiceRequest,'lines'> & {name?:string};
let choice:Choice={voice:'zh-CN-XiaoxiaoNeural',rate:1};
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
function update(change:Partial<Choice>){
  if(change.voice&&change.voice!=='clone'){
    lastEdge=change.voice;
    lastVoices.set(edgeLanguage(lastEdge),lastEdge);
  }
  choice={...choice,...change};
  listeners.forEach(fn=>fn());
}
function label(id:string){
  if(id==='clone')return t('离线克隆');
  const name=shortName(id);
  return currentLocale()==='zh-CN'&&chinese[name]?chinese[name]:name.replace('Multilingual',' · '+t('多语言音色'));
}
function example(){
  if(choice.voice==='clone')return t('你好，欢迎试听这段旁白。');
  const examples:Record<string,string>={
    zh:'你好，欢迎试听这段旁白。',en:'Hello, this is a voice preview.',ja:'こんにちは。音声のサンプルです。',
    ko:'안녕하세요. 음성 미리 듣기입니다.',de:'Hallo, das ist eine Hörprobe.',fr:'Bonjour, voici un extrait de ma voix.',
    es:'Hola, esta es una muestra de voz.',it:'Ciao, questa è una prova vocale.',pt:'Olá, esta é uma amostra de voz.'
  };
  return examples[choice.voice.split('-')[0]]??shortName(choice.voice);
}
let playing:HTMLAudioElement|undefined;
function notify(){listeners.forEach(fn=>fn());}
export function stopVoice(){playing?.pause();playing?.removeAttribute('src');playing=undefined;notify();}
export async function dub(id:string,film:RecordingTimeline,head:number,mode:'batch'|'text'|'preview',text=''){
  const preview=mode==='preview';
  if(!preview&&film.audioTrack?.locked) throw Error(t('请先解锁音频轨道'));
  const lines=mode==='batch'?(film.texts??[]).filter(isSpeechCaption).sort((a,b)=>a.start-b.start)
    .map(({text,start,end})=>({text,timing:{start,end}})):[{text:text.trim()||(preview?example():'')}];
  if(!lines.length||lines.length>64) throw Error(t('请选择含 1 至 64 条字幕的时间线'));
  if(lines.some(l=>!l.text.trim()||l.text.length>300)) throw Error(t('每句旁白需要 1 至 300 个字符'));
  const {voice,rate,reference,transcript}=choice;
  if(voice==='clone'&&(!reference||!transcript?.trim())) throw Error(t('请先在声音库选择授权录音并填写原文'));
  stopVoice();
  const result=await window.easyshot.studioDub(id,{voice,rate,lines,...(voice==='clone'?{reference,transcript}:{})},preview);
  if(!result.ok){if(result.error===t('已取消旁白'))return;throw Error(result.error);}
  if('preview' in result.value){
    const url=URL.createObjectURL(new Blob([new Uint8Array(result.value.preview)],{type:'audio/wav'}));
    const audio=new Audio(url);
    playing=audio;notify();
    audio.onended=audio.onpause=audio.onerror=()=>{
      URL.revokeObjectURL(url);
      if(playing===audio){playing=undefined;notify();}
    };
    await audio.play();
    return;
  }
  const {asset,parts}=result.value;
  const duration=timelineDuration(film);
  if(asset.durationMs>duration) throw Error(t('旁白过长，请缩短文案或延长成片'));
  const start=parts[0]?.start??Math.max(0,Math.min(Math.round(head),duration-asset.durationMs));
  const audio=film.audio??{volume:1,muted:false,fadeIn:0,fadeOut:0};
  return {...film,audio:{...audio,voiceoverParts:parts.length?parts:undefined,voiceover:{asset,start,offset:0,volume:1,fadeIn:0,fadeOut:0}}};
}

export function voiceCommand(prompt:string){
  const instruction=prompt.replace(/[“"「][^”"」]+[”"」]/g,'');
  const languages:Record<string,string>={'粤语':'zh-HK','普通话':'zh-CN','美式英语':'en-US','英式英语':'en-GB','英语':'en-US','日语':'ja-JP','韩语':'ko-KR','法语':'fr-FR','德语':'de-DE','西班牙语':'es-ES'};
  const locale=Object.entries(languages).find(([word])=>instruction.includes(word))?.[1]
    ??locales.find(code=>instruction.includes(code));
  const words:string[]=instruction.toLowerCase().match(/[a-z]+/g)??[];
  const name=ids.find(id=>{
    if(locale&&edgeLanguage(id)!==locale)return false;
    const alias=shortName(id);
    return (chinese[alias]&&instruction.includes(chinese[alias].split('（')[0]))||
      (words.includes(alias.toLowerCase())&&/voice|配音|音色|朗读|试听|dub|preview|换成|改用/i.test(instruction));
  });
  const voice=/克隆|clone/i.test(instruction)?'clone':name??(locale?defaultVoice(locale):/\bedge\b/i.test(instruction)?lastEdge:undefined);
  const rate=prompt.match(/(?:语速|voice speed)\s*(?:改为|调到|改成|设为|[:：为])?\s*(\d+(?:\.\d+)?)/i)?.[1];
  const text=prompt.match(/[“"「]([^”"」]+)[”"」]/)?.[1];
  if(/不要配音|不要旁白|取消配音|without (?:voice|dubbing)/i.test(prompt)) return;
  const batch=/(字幕|captions|subtitles)/i.test(prompt)&&/(配音|朗读|旁白|dub|voice.?over)/i.test(prompt);
  const stop=/停止试听|stop preview/i.test(prompt);
  const clear=/清除参考录音|清除录音|clear reference/i.test(prompt);
  const preview=/试听|preview voice/i.test(prompt);
  const single=!!text&&/配音|朗读|dub|旁白|voice.?over/i.test(prompt)&&!/(导演|混剪|配乐|trailer|music)/i.test(prompt);
  if(!stop&&!clear&&!batch&&!preview&&!single&&!rate&&!(voice&&/切换|换成|改用|使用|配音|音色|语音|voice|switch/i.test(instruction))&&!/声音库|voice library|切换音色|选择音色|克隆声音|调整语速/i.test(prompt)) return;
  return {voice,rate:rate?Number(rate):undefined,text,mode:stop?'stop':clear?'clear':preview?'preview':batch?'batch':single?'text':'settings'} as const;
}
export function configureVoice(command:NonNullable<ReturnType<typeof voiceCommand>>){
  if(command.mode==='stop'){stopVoice();return t('停止试听');}
  if(command.mode==='clear'){stopVoice();update({voice:'clone',reference:undefined,transcript:'',name:undefined});return t('已清除参考录音');}
  if(command.rate!==undefined&&(command.rate<.5||command.rate>2)) throw Error(t('语速范围为 0.5 至 2 倍'));
  update({voice:command.voice??choice.voice,rate:command.rate??choice.rate});
  return label(choice.voice)+' · '+choice.rate+'×';
}

export function VoiceLibrary({id,film,head,apply,chat=false}:{id:string;film:RecordingTimeline;head:number;apply?:(next:RecordingTimeline)=>void;chat?:boolean}){
  const latest=useRef(film);
  latest.current=film;
  const current=useSyncExternalStore(subscribe,()=>choice);
  const [text,write]=useState(''),[busy,work]=useState(false),[error,report]=useState('');
  const isPlaying=useSyncExternalStore(subscribe,()=>!!playing);
  const locale=edgeLanguage(current.voice);
  const sorted=[...preferred,...locales.filter(code=>!preferred.includes(code)).sort((a,b)=>languageName(a).localeCompare(languageName(b),currentLocale()))];
  function choose(voice:string){
    if(voice===current.voice)return;
    stopVoice();report('');update({voice});
  }
  const count=film.texts?.filter(isSpeechCaption).length??0;
  async function generate(mode:'batch'|'text'|'preview'){
    work(true);report('');
    try{const next=await dub(id,film,head,mode,text);if(next){if(film!==latest.current) throw Error(t('时间线已更改，请重新生成'));apply?.(next);}}
    catch(e){report(e instanceof Error?e.message:String(e));}finally{work(false);}
  }
  return <details className="studio-service voice-library" open>
    <summary>{t('声音库')}</summary>
    <fieldset disabled={busy}>
      <div className="voice-modes">
        <button type="button" aria-pressed={current.voice!=='clone'} onClick={()=>choose(lastEdge)}>Edge TTS</button>
        <button type="button" aria-pressed={current.voice==='clone'} onClick={()=>choose('clone')}>{t('离线克隆')}</button>
      </div>
      {current.voice!=='clone'&&<>
        <label className="voice-choice">{t('配音语言')}
          <select aria-label={t('语言和地区')} value={locale} onChange={e=>choose(defaultVoice(e.target.value))}>
            {sorted.map(code=><option key={code} value={code}>{languageName(code)}</option>)}
          </select>
        </label>
        <label className="voice-choice">{t('音色选择')}
          <select aria-label={t('选择音色')} value={current.voice} onChange={e=>choose(e.target.value)}>
            {edgeCatalogue.filter(([v])=>edgeLanguage(v)===locale).map(([v,gender])=>
              <option value={v} key={v}>{label(v)} · {t(gender==='Male'?'男声':'女声')}</option>)}
          </select>
        </label>
      </>}
      {current.voice==='clone'?<>
        <small>{t('仅使用本人或获授权的 WAV，2 至 30 秒。录音仅用于本次会话。')}</small>
        <label className="voice-reference">{t('选择参考录音')}<input type="file" accept=".wav"  aria-label={t('选择参考录音')} onChange={async e=>{
          const file=e.target.files?.[0];if(!file)return;
          e.target.value='';update({reference:undefined,name:undefined,transcript:''});
          if(file.size>12000000){report(t('参考录音须为 2 至 30 秒 WAV'));return;}
          report('');update({name:file.name,reference:new Uint8Array(await file.arrayBuffer()),transcript:''});
        }}/></label>
        {current.name&&<button onClick={()=>update({reference:undefined,name:undefined,transcript:''})}>{t('清除录音')} · {current.name}</button>}
        <textarea rows={2} maxLength={500} placeholder={t('参考录音原文')} aria-label={t('参考录音原文')} value={current.transcript??''} onChange={e=>update({transcript:e.target.value})}/>
      </>:null}
      <label className="voice-rate">{t('语速')}<span>{current.rate}×</span>
        <input type="range" min=".5" max="2" step=".05" aria-label={t('语速')} value={current.rate} onChange={e=>update({rate:Number(e.target.value)})}/>
      </label>
      <textarea rows={3} maxLength={300} aria-label={t('朗读文本')} placeholder={t('配音文案')} value={text} onChange={e=>write(e.target.value)}/>
      <div className="voice-actions">
        <button onClick={isPlaying?stopVoice:()=>generate('preview')}>
          {isPlaying?<Stop size={13} weight="fill"/>:<Play size={13} weight="fill"/>}
          {t(isPlaying?'停止试听':'试听音色')}
        </button>
        {apply&&<button className="voice-add" disabled={!text.trim()||film.audioTrack?.locked} onClick={()=>generate('text')}>
          {t(film.audio?.voiceover?'替换旁白':'添加旁白')}
        </button>}
      </div>
      {apply&&count>0&&<button disabled={film.audioTrack?.locked} onClick={()=>generate('batch')}>{t('按字幕配音')} · {count}</button>}
    </fieldset>
    {busy&&<button onClick={()=>window.easyshot.cancelExport()}>{t('正在生成，点击取消')}</button>}
    {error&&<small role="alert">{error}</small>}
  </details>;
}
