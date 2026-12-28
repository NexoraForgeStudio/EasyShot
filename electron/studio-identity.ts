import {homedir} from 'node:os';
import {join} from 'node:path';
import {readFile,access} from 'node:fs/promises';
import {z} from 'zod/v4';
import {runMediaProcess,type MediaProcessControl} from './media-process.ts';
import type {RecordingProject} from '../src/shared/model.ts';

const unit=z.number().min(0).max(1);
const request=z.array(z.strictObject({
  member:z.number().int().min(0).max(15),start:z.number().int().nonnegative(),end:z.number().int().positive()
})).min(1).max(64);
export async function identityTrack(root:string,project:RecordingProject,raw:unknown,choice:unknown,source:unknown,
  resolve:(id:string,role:'master'|'screen')=>Promise<string>, control:MediaProcessControl){
  const mode=z.enum(['left','right','auto','bodyleft','bodyright','bodyauto','hybridleft','hybridright','hybridauto','wardrobeleft','wardroberight','wardrobeauto']).parse(choice);
  const members=project.sources??[{id:project.id,durationMs:project.durationMs,role:z.enum(['master','screen']).parse(source)}];
  const ranges=request.parse(raw);
  const python=join(homedir(),'.local/share/easyshot/identity',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  await access(python).catch(()=>{throw Error('Install EasyShot identity models (README)');});
  for (const {member,start,end} of ranges) {
    if (!members[member] || end > members[member].durationMs || end-start < 500) throw Error('Invalid identity range');
  }
  const counts=ranges.map(({start,end})=>Math.min(240,Math.ceil((end-start)/250)));
  const factor=Math.min(1,840/counts.reduce((a,b)=>a+b,0));
  const input=await Promise.all(ranges.map(async({member,start,end},i)=>{
    const clip=members[member];
    return [await resolve(clip.id,clip.role),start,end,Math.max(2,Math.floor(counts[i]*factor))];
  }));
  const code=await readFile(join(root,'electron/studio-identity.py'),'utf8');
  const result=await runMediaProcess(python,['-I','-c',code,mode],
    control,{timeout:480000,input:JSON.stringify(input)}).catch(() => {
      throw Error(control.cancelled() ? 'Tracking cancelled' : 'Local tracking failed. Check the media and model installation.');
    });
  return z.array(z.array(z.tuple([unit,unit,unit])).max(240)).length(ranges.length).parse(JSON.parse(result));
}
