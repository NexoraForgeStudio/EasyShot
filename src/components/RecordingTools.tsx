import { useEffect, useRef, useState, type RefObject } from 'react';
import { SpeechSource,selectedLane,type SpeechChoice } from './SpeechSource';
import { laneInput,laneGaps,rippleCut } from '../shared/speech-track';
import { timelineSourceTime } from '../shared/recording-timeline';
import { VoiceLibrary } from './VoiceLibrary';
import { StudioVoice } from './StudioVoice';
import { StudioAssets } from './StudioAssets';
import { SquaresFour, Aperture, Camera, Copy, ClipboardText, Snowflake, Trash, PaintBrush, BoundingBox, FloppyDisk, MusicNotesPlus, Scissors, SlidersHorizontal, ImageSquare } from '@phosphor-icons/react';
import type { RecordingTimeline, RecordingElementLayer } from '../shared/model';
import { timelineDuration } from '../shared/recording-timeline';
import { cutGaps, type Gap } from '../shared/recording-silence';
import { t } from '../shared/messages';

type Props = {
  speechSource:SpeechChoice; audioHint:string; voiceTab:boolean; audioTab: boolean; onAudioTab: (on: boolean) => void;
  timeline: RecordingTimeline; id: string; locked: boolean; compound: boolean; head: number;
  video: RefObject<HTMLVideoElement | null>; guides: boolean; setGuides: (on: boolean) => void;
  selection?: { kind: 'text' | 'element' | 'video'; id: string }; selected: number;
  apply: (next: RecordingTimeline) => void; seek: (time: number) => void; select: (id: string) => void;
};
const storage = 'easyshot.studio.styles.v1';
function projectStyle(value: Pick<RecordingTimeline, 'cursor' | 'clickAppearance' | 'shortcutAppearance' | 'adjust' | 'composition'>) {
  const { cursor, clickAppearance, shortcutAppearance, adjust, composition } = value;
  return { cursor, clickAppearance, shortcutAppearance, adjust, composition: composition && { ...composition, zooms: [] } };
}
type Preset = { name: string; style: ReturnType<typeof projectStyle> };
function readPresets(): Preset[] {
  try {
    const items = JSON.parse(localStorage.getItem(storage) ?? '[]');
    return Array.isArray(items) ? items.filter(item => typeof item?.name === 'string' && item.style) : [];
  } catch { return []; }
}
function properties(value: RecordingTimeline, selection: Props['selection'], selected: number) {
  const layer = selection && (selection.kind === 'text' ? value.texts : selection.kind === 'video' ? value.videoOverlays : value.elements)?.find(item => item.id === selection.id);
  if (!layer) {
    const segment = value.segments[selected];
    return segment && { kind: 'clip' as const, patch: { animation: segment.animation, speed: segment.speed } };
  }
  const { x, y, opacity } = layer;
  if ('text' in layer) {
    const { size, font, weight, italic, align, color, background, animation } = layer;
    return { kind: 'text' as const, patch: { x, y, opacity, size, font, weight, italic, align, color, background, animation } };
  }
  const { width, height } = layer;
  if ('asset' in layer) return { kind: 'video' as const, patch: { x, y, width, height, opacity } };
  const { rotation, color, animation } = layer;
  return { kind: 'element' as const, patch: { x, y, width, height, opacity, rotation, color, animation } };
}

