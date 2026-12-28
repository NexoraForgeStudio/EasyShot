import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRecordingAudio,recordingAudioParts } from '../src/shared/recording-post.ts';
import type { RecordingMusic } from '../src/shared/model.ts';
import { runMediaProcess } from './media-process.ts';

// Build only the selected lane, preserving output-time gaps and source offsets.
// Paths always come from the project's verified asset store.
export async function withSpeechTrack<T>(engine:string,input:unknown,resolve:(asset:RecordingMusic)=>Promise<string>,read:(file:string,duration:number)=>Promise<T>){
  if(!input||typeof input!=='object'||!('kind' in input)||!('duration' in input)||!('audio' in input))throw Error('Invalid track');
  const {kind,duration}=input;
  if((kind!=='voiceover'&&kind!=='music')||typeof duration!=='number'||!Number.isSafeInteger(duration)||duration<100||duration>1800000)throw Error('Invalid analysis range');
  const audio=parseRecordingAudio(input.audio,duration);
  const clip=audio[kind];
  if(!clip)throw Error('Missing track');
  const source=await resolve(clip.asset);
  const parts=recordingAudioParts(audio,kind).sort((a,b)=>a.start-b.start);
  const filters:string[]=[];
  if(parts.length>1)filters.push('[0:a:0]asplit='+parts.length+parts.map((_,i)=>'[p'+i+']').join(''));
  let end=0;
  parts.forEach((p,i)=>{
    const len=Math.min(p.duration,duration-p.start);
    const delay=p.start-end;
    const f=[`atrim=start=${p.offset/1000}:duration=${len/1000}`,'asetpts=PTS-STARTPTS','aresample=16000:out_chlayout=stereo','volume='+p.volume];
    if(p.fadeIn)f.push('afade=t=in:d='+p.fadeIn/1000);
    if(p.fadeOut)f.push(`afade=t=out:st=${Math.max(0,len-p.fadeOut)/1000}:d=${p.fadeOut/1000}`);
    if(delay)f.push('adelay='+delay+':all=1');
    f.push('apad=whole_len='+(len+delay)*16,'atrim=end_sample='+(len+delay)*16);
    filters.push((parts.length===1?'[0:a:0]':'[p'+i+']')+f.join(',')+'[a'+i+']');
    end=p.start+len;
  });
  filters.push(parts.map((_,i)=>'[a'+i+']').join('')+'concat=n='+parts.length+':v=0:a=1[out]');
  const dir=await mkdtemp(join(tmpdir(),'easyshot-track-')),file=join(dir,'track.wav');
  try{
    await runMediaProcess(engine,['-v','error','-nostdin','-protocol_whitelist','file,pipe','-i',source,
      '-filter_complex',filters.join(';'),'-map','[out]','-c:a','pcm_s16le',file],{cancelled:()=>false,terminate:()=>undefined},{timeout:120000});
    return await read(file,end);
  }finally{await rm(dir,{recursive:true,force:true});}
}
