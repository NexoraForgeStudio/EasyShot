import {runMediaProcess} from './media-process.ts';
import {detectBeats} from '../src/shared/studio-rhythm.ts';

// Decode a bounded excerpt of the project-owned track. Do not load a
// full-length music file into the renderer or expose its path through IPC.
export async function musicGrid(binary:string,path:string,offset:number){
  const chunks:Buffer[]=[];
  let bytes=0;
  await runMediaProcess(binary,['-v','error','-nostdin','-protocol_whitelist','file,pipe',
    '-ss',String(offset/1000),'-i',path,'-map','0:a:0','-t','121','-ac','1','-ar','12000',
    '-c:a','pcm_s16le','-fflags','+bitexact','-f','wav','pipe:1'],
    {cancelled:()=>false,terminate:()=>{}},{timeout:45000,consume:data=>{
      bytes+=data.length;
      if(bytes<=3000000) chunks.push(data);
    }});
  const data=Buffer.concat(chunks);
  if(data.toString('ascii',36,40)!=='data'||bytes>3000000) throw Error('Invalid music stream');
  const samples=new Float32Array(Math.floor((data.length-44)/2));
  for(let i=0;i<samples.length;i++) samples[i]=data.readInt16LE(44+2*i)/32768;
  return {beats:detectBeats(samples,12000),duration:Math.round(samples.length/12)};
}
