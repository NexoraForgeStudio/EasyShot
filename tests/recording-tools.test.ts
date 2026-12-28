import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityRanges, cutGaps, silenceRanges } from '../src/shared/recording-silence.ts';
import { duckFilter, duckRanges } from '../src/shared/recording-duck.ts';
import type { RecordingTimeline } from '../src/shared/model.ts';

test('silence requires all channels, leaves a speech margin and preserves segment speed', () => {
  const silent = new Float32Array(32000);
  const sound = silent.slice().fill(.2, 0, 8000).fill(.2, 24000);
  const gaps = silenceRanges([silent,sound],16000,-40,800);
  assert.deepEqual(gaps,[{start:620,end:1380}]);
  assert.deepEqual(cutGaps([{start:0,end:2000,speed:2}],gaps),[
    {start:0,end:620,speed:2},{start:1380,end:2000,speed:2}
  ]);
  assert.deepEqual(activityRanges([sound],16000,2000),[{start:0,end:620},{start:1380,end:2000}]);
  assert.deepEqual(activityRanges([silent],16000,2000),[]);
});

test('ducking follows cut, speed, repeat, reverse and mute', () => {
  const timeline = { segments:[{start:1000,end:3000,speed:2}],repeat:2,reverse:true,duckMusic:[{start:1000,end:1600}] } as RecordingTimeline;
  assert.deepEqual(duckRanges(timeline),[{start:700,end:1000},{start:1700,end:2000}]);
  assert.match(duckFilter(timeline),/eval=frame/);
  assert.equal(duckFilter({...timeline,track:{locked:false,hidden:false,muted:true}}),'');
});
