import test from 'node:test';
import assert from 'node:assert/strict';
import {aestheticScore} from '../src/shared/studio-aesthetic.ts';
import {continuity} from '../src/shared/studio-story.ts';
const critique={framing:5,lighting:5,separation:5,scale:'medium' as const,crowded:false};
test('a flat or clipped frame cannot receive full marks even with an optimistic model',()=>{
  assert.equal(aestheticScore(critique,[0,0,0,0,0,0]),10);
  assert.equal(aestheticScore(critique,[30,50,30,200,100,150]),100);
});
test('the director favors a clear alternate view over a poorly exposed middle shot',()=>{
  const shots=[70,10,95,80].map((quality,i)=>({at:i*3000,label:'scene '+i,image:'',x:50,y:50,interest:6,quality,critique}));
  const beats=[1,2,4].map(shot=>({shot,line:String(shot)}));
  assert.deepEqual(continuity(beats,shots,'顺叙').map(b=>b.shot),[1,3,4]);
});
