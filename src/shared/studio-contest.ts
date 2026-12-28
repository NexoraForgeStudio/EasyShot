import type {RecordingTimeline} from './model.ts';
import {timelineDuration,recordingPlaybackSegments,recordingSegmentSpeed} from './recording-timeline.ts';

export type Assessment={storytelling?:number;composition:number;coherence:number;issue:string;warnings:number;black:number;gaps:number;drift:number;freeze:boolean};
type Film={draft:RecordingTimeline;assessment:Assessment};
export function merit(a:Assessment){
  const penalty=(a.issue==='clear'?0:16)+Math.min(24,a.warnings*8)+(a.freeze?12:0);
  const score=a.storytelling===undefined?a.composition*9+a.coherence*11:
    a.composition*5+a.coherence*7+a.storytelling*8;
  return Math.max(0,Math.round(score-penalty));
}
export function eligible(a:Film,b:Film){
  const old=a.assessment,next=b.assessment;
  if(next.black>old.black||next.gaps>old.gaps||next.drift>Math.max(80,old.drift)||
    next.warnings>old.warnings||(!old.freeze&&next.freeze)||
    (old.issue==='clear'&&next.issue!=='clear')||
    Math.abs(timelineDuration(a.draft)-timelineDuration(b.draft))>40) return false;
  return true;
}
export function better(a:Film,b:Film){
  return eligible(a,b)&&merit(b.assessment)>merit(a.assessment);
}

export function recutWeights(weights:number[],review:Assessment,pass:number){
  const emphasis=Math.min(review.coherence,review.storytelling??5)<4?1.55:1.3;
  return weights.map((weight,i)=>{
    if(pass===1) return weight*(i===0?emphasis:i===weights.length-1 ? .8 : 1);
    return weight*(i===0 ? .72 : i===weights.length-1 ? 1.1 : emphasis);
  });
}

// Keep the three-frame inference budget but avoid sampling the same long shot
// three times. Positions follow the final playback clock, including reversal.
export function reviewPositions(film:RecordingTimeline,all=false){
  const targets=[.2,.5,.8];
  const clips=recordingPlaybackSegments(film);
  if(clips.length<2) return targets;
  if(film.reverse) clips.reverse();
  const lengths=clips.map(s=>(s.end-s.start)/recordingSegmentSpeed(film,s));
  const total=lengths.reduce((a,b)=>a+b,0);
  if(all&&clips.length>3&&clips.length<=8)
    return lengths.map((len,i)=>(lengths.slice(0,i).reduce((a,b)=>a+b,0)+len/2)/total);
  if(clips.length===2){
    const cut=lengths[0]/total;
    return cut<.5?[cut*.5,cut+(1-cut)*.33,cut+(1-cut)*.72]:[cut*.28,cut*.67,(1+cut)*.5];
  }
  return targets.map((target,i)=>{
    const k=Math.round((clips.length-1)*i/2);
    const start=lengths.slice(0,k).reduce((a,b)=>a+b,0);
    return Math.max((start+lengths[k]*.25)/total,Math.min(target,(start+lengths[k]*.75)/total));
  });
}

// Each row shows the same clip at three phases on the rendered clock.
export function motionPositions(film:RecordingTimeline){
  const clips=recordingPlaybackSegments(film);
  if(!clips.length||clips.length>8) return [];
  if(film.reverse) clips.reverse();
  const lengths=clips.map(s=>(s.end-s.start)/recordingSegmentSpeed(film,s));
  const total=lengths.reduce((a,b)=>a+b,0);
  let at=0;
  return lengths.flatMap(len=>{
    const points=[.12,.5,.88].map(p=>(at+p*len)/total);
    at+=len;
    return points;
  });
}
