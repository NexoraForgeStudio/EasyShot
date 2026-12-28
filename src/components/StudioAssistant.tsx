import { SpeechSource,selectedLane,laneLabel,type SpeechChoice } from './SpeechSource';
import { laneInput,laneGaps,laneSentences,rippleCut,rippleTime,outputCaptions } from '../shared/speech-track';
import { timelineSourceTime } from '../shared/recording-timeline';
import { VoiceLibrary,voiceCommand,configureVoice,dub } from './VoiceLibrary';
import {plotSlots,restructure,type Plot} from '../shared/studio-plot';
import {better,eligible,merit,recutWeights,type Assessment} from '../shared/studio-contest';
import {storyArc,continuity} from '../shared/studio-story';
import {score,soundRequest} from '../studio-sound';
import { useEffect, useRef, useState } from 'react';
import { studioConnection, preferredStudioModel, StudioModels } from './StudioModels';
import { formatDate,formatTime } from '../shared/format';
import { Paperclip,Waveform, Subtitles, Gauge, VideoCamera, Cpu, FilmSlate, Eye, ArrowUp, Check, Play, Trash, Sparkle, X } from '@phosphor-icons/react';
import type { RecordingClip, RecordingProject, RecordingTimeline, SpeechWord, StudioShot, StudioIntent } from '../shared/model';
import { timelineDuration } from '../shared/recording-timeline';
import { defaultRecordingTextLayer } from '../shared/recording-text';
import { defaultRecordingComposition } from '../shared/recording-composition';
import { smartMoves } from '../shared/recording-zoom-suggestions';
import { findQuote, sentences, speechCaptions } from '../shared/recording-speech';
import { finishFilm } from '../shared/studio-finish';
import { directorCandidates } from '../shared/studio-shots';
import { direct } from '../shared/recording-director';
import { inspectShots, reviewFilm } from '../recording-vision';
import { cutGaps } from '../shared/recording-silence';
import { t } from '../shared/messages';

type Props = {
  visible:boolean; brief?:string; consumed():void; clips:RecordingClip[]; merge(ids:string[],text?:string):Promise<void>; dirty:boolean;
  speechSource:SpeechChoice; audioHint:string; project: RecordingProject; timeline: RecordingTimeline; head: number; disabled: boolean;
  seek(at:number): void; close(): void; check(value: RecordingTimeline): RecordingTimeline;
  apply(value: RecordingTimeline): void; preview(value: RecordingTimeline): void;
};

