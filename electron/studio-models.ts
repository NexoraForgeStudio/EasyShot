import { access, mkdir, writeFile, rm, link } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join,dirname } from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { studioModels } from './studio-assistant.ts';

const base=join(homedir(),'.cache/whisper/base.pt');
const digest='ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e';
const exists=(file:string)=>access(file).then(()=>true,()=>false);
let task:AbortController|undefined;
export function stopModel(){task?.abort();}
export async function modelStatus(){
  const python=process.env.EASYSHOT_WHISPER_PYTHON||join(homedir(),'.local/share/easyshot/whisper',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const models=await studioModels().catch(()=>null);
  const cached:string[]=[];
  for(const family of ["qwen2.5","qwen2.5vl"]) if(await exists(join(process.env.OLLAMA_MODELS||join(homedir(),".ollama/models"),"manifests/registry.ollama.ai/library",family,"7b"))) cached.push(family+":7b");
  return {models,cached,installed:!!models||!!await executable(),python:await exists(python),whisper:await exists(process.env.EASYSHOT_WHISPER_MODEL||base)};
}
export async function installModel(name:unknown){
  if(task) throw Error('Download in progress');
  if(name!=='qwen2.5:7b' && name!=='qwen2.5vl:7b' && name!=='whisper:base') throw Error('Unknown model');
  const controller=new AbortController();task=controller;
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(3600000)]);
  try {
    if(name==='whisper:base'){
      if(process.env.EASYSHOT_WHISPER_MODEL) throw Error('Custom Whisper path configured');
      if(await exists(base)) return true;
      const response=await fetch('https://openaipublic.azureedge.net/main/whisper/models/'+digest+'/base.pt',{signal,redirect:'error'});
      if(!response.ok||!response.body) throw Error('Whisper download failed');
      await mkdir(dirname(base),{recursive:true});
      const temp=base+'.'+randomUUID();
      const hash=createHash('sha256');
      let size=0;
      async function* chunks(){
        for await(const data of response.body!){
          size+=data.byteLength;
          if(size>160*1024*1024) throw Error('Unexpected model size');
          hash.update(data);
          yield data;
        }
      }
      try{
        await writeFile(temp,chunks(),{flag:'wx',mode:0o600,signal});
        if(hash.digest('hex')!==digest) throw Error('Whisper checksum mismatch');
        await link(temp,base);
      } finally {await rm(temp,{force:true});}
    }else{
      if((await studioModels()).includes(name)) return true;
      const response=await fetch('http://127.0.0.1:11434/api/pull',{method:'POST',redirect:'error',signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({model:name,stream:false})});
      if(!response.ok || !(await studioModels()).includes(name)) throw Error('Ollama download failed');
    }
    return true;
  } finally {task=undefined;}
}

import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

async function executable() {
  const candidates = process.platform === 'win32'
    ? [join(homedir(),'AppData/Local/Programs/Ollama/ollama.exe')]
    : ['/opt/homebrew/bin/ollama','/usr/local/bin/ollama','/usr/bin/ollama',
       '/Applications/Ollama.app/Contents/Resources/ollama',join(homedir(),'Applications/Ollama.app/Contents/Resources/ollama')];
  for (const file of candidates) if (await exists(file)) return file;
}
let child: ChildProcess | undefined;
export function stopOwnedOllama() { child?.kill(); }
export async function startOllama() {
  if (await studioModels().catch(()=>null)) return;
  const path = await executable();
  if (!path) throw Error('Ollama not found');
  if (!child) {
    const server = spawn(path,['serve'],{stdio:'ignore',windowsHide:true,
      env:{...process.env,OLLAMA_HOST:'127.0.0.1:11434',OLLAMA_NO_CLOUD:'1'}});
    child = server;
    const clear = () => { if (child === server) child = undefined; };
    server.once('error',clear).once('exit',clear);
  }
  for (let i=0;i<40;i++) {
    await sleep(250);
    if (await studioModels().catch(()=>null)) return;
    if (!child) break;
  }
  throw Error('Ollama unavailable');
}
