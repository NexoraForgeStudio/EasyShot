import type {RecordingTimeline,SpeechLane,SpeechTrackInput,SpeechWord} from './model.ts';
import {recordingAudioParts} from './recording-post.ts';
import {recordingSegmentSpeed,timelineDuration} from './recording-timeline.ts';
import {sentences,speechCaptions} from './recording-speech.ts';
import {cutGaps,type Gap} from './recording-silence.ts';
import {t} from './messages/index.ts';

export function laneInput(timeline:RecordingTimeline,kind:SpeechLane):SpeechTrackInput|undefined{
  if(kind==='original')return;
  if(!timeline.audio?.[kind])throw Error(t('请选择已有音轨'));
  return {kind,audio:timeline.audio,duration:timelineDuration(timeline)};
}
export function laneSentences(film:RecordingTimeline,lane:Exclude<SpeechLane,'original'>,words:SpeechWord[]){
  return recordingAudioParts(film.audio,lane).sort((a,b)=>a.start-b.start).flatMap(part=>{
    const end=Math.min(timelineDuration(film),part.start+part.duration);
    const selected=words.filter(w=>(w.start+w.end)/2>=part.start&&(w.start+w.end)/2<end);
    return sentences(selected.map(w=>({...w,start:Math.max(w.start,part.start),end:Math.min(w.end,end)})));
  });
}
export function outputCaptions(film:RecordingTimeline,lines:SpeechWord[],height:number){
  // Additional tracks already use rendered time. Never apply video speed a second time.
  return speechCaptions({...film,segments:[{start:0,end:timelineDuration(film)}],speed:1,repeat:1,reverse:false},lines,height,true);
}
export function laneGaps(film:RecordingTimeline,kind:SpeechLane,ranges:Gap[],activity:Gap[]){
  if(kind==='original')return ranges;
  const parts=recordingAudioParts(film.audio,kind);
  const start=Math.min(...parts.map(p=>p.start)),end=Math.min(timelineDuration(film),Math.max(...parts.map(p=>p.start+p.duration)));
  // Ignore lead-in and tail silence. A later voiceover may only cover part of the film.
  if(!activity.length)return [];
  return ranges.filter(g=>g.start>Math.max(start,activity[0].start)&&g.end<Math.min(end,activity.at(-1)!.end));
}
export function rippleTime(time:number,gaps:Gap[]){
  return time-gaps.reduce((sum,g)=>sum+Math.max(0,Math.min(time,g.end)-g.start),0);
}
function keep(start:number,end:number,gaps:Gap[]){
  return cutGaps([{start,end}],gaps);
}
export function rippleCut(film:RecordingTimeline,cuts:Gap[]){
  if(!cuts.length)return structuredClone(film);
  if(film.track?.locked||film.audioTrack?.locked||film.videoTrack?.locked)throw Error(t('请先解锁相关轨道'));
  if((film.repeat??1)>1)throw Error(t('按附加音轨剪辑前请关闭循环'));
  const next=structuredClone(film),total=timelineDuration(film);
  const gaps=[...cuts].sort((a,b)=>a.start-b.start);
  let elapsed=0;
  next.segments=film.segments.flatMap(segment=>{
    const rate=recordingSegmentSpeed(film,segment),before=elapsed;
    elapsed+=(segment.end-segment.start)/rate;
    const source=(at:number)=>Math.round(segment.start+(at-before)*rate);
    const local=gaps.map(g=>film.reverse?{start:source(total-g.end),end:source(total-g.start)}:{start:source(g.start),end:source(g.end)});
    return cutGaps([segment],local).map(piece=>{
      if(segment.animation){
        const fadeIn=piece.start===segment.start&&segment.animation.fadeIn;
        const fadeOut=piece.end===segment.end&&segment.animation.fadeOut;
        piece.animation=fadeIn||fadeOut?{...segment.animation,fadeIn,fadeOut}:undefined;
      }
      return piece;
    });
  });
  if(!next.segments.length)throw Error(t('至少保留一段'));
  const duration=timelineDuration(next);
  if(Math.abs(duration-rippleTime(total,gaps))>2)throw Error(t('剪切点太靠近片段边界，请调整区间'));
  const at=(ms:number)=>Math.min(duration,rippleTime(ms,gaps));
  function shift<T extends Gap>(layers:T[]){
    return layers.map(l=>({...l,start:at(l.start),end:at(l.end)})).filter(l=>l.end-l.start>=100);
  }
  if(next.texts){next.texts=shift(next.texts);if(!next.texts.length)delete next.texts;}
  if(next.elements){next.elements=shift(next.elements);if(!next.elements.length)delete next.elements;}
  if(next.videoOverlays){next.videoOverlays=shift(next.videoOverlays);if(!next.videoOverlays.length)delete next.videoOverlays;}
  const audio=next.audio;
  if(audio){
    audio.fadeIn=Math.min(audio.fadeIn,duration);
    audio.fadeOut=Math.min(audio.fadeOut,duration-audio.fadeIn);
    for(const kind of ['voiceover','music'] as const){
      const clip=audio[kind];
      if(!clip)continue;
      const key=kind==='music'?'musicParts':'voiceoverParts';
      const parts=recordingAudioParts(audio,kind).flatMap((part,i)=>{
        const end=Math.min(total,part.start+part.duration);
        return keep(part.start,end,gaps).map((piece,j)=>{
          const start=at(piece.start),length=at(piece.end)-start;
          const fadeIn=piece.start===part.start?Math.min(length,part.fadeIn):0;
          const fadeOut=piece.end===end?Math.min(length-fadeIn,part.fadeOut):0;
          return {id:kind+'_'+i+'_'+j,start,duration:length,offset:part.offset+piece.start-part.start,fadeIn,fadeOut,volume:part.volume};
        });
      }).filter(p=>p.duration>=100);
      if(!parts.length){delete audio[key];delete audio[kind];if(kind==='music')delete next.duckMusic;continue;}
      audio[key]=parts;
      const {start,offset,fadeIn,fadeOut}=parts[0];
      Object.assign(clip,{start,offset,fadeIn,fadeOut});
    }
  }
  return next;
}
