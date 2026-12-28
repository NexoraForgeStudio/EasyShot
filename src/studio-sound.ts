import type {RecordingTimeline} from './shared/model';
import {timelineDuration} from './shared/recording-timeline.ts';

export function soundRequest(prompt:string){
  const music=/配乐|背景音乐|soundtrack|background music|\bbgm\b/i.test(prompt)&&!/(不要|不用|无|取消|no |without )[^，。,.]{0,4}(配乐|背景音乐|soundtrack|background music|music|bgm)/i.test(prompt);
  const voice=/旁白|解说|narrat(?:ion|or|e[ds]?|ing)\b|voice.?over/i.test(prompt)&&!/(不要|不用|无|取消|no |without )[^，。,.]{0,4}(旁白|解说|narrat(?:ion|or|e[ds]?|ing)\b|voice.?over)/i.test(prompt);
  return {music,voice};
}

export async function score(id:string,film:RecordingTimeline,prompt:string,description:string,keepMusic=false){
  const {music,voice}=soundRequest(prompt);
  if(!music&&!voice) return;
  if(film.audioTrack?.locked||film.audioTrack?.muted) throw Error('请先解锁并打开音频轨道');
  const duration=timelineDuration(film);
  const audio=film.audio??={volume:1,muted:!!film.track?.muted,fadeIn:0,fadeOut:0};
  if(voice){
    const script=prompt.match(/(?:旁白|解说|narration|voice.?over)\s*[:：]?\s*[“"「]([^”"」]+)[”"」]/i)?.[1]||description;
    if(!script) throw Error('请用引号写出旁白');
    const quoted=/[“"「]/.test(prompt);
    const words=quoted?script:script.slice(0,Math.max(1,Math.floor((duration-600)/340)));
    const result=await window.easyshot.studioSound(id,words);
    if(!result.ok) throw Error(result.error);
    const length=result.value.durationMs;
    if(length>duration) throw Error('旁白过长，请缩短文案或延长成片');
    audio.voiceover={asset:result.value,volume:1,start:Math.min(350,Math.floor((duration-length)/2)),offset:0,fadeIn:20,fadeOut:40};
    delete audio.voiceoverParts;
    audio.volume=Math.min(audio.volume,.35);
  }
  if(music&&!keepMusic){
    const result=await window.easyshot.studioSound(id,null);
    if(!result.ok) throw Error(result.error);
    const asset=result.value,volume=audio.voiceover?0.16:0.32;
    const parts=[];
    for(let start=0;start<=duration-100;start+=asset.durationMs){
      const length=Math.min(asset.durationMs,duration-start);
      const fade=Math.min(Math.floor(length/4),400);
      parts.push({id:'score_'+parts.length,start,offset:0,duration:length,volume,fadeIn:fade,fadeOut:fade});
    }
    if(!parts.length||parts.length>64) throw Error('请缩短配乐区间');
    audio.music={asset,volume,start:0,offset:0,fadeIn:parts[0].fadeIn,fadeOut:parts[0].fadeOut};
    audio.musicParts=parts;
    if(audio.voiceover) film.duckMusic??=[];
  }
}
