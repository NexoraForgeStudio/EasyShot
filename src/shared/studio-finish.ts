import type { RecordingTimeline, StudioDirection } from './model.ts';
import { defaultRecordingAdjust } from './recording-post.ts';
import { timelineDuration } from './recording-timeline.ts';

export function finishFilm(base:RecordingTimeline,look:StudioDirection['look']){
  if(base.track?.locked) throw Error('请先解锁主轨');
  const draft=structuredClone(base);
  const gentle=look==='soft', punch=look==='punch';
  draft.adjust={...defaultRecordingAdjust,opacity:base.adjust?.opacity??100,
    ...(gentle?{contrast:-6,saturation:-12,brightness:4,hue:3}:
      punch?{contrast:10,saturation:14}:{contrast:7,saturation:-6,hue:-2})};
  for(const [index,clip] of draft.segments.entries()){
    const duration=Math.min(gentle?500:punch?130:280,Math.floor((clip.end-clip.start)/4));
    const fadeIn=index===0||gentle, fadeOut=index===draft.segments.length-1||gentle;
    if(duration>=100 && (fadeIn||fadeOut)) clip.animation={fadeIn,fadeOut,duration};
  }
  if(!draft.audioTrack?.locked){
    const fade=Math.min(Math.floor(timelineDuration(draft)/4),gentle?600:punch?120:320);
    draft.audio={volume:1,muted:!!draft.track?.muted,...draft.audio,fadeIn:fade,fadeOut:fade};
  }
  return draft;
}
