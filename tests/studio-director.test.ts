import test from 'node:test';
import assert from 'node:assert/strict';
import { direct } from '../src/shared/recording-director.ts';
import { defaultRecordingTimeline, timelineDuration } from '../src/shared/recording-timeline.ts';
import type { RecordingProject } from '../src/shared/model.ts';

test('director respects requested order, output clock and existing draft',()=>{
  const project={video:{width:640,height:360},edit:{trim:{start:0,end:9000},effects:{}}} as RecordingProject;
  const timeline={...defaultRecordingTimeline(project),speed:2};
  const shots=[250,3250,6250].map(at=>({at,x:50,y:50,label:'test',image:'',interest:6}));
  const next=direct(timeline,project,shots,{order:[3,1],seconds:2,title:'Intro',look:'soft',subtitles:false});
  assert.equal(timelineDuration(next),2000);
  assert.deepEqual(next.segments.map(s=>s.start),[6250,0]);
  assert.equal(next.composition?.zooms.length,2);
  assert.equal(next.texts?.[0].text,'Intro');
  assert.equal(timeline.segments.length,1);
  assert.equal(timeline.composition,undefined);
});

import { defaultRecordingTextLayer } from '../src/shared/recording-text.ts';

test('reordered shots carry clipped captions across different segment speeds',()=>{
  const project={video:{width:640,height:360},edit:{trim:{start:0,end:9000},effects:{}}} as RecordingProject;
  const timeline=defaultRecordingTimeline(project);
  timeline.segments=[{start:0,end:4000,speed:2},{start:6000,end:9000,speed:1}];
  timeline.texts=[{...defaultRecordingTextLayer('asr_1',5000),start:500,end:2800}];
  const shots=[0,6000].map(at=>({at,x:50,y:50,label:'test',image:'',interest:6}));
  const next=direct(timeline,project,shots,{order:[2,1],seconds:2,title:'',look:'soft',subtitles:false});
  assert.deepEqual(next.texts?.map(t=>[t.start,t.end]),[[0,800],[1500,2000]]);
  assert.equal(new Set(next.texts?.map(t=>t.id)).size,2);
  assert.equal(timeline.texts[0].end,2800);
});

import {storyArc} from '../src/shared/studio-story.ts';
test('story beats use unique source shots and reserve a longer resolution',()=>{
  const project={video:{width:640,height:360},edit:{trim:{start:0,end:9000},effects:{}}} as RecordingProject;
  const shots=[0,3000,6000].map(at=>({at,x:50,y:50,label:'test',image:'',interest:6}));
  const beats=storyArc({opening:{shot:2,line:'intro'},development:[{shot:2,line:'duplicate'},{shot:8,line:'invalid'}],ending:{shot:1,line:'end'}},shots);
  assert.deepEqual(beats.map(b=>b.shot),[2,3,1]);
  const next=direct(defaultRecordingTimeline(project),project,shots,{order:[2,3,1],weights:[1,.85,1.2],seconds:6,title:'',look:'natural',subtitles:false});
  assert.equal(timelineDuration(next),6000);
  assert.ok(next.segments[2].end>next.segments[1].end-6000);
});

test('beat cuts preserve the source draft and trim existing music loops to the new clock',()=>{
  const project={video:{width:640,height:360},edit:{trim:{start:0,end:9000},effects:{}}} as RecordingProject;
  const timeline=defaultRecordingTimeline(project);
  const clip={volume:.5,start:0,offset:0,fadeIn:200,fadeOut:200};
  timeline.audio={volume:1,muted:false,fadeIn:0,fadeOut:0,
    music:{...clip,asset:{durationMs:1800} as import('../src/shared/model.ts').RecordingMusic},
    musicParts:[0,1800,3600].map(start=>({...clip,start,duration:1800,id:String(start)}))};
  const shots=[0,3000].map(at=>({at,x:50,y:50,label:'test',image:'',interest:6}));
  const next=direct(timeline,project,shots,{order:[1,2],seconds:2,title:'',look:'soft',subtitles:false},[1120]);
  assert.equal(next.segments[0].end,1120);
  assert.deepEqual(next.audio?.musicParts?.map(p=>[p.duration,p.fadeOut]),[[1800,200],[200,0]]);
  assert.equal(timeline.audio.musicParts?.length,3);
});

test('beat selection budgets for a short final shot without reading past the source',()=>{
  const project={video:{width:640,height:360},edit:{trim:{start:0,end:144000},effects:{}}} as RecordingProject;
  const timeline=defaultRecordingTimeline(project);
  const shots=[0,66000,141120].map(at=>({at,x:50,y:50,label:'test',image:'',interest:6}));
  const film=direct(timeline,project,shots,{order:[1,2,3],weights:[1,.85,1.2],seconds:9,title:'',look:'natural',subtitles:false},[2820,5320,5950,6580]);
  assert.equal(timelineDuration(film),9000);
  assert.equal(film.segments[1].end,66000+6580-2820);
  assert.ok(film.segments[2].end<=144000);
});
