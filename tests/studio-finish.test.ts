import test from 'node:test';
import assert from 'node:assert/strict';
import { finishFilm } from '../src/shared/studio-finish.ts';
import { parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
const base={source:'master' as const,camera:{visible:false,x:0,y:0,width:.2,height:.2},
  cursor:{visible:false,clicks:false,size:20,color:'#ffffff'},segments:[{start:0,end:1000},{start:1000,end:2000}]};
test('film styles respect locked sound, short clips and user mute',()=>{
  for(const look of ['natural','punch','soft'] as const){
    const next=finishFilm({...base,track:{locked:false,muted:true,hidden:false}},look);
    assert.equal(next.audio?.muted,true);
    assert.equal(next.segments[1].animation?.fadeIn,look==='soft');
    parseRecordingTimeline(next,2000,false,[]);
  }
  assert.equal(finishFilm({...base,audioTrack:{locked:true,muted:false}},'soft').audio,undefined);
  assert.equal(finishFilm({...base,segments:[{start:0,end:100}]},'soft').audio?.fadeOut,25);
});
