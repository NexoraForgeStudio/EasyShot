import test from 'node:test';
import assert from 'node:assert/strict';
import {continuity} from '../src/shared/studio-story.ts';
const shots=[0,2,80,160].map((v,i)=>({thumbnail:[v],at:i*3000,label:'scene '+i,x:50,y:50,image:'',interest:6}));
const beats=[1,2,4].map(shot=>({shot,line:String(shot)}));
test('chronological edit avoids a near duplicate and rebinds the replacement caption',()=>{
  assert.deepEqual(continuity(beats,shots,'顺叙').map(b=>b.line),['1','scene 2','4']);
  assert.deepEqual(continuity(beats,shots,'闪回'),beats);
});

import {execFileSync} from 'node:child_process';
test('a chronological middle beat covers the long location change even if the model repeats the opening',{skip:!process.env.EASYSHOT_CAST},()=>{
  const times=[0,21.6,36,44,66,84,100,108,125,141];
  const candidates=times.map((at,i)=>{
    const thumbnail=[...execFileSync('ffmpeg',['-v','error','-ss',String(at),'-i',process.env.EASYSHOT_CAST!,'-frames:v','1','-vf','scale=20:12','-pix_fmt','rgb24','-f','rawvideo','-'])];
    return {...shots[0],at:at*1000,thumbnail,label:'scene '+i};
  });
  const result=continuity([1,2,10].map(shot=>({shot,line:String(shot)})),candidates,'按时间顺叙');
  assert.equal(result[0].shot,1);
  assert.ok(result[1].shot>=3&&result[1].shot<=7);
  assert.equal(result[2].shot,10);
});
