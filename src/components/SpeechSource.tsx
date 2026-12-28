import type {RecordingTimeline,SpeechLane} from '../shared/model';
import {t} from '../shared/messages';

export type SpeechChoice={selected?:SpeechLane;choose:(kind:SpeechLane)=>void;missing:boolean};
export function selectedLane(film:RecordingTimeline,source:SpeechChoice){
  if(source.selected==='original'&&!source.missing)return 'original';
  if(source.selected&&source.selected!=='original'&&film.audio?.[source.selected])return source.selected;
  if(!source.missing)return 'original';
  return film.audio?.voiceover?'voiceover':film.audio?.music?'music':'original';
}
export function laneLabel(lane:SpeechLane){
  return t(lane==='original'?'视频原声':lane==='voiceover'?'旁白轨':'配乐轨');
}
export function SpeechSource({film,source,manual=false}:{film:RecordingTimeline;source:SpeechChoice;manual?:boolean}){
  if(!film.audio?.voiceover&&!film.audio?.music)return null;
  return <label className="speech-source">
    {t(manual?'停顿检测音轨':'字幕与停顿音轨')}
    <select value={selectedLane(film,source)} aria-label={t('分析音轨')} onChange={e=>source.choose(e.target.value as SpeechLane)}>
      {!source.missing&&<option value="original">{laneLabel('original')}</option>}
      {film.audio?.voiceover&&<option value="voiceover">{laneLabel('voiceover')}</option>}
      {film.audio?.music&&<option value="music">{laneLabel('music')}</option>}
    </select>
  </label>;
}
