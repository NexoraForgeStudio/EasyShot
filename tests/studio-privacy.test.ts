import test from 'node:test';
import assert from 'node:assert/strict';
import {runMediaProcess} from '../electron/media-process.ts';

test('the tracking transport sends UTF-8 paths over stdin without exposing them as command arguments',async()=>{
  const input=JSON.stringify([['/示例/private video.mp4',0,800,4]]);
  const code="process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>process.stdout.write(chunk));if(process.argv.length!==1)process.exit(2)";
  assert.equal(await runMediaProcess(process.execPath,['-e',code],{cancelled:()=>false,terminate:()=>{}},{input}),input);
});
