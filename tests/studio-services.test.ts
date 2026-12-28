import test from 'node:test';
import assert from 'node:assert/strict';
import { remotePlan, synthesize } from '../electron/studio-services.ts';

const input={key:'dummy',voice:'zh-CN-XiaoxiaoNeural',model:'voice',text:'A & <B>'};
test('local speech stays on loopback and external chat requires HTTPS',async()=>{
  await assert.rejects(synthesize({...input,provider:'local',base:'https://example.org'}),/Invalid API URL/);
  await assert.rejects(remotePlan({model:'m',key:'dummy',base:'http://example.org'},'a','b',{}),/Invalid API URL/);
});
test('speech adapters encode text, reject redirects and decode the correct payload',async t=>{
  const wav=Buffer.from('RIFF1234WAVE');
  t.mock.method(globalThis,'fetch',async(url:URL|string,options:RequestInit)=>{
    assert.equal(options.redirect,'error');
    const body=String(options.body);
    if(String(url).includes('microsoft.com')){
      assert.match(body,/A &amp; &lt;B&gt;/);
      assert.equal(new Headers(options.headers).get('Ocp-Apim-Subscription-Key'),'dummy');
    }else if(String(url).includes('bytedance.com')){
      assert.equal(JSON.parse(body).request.text,input.text);
      assert.equal(new Headers(options.headers).get('Authorization'),'Bearer;dummy');
      return Response.json({code:3000,data:Buffer.from('mp3').toString('base64')});
    }else{
      assert.equal(String(url),'http://localhost:8000/v1/audio/speech');
      assert.equal(JSON.parse(body).input,input.text);
    }
    return new Response(wav);
  });
  assert.deepEqual(await synthesize({...input,base:'eastasia',provider:'azure'}),wav);
  assert.deepEqual(await synthesize({...input,base:'123',provider:'volc'}),Buffer.from('mp3'));
  assert.deepEqual(await synthesize({...input,base:'http://localhost:8000/v1',provider:'local'}),wav);
});

test('every Edge voice has a valid localized language and is accepted by the speech worker',async()=>{
  const {edgeCatalogue,edgeLanguage}=await import('../src/shared/edge-voices.ts');
  const {voiceInput}=await import('../electron/studio-voice.ts');
  const ids=new Set<string>();
  const languages=['zh-CN','en'].map(locale=>new Intl.DisplayNames([locale],{type:'language'}));
  const valid=(voice:string)=>voiceInput.safeParse({voice,rate:1,lines:[{text:'Preview'}]}).success;
  for(const [id] of edgeCatalogue){
    assert.equal(ids.has(id),false);
    ids.add(id);
    for(const language of languages)assert.ok(language.of(edgeLanguage(id)));
    assert.ok(valid(id));
  }
  assert.equal(edgeLanguage('zh-CN-liaoning-XiaobeiNeural'),'zh-CN');
  assert.equal(edgeLanguage('iu-Cans-CA-SiqiniqNeural'),'iu-Cans-CA');
  assert.equal(valid('en-US-MissingNeural'),false);
  assert.equal(valid('file'),false);
});
