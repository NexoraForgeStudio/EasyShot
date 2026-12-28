import { t } from './messages/index.ts';
import type { RecordingTimeline } from './model.ts';
import { timelineDuration } from './recording-timeline.ts';
import { defaultRecordingAdjust } from './recording-post.ts';

export function reviewDraft(base:RecordingTimeline,height:number,ms:number,light:number[],issue:string){
  const next=structuredClone(base),warnings:string[]=[],fixes:string[]=[];
  const expected=timelineDuration(base);
  if(Math.abs(ms-expected)>Math.max(120,base.segments.length*40)) warnings.push(t('时长偏差'));
  if(light.some(v=>v<3)) warnings.push(t('疑似黑帧'));
  if(!next.track?.locked){
    const grade=next.adjust??{...defaultRecordingAdjust};
    if(grade.opacity===0&&light.every(v=>v<5)){
      next.adjust={...grade,opacity:100};fixes.push(t('恢复画面'));
    }else if((issue==='dark'&&light.every(v=>v>3&&v<42))||(issue==='bright'&&light.every(v=>v>220&&v<253))){
      const brightness=Math.max(-100,Math.min(100,grade.brightness+(issue==='dark'?7:-7)));
      if(brightness!==grade.brightness){next.adjust={...grade,brightness};fixes.push(t('曝光'));}
    }
    const captions=next.texts?.filter(t=>t.id.startsWith('asr_'))??[];
    let corrected=0;
    for(const text of captions){
      const size=Math.min(512,Math.max(12,Math.round(height*.045)));
      if(text.y>.92||text.y<.08||text.size<size||text.opacity<50||text.color===text.background){
        text.y=.84;text.x=.5;text.size=size;text.opacity=100;text.color='#ffffff';text.background='#000000';corrected++;
      }
      if(text.text.length*1000/(text.end-text.start)>20) warnings.push(t('字幕过快'));
    }
    if(corrected) fixes.push(t('字幕')+' × '+corrected);
  }
  return {next,warnings:[...new Set(warnings)],fixes};
}
