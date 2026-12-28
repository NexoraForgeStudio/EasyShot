import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {setup,finish} from './annotation-fixture';

test('blind runoff on real contact sheets in both orders',async()=>{
  const dir=process.env.EASYSHOT_SHEETS;
  test.skip(!dir,'Three ordered contact sheets required');
  test.setTimeout(310000);
  const {app,page,root}=await setup();
  try{
    const sheets=await Promise.all([0,1,2].map(async i=>(await readFile(dir+'/sheet'+i+'.jpg')).toString('base64')));
    let best=0;
    for(const i of [1,2]){
      const vote=await page.evaluate(images=>window.easyshot.studioCompare('qwen2.5vl:7b',images,
        '自主重构故事，生成不同叙事，剪成24秒连贯的电影级短片，六个镜头，讲清整部默片的冲突与结局，自动优化重剪对比，音乐卡点，不加字。'),[sheets[best],sheets[i]]);
      if(!vote.ok) throw Error(vote.error);
      console.log('comparison',best,i,vote.value);
      expect([0,1,2]).toContain(vote.value.winner);
      if(vote.value.winner===2) best=i;
    }
    console.log('selected',best);
  }finally{await finish(app,root);}
});

test('rescore three rendered films and write dramatic copy from the winning observations',async()=>{
  const dir=process.env.EASYSHOT_SHEETS;
  test.skip(!dir||!process.env.EASYSHOT_OBSERVATIONS,'Requires the matching source observations');
  test.setTimeout(600000);
  const {app,page,root}=await setup();
  try{
    const observations:string[][]=JSON.parse(await readFile(process.env.EASYSHOT_OBSERVATIONS!,'utf8'));
    const {merit}=await import('../../src/shared/studio-contest');
    const scores:number[]=[];
    const sheets:string[]=[];
    let best=0;
    const brief='自主重构故事，生成不同叙事，剪成24秒连贯的电影级短片，六个镜头，讲清整部默片的冲突与结局，自动优化重剪对比，音乐卡点，不加字。';
    for(const i of [0,1,2]){
      const image=(await readFile(dir+'/sheet'+i+'.jpg')).toString('base64');
      sheets.push(image);
      const result=await page.evaluate(({image,request})=>window.easyshot.studioReview('qwen2.5vl:7b',[image],request),
        {image,request:'Story review. temporal 6 '+JSON.stringify({brief,observations:observations[i]})});
      if(!result.ok) throw Error(result.error);
      const r=result.value;
      expect(r.storytelling).toBeGreaterThanOrEqual(1);
      const score=merit({composition:r.composition!,coherence:r.coherence!,storytelling:r.storytelling,
        issue:r.issue==='unreadable'?'clear':r.issue,warnings:0,freeze:false,black:0,gaps:0,drift:21});
      scores.push(score);
      console.log('review',i,r,score);
      if(score>scores[best]) best=i;
      else if(i&&score===scores[best]){
        const vote=await page.evaluate(({images,brief})=>window.easyshot.studioCompare('qwen2.5vl:7b',images,brief),
          {images:[sheets[best],image],brief});
        if(!vote.ok) throw Error(vote.error);
        console.log('vote',vote.value);
        if(vote.value.winner===2) best=i;
      }
    }
    const script=await page.evaluate(({captions,best})=>window.easyshot.studioRewrite('qwen2.5vl:7b',{
      kind:(['顺叙','倒叙','插叙'] as const)[best],brief:'AI 编剧，给这六个镜头写一段有悬念、前后呼应的电影预告旁白。',
      slots:captions.map((_,i)=>[i+1]),previous:[],feedback:'',captions}),{captions:observations[best],best});
    if(!script.ok) throw Error(script.error);
    expect(script.value.lines).toHaveLength(6);
    expect(script.value.order).toEqual([1,2,3,4,5,6]);
    console.log('decision',JSON.stringify({scores,best,lines:script.value.lines}));
  }finally{await finish(app,root);}
});
