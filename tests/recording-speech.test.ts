import test from 'node:test';
import assert from 'node:assert/strict';
import { speechCaptions } from '../src/shared/recording-speech.ts';
import type { RecordingTimeline } from '../src/shared/model.ts';

test('speech follows cut order, source speed and repeat without mutating source timestamps',()=>{
  const timeline = {segments:[{start:1000,end:2000,speed:2},{start:0,end:500}],repeat:2} as RecordingTimeline;
  const words = [{start:0,end:400,text:'First.'},{start:550,end:800,text:'Removed.'},{start:1100,end:1900,text:'Last.'}];
  const layers = speechCaptions(timeline,words,720);
  assert.deepEqual(layers.map(l=>[l.start,l.end,l.text]),[[50,450,'Last.'],[500,900,'First.'],[1050,1450,'Last.'],[1500,1900,'First.']]);
  assert.equal(words[2].start,1100);
});

test('delete only an unambiguous quote with exact word boundaries',async()=>{
  const {findQuote}=await import('../src/shared/recording-speech.ts');
  const words=[{start:0,end:400,text:' Hello,'},{start:450,end:900,text:' world!'}];
  assert.deepEqual(findQuote(words,'hello world'),{start:0,end:900,text:'hello world'});
  assert.equal(findQuote([...words,...words],'Hello'),undefined);
  assert.equal(findQuote(words,'hell'),undefined);
});

test('smart moves group distant clicks and preserve existing moves',async()=>{
  const {smartMoves}=await import('../src/shared/recording-zoom-suggestions.ts');
  const timeline={segments:[{start:0,end:4000},{start:6000,end:8500}]} as RecordingTimeline;
  const moves=smartMoves(timeline,[{type:'click',at:700,x:.2,y:.2},{type:'click',at:1800,x:.8,y:.7}]);
  assert.equal(moves.length,2);
  assert.equal(moves[0].follow,true);
  assert.equal(moves[1].scale,1.12);
  assert.deepEqual(smartMoves({...timeline,composition:{zooms:moves} as any},[]),[]);
});
