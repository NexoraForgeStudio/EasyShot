import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRecordingComposition,parseRecordingComposition,recordingZoomAt } from '../src/shared/recording-composition.ts';
test('subject path interpolates between detections and rejects reversed time',()=>{
  const zoom={start:1000,end:3000,scale:1.5,transition:200,x:.5,y:.5,follow:false,cinematic:true as const,
    subject:[{at:.25,x:.25,y:.6},{at:.75,x:.75,y:.4}]};
  const comp={...defaultRecordingComposition({width:640,height:360}),zooms:[zoom]};
  const saved=parseRecordingComposition(comp,3000,[]);
  assert.equal(recordingZoomAt(saved.zooms,1750).x,.375);
  assert.equal(recordingZoomAt(saved.zooms,2500).x,.75);
  zoom.subject.reverse();
  assert.throws(()=>parseRecordingComposition(comp,3000,[]));
});
