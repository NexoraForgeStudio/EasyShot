import test from 'node:test';
import assert from 'node:assert/strict';
import {plotSlots,restructure} from '../src/shared/studio-plot.ts';
import {studioRewrite} from '../electron/studio-assistant.ts';

test('story reconstruction preserves explicit order and can change the supporting scene',()=>{
  assert.ok(restructure('自主重构故事，生成不同叙事'));
  assert.equal(restructure('按时间剪成大片'),false);
  assert.equal(restructure('电影级自动剪辑，单版'),false);
  assert.deepEqual(plotSlots([1,4,7],1,7,true).slots,[[7],[1],[2,3,5,6]]);
  assert.deepEqual(plotSlots([1,4,7],2,7,false).slots,[[4],[1],[7]]);
  assert.throws(()=>plotSlots([1,1,2],2,3,true));
});

test('the director rejects a story beat that points outside its permitted source set',async t=>{
  const model='qwen2.5vl:7b';
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('tags')?
    Response.json({models:[{name:model}]}):Response.json({response:JSON.stringify({beat0:{shot:1,line:'ignored'}})}));
  await assert.rejects(studioRewrite(model,{brief:'重构',kind:'倒叙',captions:['a','b','c'],slots:[[3],[1],[2]],previous:[1,2,3],feedback:''}),/Invalid rewrite/);
});

test('long flashbacks can recast several chapters without duplicating or reversing their chronology',()=>{
  const base=[2,5,10,12,17,22];
  for(const pass of [1,2]){
    const [hook,...rest]=plotSlots(base,pass,24,true).slots;
    assert.ok(hook.includes(pass===1?22:17));
    assert.equal(new Set([...hook,...rest.flat()]).size,hook.length+rest.flat().length);
    assert.ok(rest.filter(s=>s.length>1).length>=2);
    assert.deepEqual(rest.flat(),rest.flat().sort((a,b)=>a-b));
  }
});

test('chapter options exclude title cards and retain the closing action from the source index',async t=>{
  const {studioDirection}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5vl:7b';
  const source=['黑屏，中间格显示图书馆收藏信息','办公室争执','男子倒地','铁路','火车车厢','铁轨','人群','森林','人群聚集','马','森林战斗','特写'];
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model},{name:'qwen2.5:7b'}]});
    const request=JSON.parse(String(init?.body));
    calls.push(request.model);
    const {scenes,chapters,evidence}=JSON.parse(request.prompt);
    if(evidence){
      assert.equal(evidence.at(-1).frame,'森林战斗');
      const lines=Object.fromEntries(evidence.map(({key}:{key:string})=>[key,key==='line0'?'办公室争执，双方终于握手言和':'双方终于握手言和']));
      return Response.json({response:JSON.stringify(lines)});
    }
    if(scenes){
      assert.equal(scenes[0].id,2);
      return Response.json({response:JSON.stringify({look:'soft',title:'',subtitles:false,premise:'2',conflict:'3',reversal:'8',payoff:'11'})});
    }
    assert.equal(chapters.length,6);
    assert.equal(chapters.flat().length,11);
    const response=Object.fromEntries(chapters.map(([scene]:{id:number;caption:string}[],i:number)=>
      ['beat'+i,{shot:scene.id,line:scene.caption}]));
    return Response.json({response:JSON.stringify(response)});
  });
  const result=await studioDirection(model,'Events. 叙事 重构六个镜头，24秒',source);
  assert.deepEqual(calls,Array(3).fill('qwen2.5:7b'));
  assert.equal(result.seconds,24);
  assert.equal(result.look,'soft');
  assert.ok('story' in result);
  assert.equal(result.story.opening.shot,2);
  assert.equal(result.story.opening.line,source[1]);
  assert.equal(result.story.ending.shot,11);
  assert.equal(result.story.ending.line,'森林战斗');
});

test('alternate chapters exclude intertitles even if the writer returns one',async t=>{
  const model='qwen2.5:7b';
  let choices:number[]=[];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model}]});
    const req=JSON.parse(String(init?.body));
    choices=req.format.properties.beat2.properties.shot.enum;
    return Response.json({response:JSON.stringify({
      beat0:{shot:4,line:'end'},beat1:{shot:1,line:'start'},beat2:{shot:2,line:'credits'}
    })});
  });
  await assert.rejects(studioRewrite(model,{brief:'story variants',kind:'倒叙',
    captions:['first','TITLE','second','third'],slots:[[4],[1],[2,3]],previous:[1,3,4],feedback:''}),/Invalid rewrite/);
  assert.deepEqual(choices,[3]);
});

test('a long review keeps the final beat and still bounds free-form prompts',async t=>{
  const {studioReview}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5vl:7b';
  const prompt='Story review. aesthetic '+JSON.stringify({brief:'a'.repeat(790),outline:['opening','turn','final reveal']});
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model}]});
    assert.equal(JSON.parse(String(init?.body)).prompt,prompt);
    return Response.json({response:JSON.stringify({issue:'clear',note:'ok',composition:4,coherence:4,storytelling:4})});
  });
  await studioReview(model,['YWJj'],prompt);
  await assert.rejects(studioReview(model,['YWJj'],'a'.repeat(801)));
});

