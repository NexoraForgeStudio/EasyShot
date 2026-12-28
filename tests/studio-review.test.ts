import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewDraft } from '../src/shared/studio-review.ts';
import { defaultRecordingTextLayer } from '../src/shared/recording-text.ts';
import { defaultRecordingAdjust } from '../src/shared/recording-post.ts';
const base={source:'master' as const,camera:{visible:false,x:0,y:0,width:.2,height:.2},
  cursor:{visible:false,clicks:false,size:20,color:'#ffffff'},segments:[{start:0,end:1000}]};
test('review requires measured evidence and respects locks and manual titles',()=>{
  const text={...defaultRecordingTextLayer('asr_0',1000),y:1};
  const timeline={...base,texts:[text,{...text,id:'manual'}]};
  const r=reviewDraft(timeline,720,1500,[10,11,12],'dark');
  assert.equal(r.next.adjust?.brightness,7);
  assert.equal(r.next.texts?.[0].y,.84);
  assert.equal(r.next.texts?.[1].y,1);
  assert.equal(text.y,1);
  assert.ok(r.warnings.includes('时长偏差'));
  assert.equal(reviewDraft(base,720,1000,[100,110,200],'dark').next.adjust,undefined);
  assert.deepEqual(reviewDraft({...timeline,track:{hidden:false,muted:false,locked:true}},720,1000,[10,11,12],'dark').fixes,[]);
  assert.equal(reviewDraft({...base,adjust:{...defaultRecordingAdjust,opacity:0}},720,1000,[0,0,0],'dark').next.adjust?.opacity,100);
});
