import {snapCut} from './studio-rhythm.ts';
import type { RecordingTimeline, StudioShot, StudioDirection, RecordingProject, RecordingSegment } from './model.ts';
import { recordingSegmentSpeed, timelineDuration } from './recording-timeline.ts';
import { defaultRecordingComposition } from './recording-composition.ts';
import { defaultRecordingTextLayer, MIN_RECORDING_TEXT_MS } from './recording-text.ts';
import { defaultRecordingAdjust } from './recording-post.ts';

export function direct(timeline:RecordingTimeline,project:RecordingProject,shots:StudioShot[],direction:StudioDirection,grid:number[]=[]){
  if (timeline.track?.locked || timeline.reverse || (timeline.repeat??1)>1) throw Error('Unlocked forward timeline required');
  const output=structuredClone(timeline);
  // Map output-time text through each retained source interval, including speed changes.
  const texts:NonNullable<RecordingTimeline['texts']>=[];
  const usedIds=new Set<string>();
  let outputClock=0;
  const clips:RecordingSegment[]=[];
  const composition=output.composition??defaultRecordingComposition(project.video);
  const weights=direction.weights??direction.order.map(()=>1);
  let remaining=direction.seconds*1000;
  const ranges=direction.order.map(number=>{
    const shot=shots[number-1];
    const source=timeline.segments.find(s=>shot.at>=s.start && shot.at<s.end);
    if(!source) throw Error('Shot outside timeline');
    const start=shot.exactStart || project.sources || shots.some(s=>s.at<shot.at && s.at>=source.start)?shot.at:source.start;
    let boundary=0;
    for(const member of project.sources??[]){
      boundary+=member.durationMs;
      if(boundary>shot.at) break;
    }
    const stop=Math.min(source.end,boundary||source.end,...shots.filter(s=>s.at>shot.at).map(s=>s.at));
    return {shot,source,start,stop,capacity:(stop-start)/recordingSegmentSpeed(timeline,source)};
  });
  // Reserve enough footage before short final shots, including speed changes.
  for(const [index,{shot,source,start,stop,capacity}] of ranges.entries()){
    const future=ranges.slice(index+1).reduce((ms,r)=>ms+r.capacity,0);
    const earliest=outputClock+Math.min(capacity,Math.max(0,remaining-future));
    const share=weights[index]/weights.slice(index).reduce((a,b)=>a+b,0);
    const target=outputClock+remaining*share;
    // Center a one-sided beat search above the hard lower bound.
    const ideal=grid.length&&earliest>target&&future>0?earliest+200:Math.max(earliest,target);
    const limit=outputClock+Math.min((stop-start)/recordingSegmentSpeed(timeline,source),remaining-(weights.length-index-1)*250);
    const cut=grid.length&&index<weights.length-1?snapCut(grid,ideal,Math.max(earliest,outputClock+300),limit):ideal;
    const budget=Math.floor((cut-outputClock)*recordingSegmentSpeed(timeline,source));
    const end=Math.min(stop,start+budget);
    if(end-start<100) continue;
    const speed=recordingSegmentSpeed(timeline,source);
    const oldClock=timeline.segments.slice(0,timeline.segments.indexOf(source))
      .reduce((ms,s)=>ms+(s.end-s.start)/recordingSegmentSpeed(timeline,s),0)+(start-source.start)/speed;
    const nextClock=outputClock+(end-start)/speed;
    for(const layer of timeline.texts??[]){
      const from=Math.round(Math.max(outputClock,outputClock+layer.start-oldClock));
      const to=Math.round(Math.min(nextClock,outputClock+layer.end-oldClock));
      if(to-from<MIN_RECORDING_TEXT_MS) continue;
      const id=usedIds.has(layer.id)?layer.id.slice(0,27)+'_'+crypto.randomUUID():layer.id;
      usedIds.add(id);
      const animation=layer.animation && layer.animation.duration*2<=to-from?layer.animation:undefined;
      texts.push({...layer,id,start:from,end:to,animation});
    }
    outputClock=nextClock;remaining=direction.seconds*1000-outputClock;
    clips.push({...source,start,end,animation:undefined});
    if(!shot.critique?.crowded && shot.critique?.scale!=='close' && end-start>=700 && composition.zooms.length<64 && !composition.zooms.some(z=>z.start<end&&z.end>start)){
      composition.zooms.push({start,end,x:Math.round(shot.x)/100,y:Math.round(shot.y)/100,follow:false,cinematic:true,
        scale:direction.look==='punch'?1.32:1.14,transition:Math.min(1300,Math.floor((end-start)*.44))});
    }
  }
  if(!clips.length) throw Error('No usable shots');
  for(const [i,clip] of clips.entries()){
    const duration=Math.min(300,Math.floor((clip.end-clip.start)/3));
    if(duration>=100 && (i===0||i===clips.length-1)) clip.animation={fadeIn:i===0,fadeOut:i===clips.length-1,duration};
  }
  output.texts=texts.length?texts:undefined;
  output.segments=clips;output.composition=composition;
  // Added tracks stay on the output clock. Shortening the film must also
  // shorten the last loop and its fades before validating the draft.
  const audio=output.audio;
  if(audio&&!output.audioTrack?.locked){
    const duration=timelineDuration(output);
    const fit=(item:{fadeIn:number;fadeOut:number},length:number)=>{
      item.fadeIn=Math.min(item.fadeIn,length);
      item.fadeOut=Math.min(item.fadeOut,length-item.fadeIn);
    };
    fit(audio,duration);
    for(const kind of ['music','voiceover'] as const){
      const clip=audio[kind];
      if(!clip) continue;
      const key=kind==='music'?'musicParts':'voiceoverParts';
      const parts=audio[key]?.filter(p=>p.start<=duration-100);
      if(parts){
        for(const part of parts){
          part.duration=Math.min(part.duration,duration-part.start);
          fit(part,part.duration);
        }
        if(!parts.length){delete audio[key];delete audio[kind];continue;}
        audio[key]=parts;
        if(clip.start>duration-100) clip.start=parts[0].start;
      }
      if(clip.start>duration-100) delete audio[kind];
      else fit(clip,Math.min(duration-clip.start,clip.asset.durationMs-clip.offset));
    }
  }
  if(!output.adjust) output.adjust={...defaultRecordingAdjust,...(direction.look==='punch'?{contrast:10,saturation:14}:direction.look==='soft'?{contrast:-6,saturation:-12,brightness:4}:{})};
  if(direction.title.trim()) {
    const title=defaultRecordingTextLayer(crypto.randomUUID(),timelineDuration(output));
    output.texts=[...output.texts??[],{...title,text:direction.title,y:.25,size:Math.max(16,Math.round(project.video.height*.065))}];
  }
  return output;
}