test('recuts preserve negation and cannot borrow a nearby action or invent a sound',async t=>{
  const model='qwen2.5:7b';
  const captions=['车旁的人举起双手','前景男子倒地','人群没有鼓掌','树下有人站立，马匹向前走'];
  const drafts=['车旁的人举起双手，前景男子倒地','前景男子倒地，响起欢呼声','鼓掌','树下有人站立'];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model}]});
    const input=JSON.parse(JSON.parse(String(init?.body)).prompt);
    if(input.evidence){
      assert.ok(input.evidence.every((e:{before?:string[];after?:string[]})=>!e.before&&!e.after));
      return Response.json({response:JSON.stringify(Object.fromEntries(drafts.map((v,i)=>['line'+i,v])))});
    }
    return Response.json({response:JSON.stringify(Object.fromEntries(drafts.map((line,i)=>['beat'+i,{shot:i+1,line}])))});
  });
  const result=await studioRewrite(model,{brief:'重构故事',kind:'顺叙',captions,slots:[[1],[2],[3],[4]],previous:[],feedback:''});
  assert.deepEqual(result.lines,[...captions.slice(0,3),'树下有人站立']);
});


test('the planner cannot silently reintroduce credit screens when it lacks evidence',async t=>{
  const {studioDirection}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5:7b';
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(String(url),/tags$/);
    return Response.json({models:[{name:model}]});
  });
  await assert.rejects(studioDirection(model,'Events. 叙事 三个镜头',['片头文字','站台','人群举手']),/Not enough distinct visible scenes/);
});

test('blind review scores actual rows and transitions independently, retaining honest ties',async t=>{
  const {studioReview}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5vl:7b';
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model}]});
    assert.equal(JSON.parse(String(init?.body)).prompt,'short film');
    const row={framing:4,progress:3};
    return Response.json({response:JSON.stringify({issue:'clear',note:'ok',shot1:row,shot2:row,shot3:{framing:1,progress:3},cut1to2:2,cut2to3:5})});
  });
  const result=await studioReview(model,['YWJj'],'Story review. temporal 3 short film');
  assert.deepEqual(result,{issue:'clear',note:'ok',composition:3,coherence:3.5,storytelling:3});
});

test('swapping sheet order rejects side bias and accepts a consistent visual choice',async t=>{
  const {studioCompare}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5vl:7b';
  const decisions=['left','left','right','left','left','right'];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model}]});
    const request=JSON.parse(String(init?.body));
    assert.deepEqual(request.images,[decisions.length%2?'ZGVm':'YWJj']);
    return Response.json({response:JSON.stringify({choice:decisions.shift(),evidence:'visible transition'})});
  });
  for(const expected of [0,2,1]){
    assert.equal((await studioCompare(model,['YWJj','ZGVm'],'电影')).winner,expected);
  }
  assert.equal((await studioCompare(model,['YWJj','YWJj'],'电影')).winner,0);
});

test('story review balances picture progression and evidence across the whole sequence',async t=>{
  const {studioReview}=await import('../electron/studio-assistant.ts');
  const model='qwen2.5vl:7b';
  const observations=['station','pursuit','arrival'];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).endsWith('tags')) return Response.json({models:[{name:model},{name:'qwen2.5:7b'}]});
    const request=JSON.parse(String(init?.body));
    if(request.images){
      assert.equal(request.prompt,'short film');
      const row={framing:4,progress:4};
      return Response.json({response:JSON.stringify({issue:'clear',note:'ok',shot1:row,shot2:row,shot3:row,cut1to2:3,cut2to3:4})});
    }
    assert.deepEqual(JSON.parse(request.prompt),{shots:observations});
    return Response.json({response:JSON.stringify({reason:'weak ending',thread:3,tension:2,payoff:1})});
  });
  const request='Story review. temporal 3 '+JSON.stringify({brief:'short film',observations});
  assert.equal((await studioReview(model,['YWJj'],request)).storytelling,3);
});

test('creative copy rejects invented outcomes and keeps an exact supporting observation',async t=>{
  const model='qwen2.5:7b';
  const captions=['远处有人走来','门打开了','列车驶离'];
  const responses=[
    {beat0:{shot:1,line:captions[0]},beat1:{shot:2,line:captions[1]},beat2:{shot:3,line:captions[2]}},
    {motif:'门',question:'谁来了',turn:'开门',echo:'离开'},
    {line1:'远处是谁？',line2:'门打开了',line3:'他们从此幸福地生活'},
    {line1:true,line2:true,line3:false}
  ];
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('tags')?
    Response.json({models:[{name:model}]}):Response.json({response:JSON.stringify(responses.shift())}));
  const result=await studioRewrite(model,{brief:'AI 编剧',kind:'顺叙',captions,slots:[[1],[2],[3]],previous:[],feedback:''});
  assert.deepEqual(result.lines,['远处是谁？','门打开了','列车驶离']);
});

test('matching gestures can echo a broad object class without repeating the guessed subtype',async t=>{
  const model='qwen2.5:7b';
  const captions=['人群举起旗子','两个人奔跑','远处的人举起剑'];
  const responses=[
    {beat0:{shot:1,line:captions[0]},beat1:{shot:2,line:captions[1]},beat2:{shot:3,line:captions[2]}},
    {motif:'举起',question:'谁来了',turn:'奔跑',echo:'举起'},
    {line1:'有人来',line2:'两个人奔跑',line3:'准备战斗'},
    {line1:true,line2:true,line3:true}
  ];
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('tags')?
    Response.json({models:[{name:model}]}):Response.json({response:JSON.stringify(responses.shift())}));
  const result=await studioRewrite(model,{brief:'AI 编剧',kind:'顺叙',captions,slots:[[1],[2],[3]],previous:[],feedback:''});
  assert.deepEqual(result.lines,['最初，举起的是旗子。','两个人奔跑','这一次，举起的是武器。']);
});
