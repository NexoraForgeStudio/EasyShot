import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewPositions,better,recutWeights,type Assessment} from '../src/shared/studio-contest.ts';
import type {RecordingTimeline} from '../src/shared/model.ts';
const draft={segments:[{start:0,end:9000}]} as RecordingTimeline;
const assessment:Assessment={composition:3,coherence:4,warnings:0,issue:'clear',black:0,freeze:false,gaps:0,drift:22};
test('comparison preserves ties and rejects better-looking edits with new defects or timing loss',()=>{
  const a={draft,assessment},b={draft,assessment:{...assessment,composition:5}};
  assert.equal(better(a,b),true);
  assert.equal(better(a,a),false);
  for(const change of [{black:1},{gaps:1},{drift:100},{freeze:true},{issue:'cropped'},{warnings:1}]){
    assert.equal(better(a,{draft,assessment:{...b.assessment,...change}}),false);
  }
  assert.equal(better(a,{...b,draft:{...draft,segments:[{start:0,end:8000}]}}),false);
  assert.notDeepEqual(recutWeights([1,1,1],assessment,1),recutWeights([1,1,1],assessment,2));
});

test('very short opening and closing shots both reach visual review after speed changes and reversal',()=>{
  const segments=[{start:0,end:400,speed:2},{start:700,end:8700},{start:9000,end:9800}];
  const [first,middle,last]=reviewPositions({...draft,segments});
  assert.ok(first<.023&&middle===.5&&last>.91);
  const reverse=reviewPositions({...draft,segments,reverse:true});
  assert.ok(reverse[0]<.09&&reverse[2]>.977);
});

test('story comparison rewards a supported payoff but cannot override new defects',()=>{
  const earlier={draft,assessment:{...assessment,composition:5,storytelling:1}};
  const stronger={draft,assessment:{...assessment,composition:3,storytelling:5}};
  assert.ok(better(earlier,stronger));
  assert.equal(better(earlier,{draft,assessment:{...stronger.assessment,gaps:1}}),false);
});

test('story review sees each chapter midpoint on the finished playback clock',()=>{
  const segments=Array.from({length:6},(_,i)=>({start:i*2000,end:i*2000+1000}));
  assert.deepEqual(reviewPositions({...draft,segments},true),[1,3,5,7,9,11].map(n=>n/12));
});

import {motionPositions} from '../src/shared/studio-contest.ts';
test('blind review follows three phases of each rendered shot including speed changes',()=>{
  const film={...draft,segments:[{start:0,end:2000,speed:2},{start:3000,end:6000}]};
  assert.deepEqual(motionPositions(film).map(n=>Math.round(n*4000)),[120,500,880,1360,2500,3640]);
  assert.equal(motionPositions({...film,reverse:true})[1],.375);
});