export function RecordingTools({ speechSource,audioHint,voiceTab, audioTab, onAudioTab, timeline, id, head, locked, compound, video, guides, setGuides, selection, selected, apply, seek, select }: Props) {
  const [section, setSection] = useState<'picture' | 'style' | 'assets'>('picture');
  const panel = audioTab ? 'audio' : section;
  const [status, setStatus] = useState(''), [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(2), [radius, setRadius] = useState(22);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 4500);
    return () => clearTimeout(timer);
  }, [status]);
  const thumbnail = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const source = video.current, canvas = thumbnail.current;
    if (!source || !canvas) return;
    function draw() {
      if (source && canvas && source.readyState >= 2) canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
    }
    draw();
    source.addEventListener('loadeddata', draw);
    source.addEventListener('seeked', draw);
    source.addEventListener('timeupdate', draw);
    return () => {
      source.removeEventListener('loadeddata', draw);
      source.removeEventListener('seeked', draw);
      source.removeEventListener('timeupdate', draw);
    };
  }, [video, timeline.source, locked, panel]);
  const [point, setPoint] = useState({ x: .5, y: .5 });
  const [presets, setPresets] = useState(readPresets), [name, setName] = useState('');
  const [db, setDb] = useState(-40), [minimum, setMinimum] = useState(800);
  const [analysis, setAnalysis] = useState<{ key: string; gaps: (Gap & { checked: boolean })[] }>();
  const lane=selectedLane(timeline,speechSource);
  const key = JSON.stringify([timeline.segments,timeline.speed,timeline.reverse,timeline.repeat,lane,laneInput(timeline,lane),db,minimum]);
  const gaps = analysis?.key === key ? analysis.gaps : undefined;
  const chosen = gaps?.filter(gap => gap.checked) ?? [];
  const target = properties(timeline, selection, selected);
  const [copied, setCopied] = useState<typeof target>();
  const blocked = timeline.track?.locked || compound;
  const audio = timeline.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 };
  async function run(fn: () => void | Promise<void>) {
    setBusy(true); setStatus('');
    try { await fn(); } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  function save(items: Preset[]) {
    localStorage.setItem(storage, JSON.stringify(items));
    setPresets(items);
  }
  function paste() {
    if (!target || target.kind !== copied?.kind) return;
    const update = <T extends { id: string }>(layers?: T[]) => layers?.map(item => item.id === selection?.id ? { ...item, ...copied.patch } : item);
    if (copied.kind === 'clip') apply({ ...timeline, segments: timeline.segments.map((item, index) => index === selected ? { ...item, ...copied.patch } : item) });
    else if (copied.kind === 'text') apply({ ...timeline, texts: update(timeline.texts) });
    else if (copied.kind === 'video') apply({ ...timeline, videoOverlays: update(timeline.videoOverlays) });
    else apply({ ...timeline, elements: update(timeline.elements) });
    setStatus(t('已粘贴属性'));
  }
  function insert(spot: boolean) {
    const source = video.current;
    if (!source?.videoWidth || source.seeking) throw Error(t('请等待画面加载'));
    const canvas = document.createElement('canvas');
    const crop = timeline.crop ?? { x: 0, y: 0, width: source.videoWidth, height: source.videoHeight };
    const geometry = timeline.geometry;
    const angle = geometry?.rotation ?? 0, swap = angle % 180 !== 0;
    const ratio = Math.min(1, (spot ? 1440 : 2560) / Math.max(crop.width, crop.height));
    canvas.width = Math.round((swap ? crop.height : crop.width) * ratio);
    canvas.height = Math.round((swap ? crop.width : crop.height) * ratio);
    const { width, height } = canvas, ctx = canvas.getContext('2d')!;
    if (spot) {
      ctx.fillStyle = 'rgba(0,0,0,.68)'; ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'destination-out';
      const r = Math.min(width, height) * radius / 100;
      const gradient = ctx.createRadialGradient(width * point.x, height * point.y, r * .86, width * point.x, height * point.y, r);
      gradient.addColorStop(0, 'black'); gradient.addColorStop(1, 'transparent');
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height);
    } else {
      ctx.translate(width / 2, height / 2);
      ctx.rotate(angle * Math.PI / 180);
      ctx.scale(geometry?.flipHorizontal ? -1 : 1, geometry?.flipVertical ? -1 : 1);
      const w = swap ? height : width, h = swap ? width : height;
      ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, -w/2, -h/2, w, h);
    }
    const start = Math.round(head), end = Math.min(timelineDuration(timeline), start + seconds * 1000);
    const layer: RecordingElementLayer = { id: crypto.randomUUID(), kind: 'image', start, end, x: .5, y: .5, width: 1, height: 1,
      rotation: 0, color: '#ffffff', opacity: 100, image: { width, height, name: spot ? t('聚光灯') : t('定格帧'), dataUrl: canvas.toDataURL(spot ? 'image/png' : 'image/jpeg', .94) } };
    apply({ ...timeline, elements: [...timeline.elements ?? [], layer] });
    select(layer.id);
    setStatus(t('已添加到元素轨道'));
  }
  async function screenshot() {
    const canvas = document.querySelector<HTMLCanvasElement>('.studio-live-canvas');
    if (!canvas || !video.current?.videoWidth || video.current.seeking) throw Error(t('请等待画面加载'));
    const png = canvas.toDataURL();
    const result = await window.easyshot.retainImage(png, t('播放头截图'));
    if (!result.ok) throw Error(result.error);
    const copy = await window.easyshot.copyImage(png);
    if (!copy.ok) throw Error(copy.error);
    setStatus(t('已复制并存入截图库'));
  }
  async function analyze(selected:typeof lane='original') {
    const result = await window.easyshot.analyzeRecording(id, db, minimum,laneInput(timeline,selected));
    if (!result.ok) throw Error(t('无法分析所选音轨'));
    return result.value;
  }
  async function detect() {
    const { silence: ranges,activity } = await analyze(lane);
    if(!activity.length){setAnalysis(undefined);setStatus(t('所选音轨全程静音，未剪切。'));return;}
    const gaps = lane!=='original'?laneGaps(timeline,lane,ranges,activity).map(g=>({...g,checked:true})):timeline.segments.flatMap(segment => ranges.map(range => ({
      start: Math.max(range.start, segment.start), end: Math.min(range.end, segment.end), checked: true
    })).filter(range => range.end - range.start >= 100));
    setAnalysis({ key, gaps: gaps.sort((a,b) => a.start - b.start) });
    if (!gaps.length) setStatus(t('未检测到静音区间'));
  }
  if(voiceTab) return <fieldset className="studio-kit studio-voice-panel" disabled={locked || busy}>
      <VoiceLibrary id={id} film={timeline} head={head} apply={apply}/>
      <StudioVoice locked={!!timeline.audioTrack?.locked} generate={(_text,options)=>run(async()=>{
        const result=options ? await window.easyshot.studioTTS(id,options) : await window.easyshot.importRecordingMusic(id);
        if(!result.ok) throw Error(options ? t('配音失败，请检查服务、音色和凭据。') : result.error);
        if(!result.value)return;
        const asset=result.value, duration=timelineDuration(timeline);
        if(asset.durationMs>duration) throw Error(t('旁白过长，请缩短文案或延长成片'));
        const start=Math.max(0,Math.min(Math.round(head),duration-asset.durationMs));
        apply({...timeline,audio:{...audio,voiceoverParts:undefined,voiceover:{asset,start,offset:0,volume:1,fadeIn:0,fadeOut:0}}});
      })}/>
      {status && <output role="status">{status}</output>}
  </fieldset>;
  return <fieldset className="studio-kit" disabled={locked || busy}>
    <div className="kit-actions" role="group" aria-label={t('编辑工具')}>
      <button aria-label={t('播放头截图')} title={t('复制当前画面并保存到截图库')} disabled={compound} onClick={() => run(screenshot)}><Camera /></button>
      <button aria-label={t('定格帧')} title={t('定格覆盖原片画面，保留声音与总时长。')} disabled={compound} onClick={() => run(() => insert(false))}><Snowflake /></button>
      <button aria-label={t('画布居中吸附与辅助线')} title={t('移动画面时显示居中辅助线并自动吸附')} aria-pressed={guides} onClick={() => setGuides(!guides)}><BoundingBox /></button>
      <i aria-hidden="true" />
      <button aria-label={t('复制属性')} title={t('复制所选片段或图层的样式')} disabled={!target} onClick={() => {setCopied(target); setStatus(t('已复制，选择同类片段后粘贴'));}}><Copy /></button>
      <button aria-label={t('粘贴属性')} title={t('将已复制的样式应用到同类片段或图层')} disabled={!target || target.kind !== copied?.kind || (target.kind === 'clip' && timeline.track?.locked) || (target.kind === 'video' && timeline.videoTrack?.locked)} onClick={() => run(paste)}><ClipboardText /></button>
    </div>
    <div className="kit-switch" role="group" aria-label={t('编辑设置')}>
      {([
        ['picture', t('画面'), <ImageSquare />],
        ['assets', t('素材'), <SquaresFour />],
        ['style', t('模板'), <PaintBrush />],
      ] as const).map(([key, label, icon]) => <button key={key} aria-pressed={panel === key}
        onClick={() => { setSection(key);onAudioTab(false); setStatus(''); }}>{icon}{label}</button>)}
    </div>
    <section hidden={panel !== 'picture'}>
      <button className="kit-focus" title={t('点击定位光圈')} aria-label={t('点击定位光圈')} style={{ aspectRatio: (video.current?.videoWidth || 16) / (video.current?.videoHeight || 9) }}
        onKeyDown={event => {
          if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) return;
          event.preventDefault();event.stopPropagation();
          const step = event.shiftKey ? .1 : .01;
          const shift = (n: number) => Math.max(0, Math.min(1, n));
          setPoint(({ x,y }) => ({ x: shift(x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0)),
            y: shift(y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)) }));
        }}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          setPoint(event.detail ? { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height } : { x: .5, y: .5 });
        }}>
        <canvas ref={thumbnail} width={480} height={270} />
        <i style={{ left: point.x*100+'%', top: point.y*100+'%', height: radius*2+'%' }} />

      </button>
      <label>{t('半径')}<input type="range" min="6" max="65" value={radius} onChange={e => setRadius(+e.target.value)} />{radius}%</label>
      <label>{t('图层时长')}<input type="range" min=".5" max="10" step=".5" value={seconds} onChange={e => setSeconds(+e.target.value)} />{seconds}s</label>
      <button className="kit-primary" disabled={compound} onClick={() => run(() => insert(true))}><Aperture />{t('聚光灯')}</button>
    </section>
    {panel==='assets' && <StudioAssets size={{width:video.current?.videoWidth||1280,height:video.current?.videoHeight||720}} timeline={timeline} head={head} run={run} apply={apply} select={select} audio={()=>onAudioTab(true)}/>}
    <section hidden={panel !== 'style'} title={t('模板保存背景、画幅、调色及鼠标样式。')}>
      <div><input placeholder={t('模板名称')} maxLength={32} value={name} onChange={e => setName(e.target.value)} />
        <button title={t('保存')} aria-label={t('保存')} disabled={!name.trim() || presets.some(p => p.name === name.trim())} onClick={() => run(() => { save([...presets, { name: name.trim(), style: projectStyle(timeline) }]); setName(''); })}><FloppyDisk /></button></div>
      {!!presets.length && <article>{presets.map(p => <div key={p.name}><button onClick={() => run(() => {
        const composition = p.style.composition;
        apply({ ...timeline, ...projectStyle(p.style), composition: composition ? { ...composition, zooms: timeline.composition?.zooms ?? [] } : timeline.composition?.zooms.length ? { ...timeline.composition, enabled: false } : undefined });
        setStatus(t('已应用模板'));
      })}>{p.name}</button><button aria-label={t('删除模板') + p.name} onClick={() => run(() => save(presets.filter(item => item !== p)))}><Trash /></button></div>)}</article>}
    </section>
    <section hidden={panel !== 'audio'}>
      <button className="studio-import-music" disabled={timeline.audioTrack?.locked} onClick={() => run(async () => {
        const result = await window.easyshot.importRecordingMusic(id);
        if (!result.ok) throw Error(result.error);
        if (result.value) apply({ ...timeline, audio: { ...audio, musicParts: undefined, music: { asset: result.value, volume: .3, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 } } });
      })}><MusicNotesPlus />{audio.music ? audio.music.asset.name : t('导入配乐')}</button>
      <label title={t('原声活跃或旁白播放时自动压低配乐。')}>{t('配乐自动避让')}<input type="checkbox" disabled={!audio.music || timeline.audioTrack?.locked || (!!audioHint&&!timeline.duckMusic)} checked={!!timeline.duckMusic} onChange={e => run(async () => {
        if (!e.target.checked) return apply({ ...timeline, duckMusic: undefined });
        const { activity } = await analyze();
        apply({ ...timeline, duckMusic: activity });
      })} /></label>
      <details><summary><SlidersHorizontal />{t('静音检测')}</summary>
      <label>{t('静音阈值')}<input type="range" min="-60" max="-20" value={db} onChange={e => setDb(+e.target.value)} />{db} dB</label>
      <label>{t('最短停顿')}<input type="range" min="400" max="3000" step="100" value={minimum} onChange={e => setMinimum(+e.target.value)} />{minimum/1000}s</label>
      </details>
      <SpeechSource manual film={timeline} source={speechSource}/>
      {lane==='original'&&audioHint && <small>{audioHint}</small>}
      <button className="kit-primary" disabled={lane==='original'?blocked||!!audioHint:!!(timeline.track?.locked||timeline.audioTrack?.locked)} onClick={() => run(detect)}><Scissors />{t(lane==='original'?'检测原声静音区间':'检测所选音轨停顿')}</button>
      {!!gaps?.length && <>
        <small>{t(lane==='original'?'点击时间定位。仅剪主轨，叠加层保留原时间。':'剪辑后同步移动画面、音频和字幕。')}</small>
        <article>{gaps.map((gap,i) => <div key={gap.start}><input type="checkbox" aria-label={t('删除区间') + (i+1)} checked={gap.checked} onChange={() => setAnalysis({ key, gaps: gaps.map(item => item === gap ? { ...item, checked: !item.checked } : item) })} />
          <button onClick={() => seek(lane==='original'?gap.start:timelineSourceTime(timeline,gap.start))}>{(gap.start/1000).toFixed(2)} – {(gap.end/1000).toFixed(2)} s</button></div>)}</article>
        <button disabled={(lane==='original'?blocked:!!timeline.track?.locked) || !chosen.length} onClick={() => run(() => apply(lane==='original'?{ ...timeline, segments: cutGaps(timeline.segments, chosen) }:rippleCut(timeline,chosen)))}>{t('删除所选静音')} · {chosen.length}</button>
      </>}
    </section>
    {status && <output role="status">{status}</output>}
  </fieldset>;
}
