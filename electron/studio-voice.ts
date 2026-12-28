import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir,tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp,readFile,writeFile,rm,access } from 'node:fs/promises';
import { edgeCatalogue } from '../src/shared/edge-voices.ts';
import { z } from 'zod/v4';
import { t } from '../src/shared/messages/index.ts';
import type { RecordingAudioPart } from '../src/shared/model.ts';

const run=promisify(execFile);
const home=process.platform==='win32'
  ? join(process.env.LOCALAPPDATA||join(homedir(),'AppData/Local'),'EasyShot','voice')
  : join(homedir(),'.local/share/easyshot/voice');
const mlx=process.platform==='darwin'&&process.arch==='arm64';
const python=join(home,process.platform==='win32'?'Scripts/python.exe':'bin/python');
const model=join(home,mlx?'qwen':'qwen-torch');
const timing=z.object({start:z.int().nonnegative(),end:z.int().positive()});
export const voiceInput=z.object({
  voice:z.string().refine(id=>id==='clone'||edgeCatalogue.some(([name])=>name===id)),
  rate:z.number().min(.5).max(2),
  reference:z.instanceof(Uint8Array).optional(),transcript:z.string().max(500).optional(),
  lines:z.array(z.object({text:z.string().trim().min(1).max(300),timing:timing.optional()})).min(1).max(64)
});
type Request=z.infer<typeof voiceInput>;
const worker=`
import json,asyncio,sys
data=json.load(open("lines.json",encoding="utf8"))
if data["voice"]=="clone" and sys.argv[2]=="torch":
 import torch, soundfile as sf
 from qwen_tts import Qwen3TTSModel
 cuda=torch.cuda.is_available()
 model=Qwen3TTSModel.from_pretrained(sys.argv[1],device_map="cuda:0" if cuda else "cpu",dtype=torch.float16 if cuda else torch.float32,attn_implementation="eager",local_files_only=True)
 prompt=model.create_voice_clone_prompt(ref_audio="reference.wav",ref_text=data["transcript"])
 for i,text in enumerate(data["texts"]):
  wav,sr=model.generate_voice_clone(text=text,language="Auto",voice_clone_prompt=prompt,max_new_tokens=1200)
  sf.write(str(i)+".wav",wav[0],sr)
elif data["voice"]=="clone":
 import numpy as np, soundfile as sf
 from mlx_audio.tts.utils import load_model
 model=load_model(sys.argv[1])
 for i,text in enumerate(data["texts"]):
  parts=[np.asarray(r.audio).reshape(-1) for r in model.generate(text=text,ref_audio="reference.wav",ref_text=data["transcript"],max_tokens=1200)]
  sf.write(str(i)+".wav",np.concatenate(parts),model.sample_rate)
else:
 import edge_tts
 async def main():
  for i,text in enumerate(data["texts"]):
   await edge_tts.Communicate(text,data["voice"]).save(str(i)+".mp3")
 asyncio.run(main())
`;

