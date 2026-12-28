import test from 'node:test';
import assert from 'node:assert/strict';
import type { RecordingTimeline } from '../src/shared/model.ts';
import {laneGaps,laneSentences,outputCaptions,rippleCut} from '../src/shared/speech-track.ts';
import {parseRecordingTimeline,timelineDuration} from '../src/shared/recording-timeline.ts';

function fixture():RecordingTimeline{
  return {source:'master',segments:[{start:1000,end:11000,speed:2}],
    camera:{visible:false,x:0,y:0,width:.2,height:.2},cursor:{visible:false,clicks:false,color:'#ffffff',size:20},
    audio:{volume:1,muted:false,fadeIn:0,fadeOut:0,voiceover:{
      start:500,offset:200,volume:1,fadeIn:0,fadeOut:0,asset:{durationMs:4000,name:'test.wav',sha256:'1'.repeat(64),bytes:1000}
    }}};
}
test('output-clock trim respects speed, clip offset, existing captions and audio source position',()=>{
  const film=fixture();
  film.texts=outputCaptions(film,[{start:3500,end:4200,text:'second line'}],180);
  const trimmed=rippleCut(film,[{start:1500,end:3000}]);
  const next=parseRecordingTimeline(trimmed,11000,false,[]);
  assert.equal(timelineDuration(next),3500);
  assert.deepEqual(next.segments.map(s=>[s.start,s.end]),[[1000,4000],[7000,11000]]);
  assert.deepEqual(next.audio?.voiceoverParts?.map(p=>[p.start,p.offset,p.duration]),[[500,200,1000],[1500,2700,1300]]);
  assert.equal(next.texts?.[0].start,2000);
  assert.equal(film.texts[0].start,3500);
  assert.deepEqual(laneSentences(next,'voiceover',[{start:1200,end:1450,text:'first'},{start:1510,end:1960,text:'next'}]).map(l=>l.text),['first','next']);
});
test('leading and trailing blank time remain intact, locks and loops prevent ambiguous edits',()=>{
  const film=fixture();
  const gap={start:1500,end:3000};
  assert.deepEqual(laneGaps(film,'voiceover',[{start:120,end:820},gap,{start:3950,end:4180}],[{start:820,end:1500},{start:3000,end:3950}]),[gap]);
  assert.throws(()=>rippleCut({...film,repeat:2},[gap]));
  assert.throws(()=>rippleCut({...film,audioTrack:{locked:true,muted:false}},[gap]));
  const next=rippleCut({...film,reverse:true},[gap]);
  assert.deepEqual(next.segments.map(s=>[s.start,s.end]),[[1000,5000],[8000,11000]]);
});
