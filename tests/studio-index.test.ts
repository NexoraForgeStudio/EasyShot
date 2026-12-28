import test from 'node:test';
import assert from 'node:assert/strict';
import { studioVision } from '../electron/studio-assistant.ts';

test('caption indexing reuses frames across prompts while search ranks each query independently',async t=>{
  let analyses=0,queries=0,checks=0;
  t.mock.method(globalThis,'fetch',async (url:string,options:RequestInit)=>{
    if(url.endsWith('tags')) return Response.json({models:[{name:'qwen2.5vl:7b'}]});
    const body=JSON.parse(String(options.body));
    if(body.images && body.format.properties.visible) {
      checks++;
      return Response.json({response:JSON.stringify({visible:JSON.parse(body.prompt).query==='traffic light'})});
    }
    if(body.images){
      analyses++;
      return Response.json({response:JSON.stringify({label:'街头行人',x:42,y:50,interest:8})});
    }
    return Response.json({response:JSON.stringify({matches:++queries===1?[1]:[]})});
  });
  const find=(query:string)=>studioVision('qwen2.5vl:7b',['YWJj'],'Visual search. Query: '+query);
  assert.equal((await find('people'))[0].interest,10);
  assert.equal((await find('ocean'))[0].interest,0);
  assert.equal((await find('traffic light'))[0].interest,10);
  assert.equal(analyses,1);
  assert.equal(queries,3);
  assert.equal(checks,2);
});

import {recoverPlaces} from '../src/shared/studio-shots.ts';
test('empty rankings recover repeated places without copying actions or objects to similar backgrounds',()=>{
  const frames=[10,90,12].map(n=>({thumbnail:[n,n,n]}));
  const shots=['灰色道路','Man at a computer','绿色草地'].map(label=>({label,interest:0}));
  recoverPlaces('室外的道路',frames,shots);
  assert.deepEqual(shots.map(s=>s.interest),[6,0,6]);
  shots.forEach(s=>s.interest=0);
  recoverPlaces('道路上的卡车',frames,shots);
  assert.deepEqual(shots.map(s=>s.interest),[0,0,0]);
  recoverPlaces('电脑',frames,shots);
  assert.deepEqual(shots.map(s=>s.interest),[0,6,0]);
});

test('silent event indexing keeps gestures but drops suggested sound, intent and invented outcomes', async t => {
  const labels=['人群举起双手，众人欢呼。','有人弯腰，似乎在寻找钥匙','人群正在庆祝','左侧：士兵站立，中间：士兵弯腰，右侧：士兵离开'];
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('tags')
    ?Response.json({models:[{name:'qwen2.5vl:7b'}]})
    :Response.json({response:JSON.stringify({label:labels.shift(),x:20,y:30,interest:6})}));
  const shots=await studioVision('qwen2.5vl:7b',['YWJj','ZGVm','Z2hp','amts'],'Events. 叙事');
  assert.deepEqual(shots.map(s=>s.label),['人群举起双手','有人弯腰','动作不明确','人员站立，人员弯腰，人员离开']);
});

import {recordingDuration} from '../src/shared/recording-project.ts';
import {takeScore} from '../src/shared/studio-shots.ts';

test('feature imports retain a separate limit from live recordings',()=>{
  assert.equal(recordingDuration(4551750,true),4551750);
  assert.throws(()=>recordingDuration(4551750));
  assert.throws(()=>recordingDuration(10800001,true));
});

test('one flash or static frame is not a sustained action',()=>{
  const still=Array(60).fill(0),flash=Array(60).fill(240);
  assert.equal(takeScore([still,flash,still]),0);
  assert.equal(takeScore([still,still,still]),0);
});

import { setCurrentLocale } from '../src/shared/locale-state.ts';
test('scene captions follow the interface language and do not reuse the other language cache', async t=>{
  const prompts:string[]=[];
  t.mock.method(globalThis,'fetch',async (url:string,options:RequestInit)=>{
    if(url.endsWith('tags')) return Response.json({models:[{name:'qwen2.5vl:7b'}]});
    const body=JSON.parse(String(options.body));
    prompts.push(body.system);
    return Response.json({response:JSON.stringify({label:body.system.includes('English')?'Lake':'湖泊',x:50,y:50,interest:7})});
  });
  try {
    for (const language of ['zh-CN','en','zh-CN'] as const) {
      setCurrentLocale(language);
      const [scene]=await studioVision('qwen2.5vl:7b',['VGVzdA=='],'');
      assert.equal(scene.label,language==='en'?'Lake':'湖泊');
    }
    assert.equal(prompts.length,2);
  } finally { setCurrentLocale('zh-CN'); }
});

import {directorCandidates} from '../src/shared/studio-shots.ts';
test('variety requests avoid repeated views but retain numbered and story shots',()=>{
  const frames=[10,120,220,14].map(n=>({thumbnail:[n,n,n]}));
  assert.deepEqual(directorCandidates(frames,'选择两个内容不同的镜头'),[0,1,2]);
  assert.deepEqual(directorCandidates(frames,'different shots, use shot 4'),[0,1,2,3]);
  assert.deepEqual(directorCandidates(frames,'叙事，两个不同场景'),[0,1,2,3]);
});