export function StudioAssistant({ speechSource,audioHint,visible,brief,consumed,clips,merge,dirty,project, timeline:original, head, disabled, seek, close, check, apply, preview }: Props) {
  const [libraryOpen,openLibrary]=useState(false);
  const picker=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!libraryOpen)return;
    const dismiss=(event:PointerEvent)=>{
      if(event.target instanceof Element&&!picker.current?.contains(event.target)&&!event.target.closest('.assist-attach'))openLibrary(false);
    };
    document.addEventListener('pointerdown',dismiss);
    return ()=>document.removeEventListener('pointerdown',dismiss);
  },[libraryOpen]);
  const [notice,setNotice]=useState('');
  useEffect(()=>{if(!visible)openLibrary(false);},[visible]);
  const [picked,pick]=useState<string[]>([]);
  const candidates=clips.filter(c=>c.editable&&!c.compound&&c.id!==project.id);
  const [versions,setVersions]=useState<{plot:Plot;draft:RecordingTimeline;score:number}[]>([]);
  const [story,setStory]=useState<string[]>([]);
  const [shots,setShots]=useState<StudioShot[]>([]);
  const [submitted,setSubmitted] = useState('');
  const [request,setRequest] = useState('');
  const resultPane = useRef<HTMLDivElement>(null);
  async function inspect(){
    setParent(current?.id);setPlan(undefined);setStory([]);
    setSubmitted(prompt);setPrompt('');
    setRequest(prompt.trim() || t('分析画面'));
    setBusy(true);setError('');setShots([]);
    try {
      const query=prompt.trim().replace(/^(搜索|找出|找一下|找到|查找|search for|find)\s*/i,'');
      const frames=await inspectShots(project,timeline,model,query?
        'Visual search. Score interest 8-10 for visible matches, 0-3 for unrelated frames. Query: '+query:'');
      const matches=query?frames.filter(f=>{
        const hue=f.label.match(/^(?:[红绿蓝]色|red|green|blue) /i)?.[0].trim();
        if(hue && /^(?:[红绿蓝]色|red|green|blue)$/i.test(query)) {
          const index=(value:string)=>['红色','绿色','蓝色','red','green','blue'].indexOf(value.toLowerCase())%3;
          return index(hue)===index(query);
        }
        return f.interest>=6 || f.label.toLowerCase().includes(query.toLowerCase());
      })
        .sort((a,b)=>b.interest-a.interest):frames;
      setShots(matches);
      if(!matches.length) setError(t('采样中未找到匹配画面'));
    }
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const [manage,setManage]=useState(false);
  const [scanned,setScanned] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState(''), [prompt, setPrompt] = useState(brief??'');
  const captionRequest = /^(?:请|帮我|请帮我)?(?:自动)?(?:添加|生成|加上|加|制作|转写)(?:自动|语音)?字幕[。！!]?\s*$|^(?:please )?(?:add|generate) (?:automatic )?(?:subtitles|captions)[.!]?$/i.test(prompt.trim());
  const [api,setApi]=useState(studioConnection);
  const [online,setOnline]=useState(false);
  useEffect(()=>{
    const sync=()=>{setApi(studioConnection());setOnline(false);};
    window.addEventListener('studio-api',sync);
    return ()=>window.removeEventListener('studio-api',sync);
  },[]);
  const chosenAPI=online && !brief ? api : undefined;
  const [voicePanel,showVoice]=useState(false);
  const [voiceNote,noteVoice]=useState('');
  const requestedLane=/旁白|配音|voice.?over|narration/i.test(prompt)?'voiceover':/配乐|音乐轨|music track/i.test(prompt)?'music':/原声|original audio/i.test(prompt)?'original':undefined;
  const wantsTrim=/精简停顿|(?:剪掉|去掉|删除|清理|移除).*?(?:静音|停顿)|trim pauses|remove silence/i.test(prompt);
  const wantsCaptions=/字幕|subtitles|captions|transcrib/i.test(prompt)&&!/(?:给|按|为|根据)字幕.{0,5}(?:配音|朗读|旁白)|dub (?:the )?(?:subtitles|captions)/i.test(prompt);
  const laneRequest=(!!requestedLane&&(wantsTrim||wantsCaptions)||/^(?:请|帮我|请帮我)?(?:精简停顿|剪掉停顿|trim pauses|remove silence)[。！!]?$/i.test(prompt.trim()))&&!/(不要|不加|关闭|无需|混剪|导演|no |without |trailer)/i.test(prompt);
  const command=laneRequest?undefined:voiceCommand(prompt);
  const canSubmit = !!prompt.trim() && (!!model || online || captionRequest || laneRequest || !!command);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  type Plan = { outputSpeech?:boolean; base: RecordingTimeline; next: RecordingTimeline; labels:string[]; id:number; parent?:number };
  const [plan,setPlan] = useState<Plan>();
  const [rows,setRows] = useState<SpeechWord[]>();
  const [excluded,setExcluded] = useState<number[]>([]);
  const [baseDraft,setBaseDraft] = useState<RecordingTimeline>();
  function updateTranscript(lines:SpeechWord[], removed:number[]) {
    if (!baseDraft || !active) return;
    setRows(lines);setExcluded(removed);
    try {
      const cuts=lines.filter((_,i)=>removed.includes(i));
      const next=active.outputSpeech?rippleCut(baseDraft,cuts):structuredClone(baseDraft);
      if(!active.outputSpeech)next.segments=cutGaps(next.segments,cuts);
      if(active.outputSpeech){
        const kept=lines.filter((_,i)=>!removed.includes(i)).map(l=>({...l,start:rippleTime(l.start,cuts),end:rippleTime(l.end,cuts)}));
        next.texts=outputCaptions(next,kept,project.video.height);
        setPlan({...active,next:check(next)});setError('');return;
      }
      if (!next.segments.length) throw Error(t('至少保留一段'));
      next.texts=speechCaptions(next,lines.filter((_,i)=>!removed.includes(i)),project.video.height,true);
      setPlan({...active,next:check(next)});setError('');
    } catch(e) {setError(e instanceof Error?e.message:String(e));}
  }
  const input = useRef<HTMLTextAreaElement>(null);
  const scan = async () => {
    const result = await window.easyshot.studioModels();
    const items = result.ok ? result.value : [];
    setModels(items);setScanned(true);
    setModel(preferredStudioModel(items));
  };
  useEffect(() => {
    if (visible) { void scan(); input.current?.focus(); }
    const sync = (event: StorageEvent) => { if (event.key === 'studio.model') void scan(); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [visible]);
  const launched=useRef(false);
  useEffect(()=>{
    if(brief&&model&&!disabled&&!launched.current){
      launched.current=true;consumed();void prepare();
    }
  },[brief,model,disabled]);
  const active = plan?.base === original ? plan : undefined;
  type Turn = { plan:Plan; request:string; submitted:string; rows?:SpeechWord[]; excluded:number[];
    baseDraft?:RecordingTimeline; versions:typeof versions; story:string[]; shots:StudioShot[] };
  const [history,setHistory] = useState<Turn[]>([]);
  const historyBar=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    historyBar.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[history]);
  const [parent,setParent] = useState<number>();
  const stale = (plan && plan.base !== original) || (history.length > 0 && history[0].plan.base !== original);
  const prior = !stale && parent ? history.find(turn=>turn.plan.id===parent)?.plan : undefined;
  const current = active ?? prior;
  const timeline = current?.next ?? original;
  const selected=selectedLane(timeline,speechSource);
  const lineage:Turn[] = [];
  let ancestor = active ? active.parent : prior?.id;
  while (ancestor !== undefined) {
    const turn = history.find(item=>item.plan.id===ancestor);
    if (!turn) break;
    lineage.unshift(turn);
    ancestor = turn.plan.parent;
  }
  const currentSettings = [
    (timeline.speed ?? 1)+'×',
    timeline.track?.muted || timeline.audio?.muted ? t('原声已静音') : '',
    timeline.reverse ? t('倒放主轨') : '',
    t('保留 {count} 段',{count:timeline.segments.length}),
    timeline.texts?.length ? t('文字')+' × '+timeline.texts.length : '',
  ].filter(Boolean).join(' · ');
  // Keep complete snapshots so returning to a version also restores its transcript and shot controls.
  useEffect(()=>{
    if (!active || !request || busy || error) return;
    const snapshot:Turn = {plan:active,request,submitted,rows,excluded,baseDraft,versions,story,shots};
    setHistory(previous=>[...previous.filter(turn=>turn.plan.id!==active.id),snapshot]
      .sort((a,b)=>a.plan.id-b.plan.id).slice(-12));
  },[active]);
  function restore(turn:Turn) {
    setPlan(turn.plan);setParent(turn.plan.parent);setRequest(turn.request);setSubmitted(turn.submitted);
    setRows(turn.rows);setExcluded(turn.excluded);setBaseDraft(turn.baseDraft);
    setVersions(turn.versions);setStory(turn.story);setShots(turn.shots);
    setError('');setPrompt('');pick([]);input.current?.focus();
  }
  const shortcuts = [
    { kind: 'silence', label: t('精简停顿') },
    { kind: 'zoom', label: t('智能运镜') },
    { kind: 'subtitles', label: t('字幕') },
    { kind: 'speed', speed: 1.5, label: '1.5×' },
  ] as const;
  async function prepare(shortcut?: StudioIntent, director=false) {
    if (stale || (active && error && !command) || busy || disabled) return;
    openLibrary(false);setNotice('');
    if(command && !shortcut && !director){
      setBusy(true);setError('');noteVoice('');
      try{
        const name=configureVoice(command);
        showVoice(command.mode==='settings'||command.mode==='preview'||command.voice==='clone');
        const previous=active && command.mode==='settings' && (command.rate||command.voice) ? voiceCommand(request) : undefined;
        const mode=previous?.mode==='batch'||previous?.mode==='text'?previous.mode:command.mode;
        if(mode!=='settings'&&mode!=='clear'&&mode!=='stop'){
          const next=await dub(project.id,timeline,head,mode,command.text??previous?.text);
          if(next){
            setParent(current?.id);setSubmitted(prompt);setRequest(previous?request+' · '+prompt:prompt);
            setRows(undefined);setExcluded([]);setShots([]);setVersions([]);setStory([]);
            setBaseDraft(structuredClone(next));
            setPlan({base:original,next:check(next),labels:[name,mode==='batch'?t('按字幕配音')+' × '+next.audio.voiceoverParts?.length:t('旁白')],id:(history.at(-1)?.plan.id??0)+1,parent:current?.id});
          }
        }else noteVoice(name);
        setPrompt('');
      }catch(e){setError(e instanceof Error?e.message:String(e));}
      finally{setBusy(false);}
      return;
    }
    setParent(current?.id);
    setPlan(undefined);
    setSubmitted(shortcut ? '' : prompt);
    if (!shortcut) setPrompt('');
    setRequest(shortcut ? shortcuts.find(item=>item.kind===shortcut.kind)?.label ?? '' : prompt.trim() || t('AI 导演'));
    setShots([]);setStory([]);setVersions([]);
    if(!shortcut&&!project.sources&&prompt.trim()){
      const all=/^(?:请)?(?:使用|用|将|把|从)?(?:全部素材|所有素材|(?:use )?all (?:footage|clips))/i.test(prompt.trim());
      const ids=all&&!picked.length?candidates.map(c=>c.id):picked;
      if(ids.length){
        if(dirty||ids.length>15){setError(t(dirty?'请先保存':'最多选择 16 条素材'));return;}
        setBusy(true);
        try{await merge([project.id,...ids],director?'导演 '+prompt.slice(0,797):prompt);}
        catch(e){setError(String(e));}finally{setBusy(false);}
        return;
      }
    }
    if(!shortcut&&!director&&/^(搜索|找出|找一下|找到|查找|search for|find )/i.test(prompt.trim())&&!/剪成|宣传片|trailer/i.test(prompt)){
      setPlan(undefined);return inspect();
    }
    setRows(undefined);setExcluded([]);setBusy(true);setError('');setPlan(undefined);
    try {
      let next = structuredClone(timeline);
      const lane=!shortcut&&laneRequest&&requestedLane?requestedLane:selected;
      if(lane!=='original'&&!next.audio?.[lane])throw Error(t('请选择已有音轨'));
      if(!shortcut&&laneRequest&&requestedLane)speechSource.choose(lane);
      let outputSpeech=false;
      const labels:string[] = [], actions:StudioIntent[]=[];
      let description='';
      const syncing=!shortcut&&/卡点|踩点|跟随节拍|on the beat|beat sync/i.test(prompt)&&!/(不要|无需|不)卡点/.test(prompt);
      const music=syncing?timeline.audio?.music:undefined;
      const brief=syncing&&!music&&!/不要配乐|无配乐|no music/i.test(prompt)?prompt+' 自动配乐':prompt;
      const sound=soundRequest(brief);
      if(music) sound.music=false;
      const soundtrack=!laneRequest&&!shortcut&&(sound.music||sound.voice)&&(!/避让|duck/i.test(prompt)||sound.voice||/自动配乐/.test(prompt));
      const tracking=!shortcut&&/back.only|rear.only|纯背面|纯背影|背影跟踪|背面跟踪|from behind|rear view|换装|遮挡跟踪|交叉跟踪|身份保持|同一人|identity lock|outfit change|same person|body tracking|多人跟踪|双人跟踪|锁定主角|保持身份|跟踪主角|group tracking|follow the protagonist|人物跟踪|主体跟踪|跟拍|跟踪人物|跟随人物|track (?:the )?(?:person|subject|face)|follow (?:the )?(?:person|subject|face)/i.test(prompt);
      const reviewing=!shortcut&&/审美评估|审美判断|aesthetic review|审片|检查成片|review film|review cut/i.test(prompt);
      const rebuild=!shortcut&&restructure(prompt);
      const optimize=rebuild||!shortcut&&/自我优化|自动优化|重剪对比|对比择优|多版择优|选出最佳|大片|电影级自动剪辑|best cut|auto.?optimi[sz]e/i.test(prompt)&&!/不要优化|不重剪|单版|single cut/i.test(prompt);
      const critique=optimize?('审美 '+prompt).slice(0,800):prompt;
      let recut:((assessment:Assessment,pass:number,variant?:Plot)=>RecordingTimeline)|undefined;
      let beatGrid:number[]=[];
      let plot:Plot|undefined;
      let observations:string[]=[];
      let rewrite:((pass:number,previous:Plot,feedback:string)=>Promise<Plot>)|undefined;
      const directing=optimize||syncing || director || (!shortcut && /故事|叙事|起承转合|连贯|审美选镜|电影级短片|电影级剪辑|电影级自动剪辑|continuity|cinematic edit|story|narrative|剪成|剪一|混剪|只保留|只剪|导演|大片|宣传片|预告片|精彩集锦|高光剪辑|trailer|montage|highlight reel/i.test(prompt));
      if(directing) {
        const long=rebuild&&project.durationMs>=180000&&!/只保留|只剪|只用|仅用|only|限定/i.test(prompt);
        const eventPrefix=/[一-龥]/.test(prompt)?'Events. ':'Events. English. ';
        const examined=await inspectShots(project,timeline,model,rebuild||/故事|叙事|story|narrative/i.test(prompt)?(eventPrefix+critique).slice(0,800):critique);
        const frames=examined.sort((a,b)=>a.at-b.at);
        setShots(frames);
        observations=frames.map(f=>f.label);
        const prefix=(long?'Events. ':'')+(/[一-龥]/.test(prompt)?'叙事 ':'Story ');
        const choices=directorCandidates(frames,rebuild ? '' : prompt);
        if(choices.length<frames.length && choices.length<2) throw Error(t('可用画面不足，请减少镜头数量'));
        const result=await window.easyshot.studioDirection(model,rebuild?(prefix+prompt).slice(0,800):prompt,choices.map(i=>frames[i].label));
        if(!result.ok) throw Error(result.error);
        if (!result.value.story) result.value.order=result.value.order.map(n=>choices[n-1]+1);
        if(result.value.story){
          const arc=storyArc(result.value.story,frames,prompt);
          const beats=long?arc.slice().sort((a,b)=>a.shot-b.shot):rebuild?continuity(arc,frames,'顺叙'):/连贯|顺叙|按时间|审美选镜|电影级|continuity|chronological|cinematic edit/i.test(prompt)?continuity(arc,frames,prompt):arc;
          result.value.order=beats.map(b=>b.shot);
          result.value.weights=beats.map((_,i)=>i===0?1:i===beats.length-1?1.2:.85);
          if(rebuild&&beats.length>=3){
            // Continuity can replace the model's beats. Rebind narration to the
            // actual chronological selection before using it as a baseline.
            const opening=long?undefined:await window.easyshot.studioRewrite(model,{kind:'顺叙',slots:result.value.order.map(id=>[id]),
              captions:frames.map(f=>f.label),brief:prompt,previous:[],feedback:''});
            plot=opening?.ok?opening.value:{kind:'顺叙',order:result.value.order,lines:beats.map(b=>b.line)};
            const base=plot.order;
            rewrite=async(pass,previous,feedback)=>{
              const allowNew=!/只保留|只剪|只用|仅用|only|限定/i.test(prompt);
              const spec=plotSlots(base,pass,frames.length,allowNew);
              const rewritten=await window.easyshot.studioRewrite(model,{...spec,brief:prompt,
                captions:frames.map(f=>f.label),previous:previous.order,feedback:feedback.slice(0,240)});
              if(!rewritten.ok) throw Error(rewritten.error);
              return rewritten.value;
            };
          }
          const script=plot?.lines??beats.map(b=>b.line);
          setStory(script);
          description=script.join('。');
        }
        const grid:number[]=[];
        if(syncing){
          if(!music&&!sound.music) throw Error(t('请检查配乐轨道'));
          const parts=timeline.audio?.musicParts??[music];
          const grids=new Map<number,{beats:number[];duration:number}>();
          for(const part of parts){
            if(part&&part.start>=result.value.seconds*1000) continue;
            const offset=part?.offset??0;
            if(!grids.has(offset)){
              const response=await window.easyshot.studioBeats(project.id,music?.asset.sha256??null,offset);
              if(!response.ok) throw Error(response.error);
              grids.set(offset,response.value);
            }
            const {beats,duration}=grids.get(offset)!;
            if(!duration||!beats.length) continue;
            const length=part&&'duration' in part?part.duration:duration;
            for(let at=part?.start??0;at<result.value.seconds*1000;at+=duration){
              grid.push(...beats.filter(ms=>ms<length).map(ms=>ms+at));
              if(music) break;
            }
          }
        }
        beatGrid=grid;
        const direction=result.value;
        if(optimize&&direction.order.length>1){
          recut=(assessment,pass,variant)=>{
            const weights=recutWeights(direction.weights??direction.order.map(()=>1),assessment,pass);
            const alternate=direct(timeline,project,frames,{...direction,order:variant?.order??direction.order,weights},grid);
            const graded=finishFilm(alternate,direction.look);
            if(timeline.adjust) graded.adjust=alternate.adjust;
            if(assessment.issue==='cropped'||assessment.composition<=2||pass===2){
              graded.composition?.zooms.forEach(z=>{
                if(z.cinematic&&!z.subject&&!timeline.composition?.zooms.some(old=>old.start===z.start)) z.scale=1.05;
              });
            }
            return graded;
          };
        }
        next=direct(timeline,project,frames,result.value,grid);
        if(syncing){
          const hits=next.segments.slice(1).filter((_,i)=>{
            const time=timelineDuration({...next,segments:next.segments.slice(0,i+1)});
            return grid.some(beat=>Math.abs(time-beat)<=2);
          }).length;
          labels.push(hits?t('音乐卡点')+' × '+hits:t('未匹配节拍'));
        }
        description||=result.value.order.map(n=>frames[n-1].label).slice(0,Math.max(1,Math.floor(timelineDuration(next)/6000))).join('。').slice(0,100);
        const grade=next.adjust;
        next=finishFilm(next,result.value.look);
        if(timeline.adjust) next.adjust=grade;
        labels.push(t('AI 导演')+' · '+result.value.order.map(n=>'#'+n).join(' → '));
        if(result.value.title) labels.push(result.value.title);
        if(/字幕|转写|caption|subtitl|transcrib/i.test(prompt)&&!/(不要|不加|关闭|无需|无|no |without ).{0,4}(字幕|caption|subtitl)/i.test(prompt)) actions.push({kind:'subtitles'});
      } else if(!shortcut && /电影感|电影级包装|电影调色|cinematic|film look/i.test(prompt)){
        const look=/柔|温暖|soft/i.test(prompt)?'soft':/活力|动感|punch/i.test(prompt)?'punch':'natural';
        next=finishFilm(next,look);
        labels.push(t('电影感')+' · '+t(look==='soft'?'柔和':look==='punch'?'活力':'自然'));
      } else if(shortcut) actions.push(shortcut);
      else if(laneRequest){
        if(wantsTrim)actions.push({kind:'silence'});
        if(wantsCaptions)actions.push({kind:'subtitles'});
      }else if(captionRequest) actions.push({kind:'subtitles'});
      else if(!reviewing&&!soundtrack&&!tracking) {
        const context = current ? {
          speed:timeline.speed ?? 1, muted:!!(timeline.track?.muted || timeline.audio?.muted),
          reverse:!!timeline.reverse, clips:timeline.segments.length, titles:timeline.texts?.length ?? 0,
          previous:[...lineage.map(turn=>turn.request),...(active ? [request] : [])].slice(-3).join(' / ').slice(-300),
        } : undefined;
        const response=await window.easyshot.studioPlan(model,prompt,context,chosenAPI);
        if(!response.ok) throw Error(online ? t('API 未返回有效方案，请检查地址、密钥和模型。') : t('模型未返回有效方案'));
        actions.push(...response.value);
      }
      if (next.track?.locked) throw Error(t('请先解锁主轨'));
      const trim=actions.some(a=>a.kind==='silence');
      const duck=actions.some(a=>a.kind==='duck');
      if((duck||trim&&lane==='original'||speechSource.missing&&lane==='original'&&actions.some(a=>a.kind==='subtitles'))&&audioHint){setNotice(audioHint);return;}
      const audio=trim?await window.easyshot.analyzeRecording(project.id,-40,800,laneInput(next,lane)):undefined;
      if(audio&&!audio.ok)throw Error(t(lane==='original'?'原声解码失败，请检查源文件能否正常播放。':'无法分析所选音轨'));
      const originalAudio=duck?(lane==='original'&&audio?audio:await window.easyshot.analyzeRecording(project.id,-40,800)):undefined;
      for (const action of actions) {
        if (action.kind === 'removeQuote' || action.kind === 'subtitles' || action.kind === 'zoom') continue;
        switch (action.kind) {
          case 'speed':
            if (!action.speed || next.segments.some(s => s.speed !== undefined)) throw Error(t(next.segments.some(s=>s.speed !== undefined) ? '请先移除变速区间' : '请检查区间速度'));
            next.speed = action.speed; labels.push(t('速度') + ' · ' + action.speed + '×');break;
          case 'mute': case 'unmute':
            next.track = { hidden:false, locked:false, ...next.track, muted:action.kind === 'mute' };
            if (next.audio) next.audio.muted = next.track.muted;
            labels.push(action.kind === 'mute' ? t('静音') : t('恢复主轨声音'));break;
          case 'reverse': next.reverse = true;labels.push(t('倒放主轨'));break;
          case 'silence': {
            if(!audio?.ok) break;
            const {activity}=audio.value;
            const silence=laneGaps(next,lane,audio.value.silence,activity);
            const synced=lane!=='original'&&silence.length&&activity.length?rippleCut(next,silence):undefined;
            const trimmed=synced?.segments??cutGaps(next.segments,silence);
            const unchanged=JSON.stringify(trimmed)===JSON.stringify(next.segments);
            if(!silence.length||!activity.length||!trimmed.length||unchanged){
              setNotice(!silence.length&&activity.length?t('没有检测到至少 0.8 秒的停顿。可在音频面板调整检测阈值。'):
                !activity.length?t('所选音轨全程静音，未剪切。'):t('所选片段内没有可剪掉的停顿。'));
              if(actions.length===1)return;
              break;
            }
            if(synced){
              next=synced;labels.push(t('精简停顿')+' · '+laneLabel(lane),t('按成片时间同步剪辑'));break;
            }
            next.segments=trimmed;
            labels.push(t('精简停顿'), t('仅剪主轨，叠加层时间不变'));break;
          }
          case 'duck':
            if (!originalAudio?.ok || !next.audio?.music || next.audioTrack?.locked) throw Error(t('请检查配乐轨道'));
            next.duckMusic = originalAudio.value.activity; labels.push(t('配乐自动避让'));break;
          case 'caption': {
            if (!action.text?.trim()) throw Error(t('模型未返回有效方案'));
            const duration = timelineDuration(next), start = Math.max(0,Math.min(duration - 100,Math.round(head)));
            next.texts ??= [];
            next.texts.push({ ...defaultRecordingTextLayer(crypto.randomUUID(),duration), start, end:Math.min(duration,start+3000), text:action.text });
            labels.push(t('字幕') + ' · ' + action.text);break;
          }
          default: throw Error(t('暂不支持这项编辑'));
        }
      }
      let spoken:SpeechWord[]|undefined;
      if (actions.some(a=>a.kind==='subtitles' || a.kind==='removeQuote')) {
        if(lane!=='original'){
          outputSpeech=true;
          const result=await window.easyshot.studioSpeech(project.id,laneInput(next,lane));
          if(!result.ok)throw Error(t('请检查 Whisper 和所选音轨'));
          let words=result.value;
          for(const action of actions){
            if(action.kind!=='removeQuote')continue;
            const match=findQuote(words,action.text??'');
            if(!match)throw Error(t('未唯一匹配，请在字幕中选句'));
            next=rippleCut(next,[match]);
            words=words.filter(w=>w.end<=match.start||w.start>=match.end).map(w=>({...w,start:rippleTime(w.start,[match]),end:rippleTime(w.end,[match])}));
          }
          const lines=laneSentences(next,lane,words);
          next.texts=outputCaptions(next,lines,project.video.height);
          setRows(lines);labels.push(laneLabel(lane));
        }else{
          const transcript:SpeechWord[]=[];
          let offset=0;
          for(const source of project.sources??[project]){
            if(next.segments.some(s=>s.start<offset+source.durationMs&&s.end>offset)){
              const speech=await window.easyshot.studioSpeech(source.id);
              if(!speech.ok) throw Error(t('请检查 Whisper 和原声音轨'));
              transcript.push(...speech.value.map(w=>({...w,start:w.start+offset,end:w.end+offset})));
            }
            offset+=source.durationMs;
          }
          spoken=transcript;
          const words = transcript.filter(w=>next.segments.some(s=>(w.start+w.end)/2>=s.start && (w.start+w.end)/2<s.end));
          for (const action of actions) {
            if (action.kind!=='removeQuote') continue;
            const match=findQuote(words,action.text ?? '');
            if (!match) throw Error(t('未唯一匹配，请在字幕中选句'));
            next.segments=cutGaps(next.segments,[match]);
            labels.push('− “'+match.text+'”');
          }
          const lines=next.segments.flatMap(segment=>sentences(words.filter(w=>(w.start+w.end)/2>=segment.start && (w.start+w.end)/2<segment.end)));
          setRows(lines);
          next.texts = speechCaptions(next,lines,project.video.height,true);
        }
        labels.push(t('字幕')+' × '+next.texts.filter(l=>l.id.startsWith('asr_')).length);
      }
      if (actions.some(a=>a.kind==='zoom')) {
        const zooms = smartMoves(next,project.events);
        if (zooms.length) {
          next.composition ??= defaultRecordingComposition(project.video);
          next.composition.zooms.push(...zooms);
          labels.push(t('智能运镜') + ' × ' + zooms.length);
        } else if (actions.length === 1) throw Error(t('没有可追加的镜头'));
        else labels.push(t('没有可追加的镜头'));
      }
      if(tracking){
        const {trackPeople}=await import('../studio-tracking');
        const count=await trackPeople(project,next,prompt,!!directing&&!timeline.composition?.zooms.length);
        if(!count&&!directing) throw Error(t('未找到可跟踪的人物'));
        labels.push(count?t('人物跟踪')+' × '+count:t('未找到可跟踪的人物'));
      }
      if(soundtrack){
        if(sound.voice&&!description&&!/[“"「]/.test(prompt)){
          const frames=await inspectShots(project,next,model,prompt);
          description=frames[0]?.label??'';
        }
        await score(project.id,next,brief,description,!!music);
        if(sound.music) labels.push(t('配乐'));
        if(sound.voice) labels.push(t('旁白'));
      }
      if(directing||reviewing){
        try{
          const judge=(film:RecordingTimeline,script?:Plot)=>reviewFilm(project,check(film),model,
            script?'Story review. aesthetic '+JSON.stringify({brief:prompt,observations:script.order.map(id=>observations[id-1])}):critique,check);
          let reviewed=await judge(next,plot);
          if(recut){
            const scores=[merit(reviewed.assessment)];
            const original=plot;
            const compared=plot?[{plot,draft:reviewed.draft,score:scores[0]}]:[];
            let winner=0;
            const seen=new Set([JSON.stringify(next.segments)]);
            const beatCount=(film:RecordingTimeline)=>film.segments.slice(1).filter((_,i)=>{
              const ms=timelineDuration({...film,segments:film.segments.slice(0,i+1)});
              return beatGrid.some(b=>Math.abs(ms-b)<=2);
            }).length;
            const followed=(film:RecordingTimeline)=>film.segments.map(s=>
              film.composition?.zooms.some(z=>z.subject&&z.start<s.end&&z.end>s.start));
            const required=followed(next);
            let lastReview=reviewed;
            let lastPlot=plot;
            for(const pass of [1,2]){
              try{
                const variant=lastPlot&&rewrite?await rewrite(pass,lastPlot,
                  JSON.stringify({scores:lastReview.assessment,advice:lastReview.labels.at(-1)})):undefined;
                const alternate=recut(lastReview.assessment,pass,variant);
                const key=JSON.stringify(alternate.segments);
                if(seen.has(key)||alternate.segments.length!==next.segments.length||
                  Math.abs(timelineDuration(alternate)-timelineDuration(next))>40||beatCount(alternate)<beatCount(next)) continue;
                seen.add(key);
                // Keep the exact original soundtrack and regenerate source-timed layers.
                alternate.audio=structuredClone(next.audio);
                alternate.duckMusic=structuredClone(next.duckMusic);
                if(variant&&sound.voice&&!/[“"「]/.test(prompt)){
                  await score(project.id,alternate,brief,variant.lines.join('。'),true);
                }
                const lines=spoken&&alternate.segments.flatMap(s=>sentences(spoken!.filter(w=>(w.start+w.end)/2>=s.start&&(w.start+w.end)/2<s.end)));
                if(lines) alternate.texts=speechCaptions(alternate,lines,project.video.height,true);
                if(tracking){
                  const {trackPeople}=await import('../studio-tracking');
                  await trackPeople(project,alternate,prompt,!timeline.composition?.zooms.length,!!variant);
                  const retained=followed(alternate);
                  if(required.some((tracked,i)=>tracked&&!retained[variant&&original?variant.order.indexOf(original.order[i]):i])) continue;
                }
                const candidate=await judge(alternate,variant);
                lastReview=candidate;lastPlot=variant;
                if(variant) compared.push({plot:variant,draft:candidate.draft,score:merit(candidate.assessment)});
                scores.push(merit(candidate.assessment));
                let preferred=better(reviewed,candidate);
                if(variant&&reviewed.sheet&&candidate.sheet&&eligible(reviewed,candidate)&&
                    merit(candidate.assessment)===merit(reviewed.assessment)){
                  const vote=await window.easyshot.studioCompare(model,[reviewed.sheet,candidate.sheet],prompt);
                  if(vote.ok){
                    preferred=vote.value.winner===2;
                    labels.push('⇄ '+String.fromCharCode(65+winner)+' / '+String.fromCharCode(64+scores.length)+' '+
                      (vote.value.winner?('→ '+String.fromCharCode(65+(preferred?scores.length-1:winner))):'='));
                  }else labels.push('⇄ ⚠');
                }
                if(preferred){
                  reviewed=candidate;winner=scores.length-1;
                  if(variant) plot=variant;
                  if(lines) setRows(lines);
                }
              }catch{
                // A failed render is never eligible. Keep the last independently verified cut.
                if(!labels.includes(t('候选版未完成'))) labels.push(t('候选版未完成'));
                continue;
              }
            }
            if(plot){
              setVersions(compared);
              setStory(plot.lines);
              const idx=labels.findIndex(label=>label.startsWith(t('AI 导演')+' · '));
              if(idx>=0) labels[idx]=t('AI 导演')+' · '+t(plot.kind)+' · '+plot.order.map(n=>'#'+n).join(' → ');
            }
            if(winner){
              const replaceCount=(name:string,count:number)=>{
                const i=labels.findIndex(label=>label.startsWith(name+' × '));
                if(i>=0) labels[i]=name+' × '+count;
              };
              replaceCount(t('音乐卡点'),beatCount(reviewed.draft));
              replaceCount(t('人物跟踪'),reviewed.draft.composition?.zooms.filter(z=>z.subject).length??0);
              replaceCount(t('字幕'),reviewed.draft.texts?.filter(l=>l.id.startsWith('asr_')).length??0);
            }
            labels.push(scores.length===1?t('已保留原方案'):scores.map((score,i)=>(i===winner?'✓ ':'')+String.fromCharCode(65+i)+' '+score).join(' / '));
          }
          next=reviewed.draft;labels.push(...reviewed.labels);
        }catch(e){
          if(!directing) throw e;
          labels.push(t('审片未完成')+' · '+String(e).slice(0,90));
        }
      }
      setBaseDraft(structuredClone(next));
      const validated = check(next);
      if (JSON.stringify(validated) === JSON.stringify(check(timeline))) throw Error(t('当前时间线无需更改'));
      setPlan({ outputSpeech,base:original, next:validated, labels, id:(history.at(-1)?.plan.id ?? 0)+1, parent:current?.id });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const hasSpeedRanges = timeline.segments.some(segment=>segment.speed !== undefined);
  const vision = (/vl|vision|llava|gemma3/i.test(model) && model) || models.find(name=>/qwen.*vl/i.test(name));
  const hasResult = !!(busy || active || shots.length || error || plan);
  useEffect(()=>{ if (resultPane.current) resultPane.current.scrollTop=0; },[busy,manage,active?.id]);
  function resetDraft(reuse = false) {
    if (reuse) setParent(active ? active.parent : parent);
    else { setHistory([]);setParent(undefined);setNotice(''); }
    setStory([]);setVersions([]);setPlan(undefined);setShots([]);setError('');setRequest('');setPrompt(reuse ? submitted : '');setSubmitted('');if (!reuse) pick([]);
    input.current?.focus();
  }
  function errorMessage(message: string) {
    const detail = message.replace(/^Error: /, '');
    if (detail.includes('No speech in selection')) return t('所选片段中未检测到语音');
    if (detail.includes('Install qwen2.5vl:7b')) return t('请在设置中下载视觉模型 qwen2.5vl:7b');
    if (/Ollama (model )?unavailable/.test(detail)) return t('请启动 Ollama 并检查所选模型是否已安装');
    if (detail.includes('Not enough distinct visible scenes')) return t('可用画面不足，请减少镜头数量');
    if (/^(Invalid (act evidence|story shot|shot number|rewrite)|Unknown (chapter|source) shot)/.test(detail)) return t('模型未返回有效方案');
    return detail;
  }
  return <aside className="studio-assist" aria-label={t('AI 剪辑')} onKeyDown={e => {
    e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault();if(libraryOpen)openLibrary(false);else close(); }
  }}>
    <header><Sparkle weight="fill" /><strong>{t('AI 剪辑')}</strong>
      <button title={t('本地模型')} aria-label={t('本地模型')} aria-pressed={manage} disabled={busy} onClick={()=>{openLibrary(false);setManage(!manage);}}><Cpu/>{t('模型')}</button>
      <button aria-label={t('关闭')} onClick={close}><X /></button>
    </header>
    {manage && <StudioModels refresh={scan} choose={name=>{setOnline(false);setModel(name);setManage(false);}}/>}
    <fieldset hidden={manage} disabled={busy || disabled}>
      {!!history.length && !stale && <div ref={historyBar} className="assist-history" aria-label={t('方案版本')}>
        {history.map(turn=><button key={turn.plan.id} title={turn.request} aria-pressed={turn.plan.id===current?.id}
          onClick={()=>restore(turn)}>V{turn.plan.id}</button>)}
      </div>}
      <div className="assist-feed" ref={resultPane} aria-live="polite">
      {voicePanel && <VoiceLibrary chat film={timeline} head={head} id={project.id}/>}
      {notice && <p className="assist-note" role="status">{notice}</p>}
      {!busy&&!stale&&<SpeechSource film={timeline} source={speechSource}/>}
      {voiceNote&&<small>{voiceNote}</small>}
      {!!lineage.length && !stale && <details className="assist-thread" key={current?.id}>
        <summary>{t('前面的指令（{count}）',{count:lineage.length})}</summary>
        {lineage.map(turn=><button key={turn.plan.id} onClick={()=>restore(turn)}>
          <span>V{turn.plan.id}</span><span>{turn.request}</span>
        </button>)}
      </details>}
      {current && <div className="assist-base">{active ? (active.parent ? t('由 V{from} 调整 · V{to}',{from:active.parent,to:active.id}) : t('方案 V{number}',{number:active.id})) : t('基于 V{number}',{number:current.id})}</div>}
      {hasResult && request && <div className="assist-request">{request}</div>}
      {!hasResult && !stale && <>
        <h3>{t('想怎么剪这段视频？')}</h3>
        <p>{t('可以继续修改草稿，或选择旧版本重新调整。应用后才会更改时间线。')}</p>
        {scanned && !model && !online && <p className="assist-offline">{t('本地模型未连接。可使用快捷操作，或打开模型设置。')}</p>}
        <div className="assist-actions">
          {shortcuts.map((item,i)=>{
            const Icon = [Waveform,VideoCamera,Subtitles,Gauge][i];
            const reason=(item.kind==='silence'||item.kind==='subtitles'&&speechSource.missing)&&selected==='original'?audioHint:item.kind==='speed'&&hasSpeedRanges?t('请先移除变速区间'):'';
            return <button key={item.kind} disabled={!!reason} onClick={()=>prepare(item)}><Icon size={17}/><span>{item.label}</span>
              <small>{reason || [t(selected==='original'?'剪掉原声静音段':'剪掉所选音轨停顿'),t('自动添加缩放'),t('需要 Whisper'),t('整段加速')][i]}</small>
            </button>;
          })}
        </div>
        <div className="assist-vision">
          <button title={t('搜索或浏览采样画面')} disabled={!vision} onClick={inspect}><Eye/>{t('分析画面')}</button>
          <button title={t('按描述选镜并编排初稿')} disabled={!vision} onClick={()=>prepare(undefined,true)}><FilmSlate/>{t('AI 导演')}</button>
        </div>
        <p>{vision ? t('抽样分析画面，可能漏掉短镜头。使用 {name}。',{name:vision}) : t('请在模型中安装视觉模型，以分析画面和选镜。')}</p>
        <details className="assist-help"><summary>{t('支持哪些指令？')}</summary>
          <p>{t('本次会话保留最近 12 版。新指令会清空草稿，应用方案后可通过时间线撤销。')}</p>
          <p>{t('可以整段变速、静音、倒放，或在播放头加文字。已有变速区间时，请先移除区间再整段变速。')}</p>
          <p>{t('选择要分析的音轨，再生成字幕或精简停顿。转写需要本地 Whisper。')}</p>
          <p>{t('画面分析可按关键词找镜头。AI 导演用已有素材生成剪辑初稿，人物和动作需要人工核对。')}</p>
        </details>
      </>}
      {!!shots.length && <div className="assist-shots">{shots.map((shot,i)=><button key={shot.at} title={shot.label+(shot.quality===undefined?'':' · ◇ '+shot.quality+'/100')+' · '+(shot.at/1000).toFixed(1)+'s'} onClick={()=>seek(shot.at)}>
        <img src={shot.image} alt={shot.label}/><span>#{i+1} {shot.label}</span></button>)}</div>}
      {busy ? <div className="assist-working">{t('正在处理素材…')}<progress aria-label={t('生成方案')} /></div> : active ? <>
        <strong>{t('剪辑方案')}</strong>
        {active.parent && <p className="assist-state">{currentSettings}</p>}
        <div className="assist-summary">{active.parent ? t('本次调整')+' · ' : ''}{active.labels.join('  ·  ')}</div>
        {!!story.length&&<details className="assist-library"><summary>{t('分镜')} · {story.length}</summary>
          {versions.length>1&&<div className="assist-versions">{versions.map(({plot,draft,score},i)=><button key={plot.kind}
            data-selected={plot.lines===story} data-shots={plot.order.join(',')} title={plot.lines.join(' · ')} onClick={()=>preview(draft)}>
            <Play />{String.fromCharCode(65+i)} {t(plot.kind)} · {score}
          </button>)}</div>}
          <small>{t('AI 可能误判人物动作。使用旁白前，请逐镜核对原片。')}</small>
          <ol>{story.map((line,i)=><li key={i}>{line}</li>)}</ol>
        </details>}
        {active.next.texts?.some(layer=>!original.texts?.some(old=>old.id===layer.id && old.text===layer.text)) &&
          <p>{t('应用后，可在文字轨道逐段编辑内容和时间。')}</p>}
        {rows && <div className="assist-script" aria-label={t('文字稿')}>
          {rows.map((row,i)=><div key={i} data-cut={excluded.includes(i)}>
            <button title={t('定位原片')} onClick={()=>seek(active.outputSpeech?timelineSourceTime(baseDraft??timeline,row.start):row.start)}>{(row.start/1000).toFixed(1)}s</button>
            <input aria-label={t('字幕')+' '+(i+1)} maxLength={120} value={row.text} disabled={excluded.includes(i)}
              onChange={e=>updateTranscript(rows.map((r,j)=>j===i?{...r,text:e.target.value}:r),excluded)} />
            <button title={t('剪掉此句')} aria-label={t('剪掉此句')+' '+(i+1)} aria-pressed={excluded.includes(i)}
              onClick={()=>updateTranscript(rows,excluded.includes(i)?excluded.filter(n=>n!==i):[...excluded,i])}><Trash /></button>
          </div>)}
        </div>}
        <footer><span>{(timelineDuration(original)/1000).toFixed(1)}s → {(timelineDuration(active.next)/1000).toFixed(1)}s</span>
          <button disabled={!!error} onClick={()=>preview(active.next)}><Play />{t('预览')}</button>
          <button className="send" disabled={!!error} onClick={()=>{apply(active.next);close();}}><Check />{t('应用方案')}</button>
        </footer>
      </> : null}
      {error && <small role="alert">{errorMessage(error)}</small>}
      {stale && <small role="alert">{t('时间线已更新，请重试')}</small>}
      {!busy && (hasResult || stale || history.length>0) && <div className="assist-retry">
        {submitted && !stale && <button onClick={()=>resetDraft(true)}>{t('修改指令')}</button>}
        <button title={t('清空本次会话的草稿')} onClick={()=>resetDraft()}>{t('新指令')}</button>
      </div>}
      </div>
      {libraryOpen&&!project.sources&&!stale&&!busy&&<section ref={picker} className="assist-clip-picker" aria-label={t('添加素材')}>
        <header><strong>{t('添加素材')}</strong><button onClick={()=>openLibrary(false)}>{t('确认选择')}</button></header>
        <p>{t('选择额外素材会用原片新建合并项目，不继承当前草稿。')}</p>
        <div className="assist-clip-list">{candidates.map(c=><label key={c.id}>
          <input type="checkbox" checked={picked.includes(c.id)} disabled={!picked.includes(c.id)&&picked.length>=15}
            onChange={e=>pick(e.target.checked?[...picked,c.id]:picked.filter(id=>id!==c.id))}/>
          <span>{c.name||formatDate(c.createdAt)+' · '+formatTime(c.createdAt)}</span>
          <time>{Math.floor(c.durationMs/60000)}:{String(Math.floor(c.durationMs/1000)%60).padStart(2,'0')}</time>
        </label>)}</div>
        {picked.length>0&&<button disabled={dirty} onClick={async()=>{
          openLibrary(false);setBusy(true);
          try{await merge([project.id,...picked]);}catch(e){setError(String(e));}finally{setBusy(false);}
        }}>{dirty?t('请先保存'):t('与当前原片合并')}</button>}
      </section>}
      <div className="assist-composer">
      <div className="assist-input">
        <textarea onFocus={()=>openLibrary(false)} ref={input} aria-label={t('剪辑指令')} rows={2} maxLength={800} disabled={stale} placeholder={current ? t('继续调整 V{number}，例如“再把原声静音”',{number:current.id}) : (model || online) ? t('例如，整段加速到 1.5 倍并静音') : t('启动 Ollama 或使用上方快捷操作')}
          value={prompt} onChange={e=>{setPrompt(e.target.value);setNotice('');if (!active && !stale) {setShots([]);setRequest('');setError('');}}}
          onKeyDown={e=>{if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !busy && canSubmit) {e.preventDefault();void prepare();}}}/>
        <button className="send" disabled={stale || !!(active && error && !command) || !canSubmit} aria-label={t('生成方案')} onClick={()=>prepare()}><ArrowUp weight="bold" /></button>
      </div>
      {online && api && <small>{t('仅指令和近期方案摘要发送至 {name}。画面与转写仍在本地处理。',{name:api.base})}</small>}
      <div className="assist-model-row">
        {!project.sources&&!stale&&candidates.length>0&&<button className="assist-attach" title={t('添加素材')}
          aria-label={t('添加素材')} aria-description={picked.length?t('已选 {count} 条素材',{count:picked.length}):undefined} aria-expanded={libraryOpen} onClick={()=>openLibrary(!libraryOpen)}>
          <Paperclip size={16}/>{picked.length>0&&<span>{picked.length}</span>}
        </button>}
        <Cpu size={15}/>
      {models.length || api ? <select title={t('剪辑模型')} aria-label={api?t('剪辑模型'):"Ollama"} value={online?"@api":model} disabled={busy} onChange={e=>{
        setOnline(e.target.value==='@api');
        if(e.target.value==='@api') return;
        setModel(e.target.value);localStorage.setItem('studio.model',e.target.value);
      }}>{!models.length && <option value="">{t('本地快捷操作')}</option>}
      {api && !brief && <option value="@api">API · {api.model}</option>}{models.map(item => <option key={item}>{item}</option>)}</select>
      : <button onClick={()=>setManage(true)}>{t('选择模型')}</button>}
      </div>
      </div>
    </fieldset>
  </aside>;
}
