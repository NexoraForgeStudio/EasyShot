import test from 'node:test';
import assert from 'node:assert/strict';
import {soundRequest} from '../src/studio-sound.ts';

test('director adds sound only on explicit positive requests',()=>{
  assert.deepEqual(soundRequest('剪成宣传片，不要配乐，不要旁白'),{music:false,voice:false});
  assert.deepEqual(soundRequest('街景纪录片，自动配乐，旁白“清晨”'),{music:true,voice:true});
  assert.deepEqual(soundRequest('no background music, no narration'),{music:false,voice:false});
  assert.deepEqual(soundRequest('make a narrative film'),{music:false,voice:false});
  assert.deepEqual(soundRequest('narrate this film'),{music:false,voice:true});
  assert.deepEqual(soundRequest('make a trailer'),{music:false,voice:false});
});
