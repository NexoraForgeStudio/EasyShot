import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';

const field = z.string().trim().min(1).max(200);
const key = z.string().trim().max(2048).regex(/^[!-~]*$/);
const config = z.strictObject({base:z.string().max(500),model:field,key});
function endpoint(base:string, route:string, localOnly=false) {
  const url = new URL(base);
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (localOnly && !local) ||
      !(url.protocol==='https:' || local && url.protocol==='http:')) throw Error('Invalid API URL');
  url.pathname=url.pathname.replace(/\/+$/,'')+route;
  return url;
}
async function post(url:URL|string,body:string,headers:Record<string,string>,limit:number){
  const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{'Content-Type':'application/json',...headers},body});
  if(!response.ok || !response.body) throw Error('HTTP '+response.status);
  const reader=response.body.getReader(), chunks:Buffer[]=[];
  let size=0;
  while(true){
    const {done,value}=await reader.read();
    if(done) break;
    if((size+=value.length)>limit){await reader.cancel();throw Error('API response too large');}
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
function auth(token:string):Record<string,string>{return token?{Authorization:'Bearer '+token}:{};}

export async function remotePlan(input:unknown,system:string,prompt:string,schema:unknown){
  const {base,key,model}=config.parse(input);
  const bytes=await post(endpoint(base,'/chat/completions'),JSON.stringify({
    model,temperature:0,response_format:{type:'json_object'},
    messages:[{role:'system',content:system+' Return JSON matching '+JSON.stringify(schema)},{role:'user',content:prompt}]
  }),auth(key),256*1024);
  return {response:z.string().parse(JSON.parse(bytes.toString()).choices[0].message.content)};
}

const speech=config.extend({provider:z.enum(['azure','volc','local']),voice:field,text:z.string().trim().min(1).max(300)});
export async function synthesize(input:unknown){
  const {provider,base,key,voice,text,model}=speech.parse(input);
  const limit=16*1024*1024;
  if(provider==='local'){
    const bytes=await post(endpoint(base,'/audio/speech',true),JSON.stringify({model,voice,input:text,response_format:'wav'}),auth(key),limit);
    if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE') throw Error('Expected WAV');
    return bytes;
  }
  if(!key) throw Error('Missing API key');
  if(provider==='azure'){
    if(!/^[a-z0-9-]+$/.test(base)||! /^[a-z]{2,3}-[A-Z]{2}-[a-zA-Z0-9-]+$/.test(voice)) throw Error('Invalid region or voice');
    const locale=voice.split('-').slice(0,2).join('-');
    const escaped=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    return post('https://'+base+'.tts.speech.microsoft.com/cognitiveservices/v1',
      '<speak version="1.0" xml:lang="'+locale+'"><voice name="'+voice+'">'+escaped+'</voice></speak>',
      {'Content-Type':'application/ssml+xml','Ocp-Apim-Subscription-Key':key,'X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm','User-Agent':'EasyShot'},limit);
  }
  const response=await post('https://openspeech.bytedance.com/api/v1/tts',JSON.stringify({
    app:{appid:base,token:key,cluster:model},user:{uid:randomUUID()},
    audio:{voice_type:voice,encoding:'mp3'},request:{reqid:randomUUID(),text,text_type:'plain',operation:'query'}
  }),{Authorization:'Bearer;'+key},limit);
  const result=JSON.parse(response.toString());
  if(result.code!==3000||typeof result.data!=='string')throw Error('Volcengine TTS failed');
  return Buffer.from(result.data,'base64');
}
