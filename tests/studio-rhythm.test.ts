import test from 'node:test';
import assert from 'node:assert/strict';
import {detectBeats,snapCut} from '../src/shared/studio-rhythm.ts';
test('beat grid measures phase and respects source and clip boundaries',()=>{
  const signal=new Float32Array(8000*8);
  for(let i=800;i<signal.length;i+=4000) signal[i]=1;
  const beats=detectBeats(signal,8000);
  assert.deepEqual(beats.slice(0,4),[100,600,1100,1600]);
  assert.equal(snapCut(beats,1020,450,1090),600);
  assert.equal(snapCut(beats,1020,800,1300),1100);
  assert.deepEqual(detectBeats(new Float32Array(80000),8000),[]);
});