function pcm(bytes:Buffer){
  if(bytes.toString('ascii',0,4)!=='RIFF') throw Error('Invalid WAV');
  for(let i=12;i+8<=bytes.length;){
    const size=bytes.readUInt32LE(i+4);
    if(bytes.toString('ascii',i,i+4)==='data') return bytes.subarray(i+8,i+8+size);
    i+=8+size+(size%2);
  }
  throw Error('Missing PCM');
}
// Strip codec padding and long pauses at the edges before fitting speech to a cue.
function trimSilence(raw:Buffer){
  let start=0,end=raw.length;
  while(start<end && Math.abs(raw.readInt16LE(start))<140) start+=2;
  while(end>start && Math.abs(raw.readInt16LE(end-2))<140) end-=2;
  if(start===end) throw Error(t('未检测到有效语音'));
  return raw.subarray(Math.max(0,start-48*20),Math.min(raw.length,end+48*45));
}
function wave(samples:Buffer[]){
  const size=samples.reduce((sum,x)=>sum+x.length,0);
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(size+36,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(24000,24);header.writeUInt32LE(48000,28);header.writeUInt16LE(2,32);
  header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(size,40);
  return Buffer.concat([header,...samples]);
}
export async function renderVoice(engine:string,input:Request,check=()=>{},signal?:AbortSignal){
  const {lines,voice,rate}=input;
  const clone=voice==='clone', edge=!clone;
  for(const [i,line] of lines.entries()){
    const a=line.timing;
    if((!a&&lines.length>1)||(a&&(a.start<(lines[i-1]?.timing?.end??0)||a.end-a.start<100||a.end>1800000)))
      throw Error(t('第 {n} 条字幕重叠或时长无效',{n:i+1}));
  }
  const cwd=await mkdtemp(join(tmpdir(),'easyshot-voice-'));
  try {
    async function convert(file:string,out:string,speed=1){
      const filter=speed>2?['atempo=2','atempo='+(speed/2)]:['atempo='+speed];
      await run(engine,['-v','error','-nostdin','-y','-protocol_whitelist','file,pipe','-f',file.endsWith('.mp3')?'mp3':'wav','-i',file,
        '-vn','-t',file==='ref.wav'?'31':'180',...(speed===1?[]:['-af',filter.join(',')]),'-ac','1','-ar','24000','-c:a','pcm_s16le',out],{cwd,signal,windowsHide:true,timeout:30000});
      return pcm(await readFile(join(cwd,out)));
    }
    if(clone){
      if(!input.reference?.length||input.reference.length>12000000||!input.transcript?.trim()) throw Error(t('请先在声音库选择授权录音并填写原文'));
      await writeFile(join(cwd,'ref.wav'),input.reference);
      const ref=await convert('ref.wav','reference.wav');
      if(ref.length<96000||ref.length>1440000) throw Error(t('参考录音须为 2 至 30 秒 WAV'));
    }
    {
      await access(python).catch(()=>{throw Error(t('请先安装声音运行环境，详见 README'));});
      if(clone) await access(join(model,'config.json')).catch(()=>{throw Error(t('请先安装离线克隆模型，详见 README'));});
      await writeFile(join(cwd,'lines.json'),JSON.stringify({voice,texts:lines.map(l=>l.text),transcript:clone?input.transcript:undefined}));
      try{
        await run(python,['-c',worker,model,mlx?'mlx':'torch'],{cwd,windowsHide:true,timeout:Math.min(1800000,90000+60000*lines.length),signal,
          env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONUTF8:'1'}});
      }catch{
        check();
        throw Error(t(clone?'离线克隆失败，请检查模型和参考录音':'Edge 语音生成失败，请检查网络或更换音色'));
      }
    }
    const chunks:Buffer[]=[],parts:RecordingAudioPart[]=[];
    let offset=0;
    for(const [i,line] of lines.entries()){
      check();
      const file=i+(edge?'.mp3':'.wav');
      const slot=line.timing;
      const raw=trimSilence(await convert(file,'out.wav'));
      await writeFile(join(cwd,'trimmed.wav'),wave([raw]));
      let samples=rate===1?raw:await convert('trimmed.wav','out.wav',rate);
      const duration=slot?slot.end-slot.start:Math.ceil(samples.length/48);
      if(duration<100||offset+duration>1800000||!samples.length) throw Error(t('旁白时长无效'));
      if(slot && samples.length>duration*48){
        const speed=rate*samples.length/(duration*48)*1.05;
        if(speed>4) throw Error(t('第 {n} 条字幕太长，请精简文案或延长时间',{n:i+1}));
        samples=await convert('trimmed.wav','out.wav',speed);
        if(samples.length>duration*48) throw Error(t('第 {n} 条字幕太长，请精简文案或延长时间',{n:i+1}));
      }
      const output=Buffer.alloc(duration*48);
      samples.copy(output);
      chunks.push(output);
      if(slot) parts.push({id:'dub_'+i,start:slot.start,offset,duration,volume:1,fadeIn:0,fadeOut:0});
      offset+=duration;
    }
    return {bytes:wave(chunks),parts};
  }finally{await rm(cwd,{recursive:true,force:true});}
}
