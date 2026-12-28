import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { InputCapture } from '../electron/input.ts';
import type { RecordingInput } from '../src/shared/model.ts';

const binary = fileURLToPath(new URL('./fixtures/input-helper.mjs', import.meta.url));

test('input process lifecycle forwards validated events, rejects permission failure and supports restart', async () => {
  const capture=new InputCapture(process.execPath,[binary]), events:RecordingInput[]=[];
  try {
    await assert.rejects(capture.start('screen','2',event=>events.push(event)),/permission denied/);
    await capture.start('screen','1',event=>events.push(event));
    await assert.rejects(capture.start('screen','1',()=>{}),/已经/);
    await wait(80);
    assert.deepEqual(events,[{type:'shortcut',label:'Cmd+S'}]);
  } finally { capture.stop(); }
});

test('stopping input capture while waiting for native readiness settles the pending request', async () => {
  const capture=new InputCapture(process.execPath,[binary]);
  const pending=capture.start('screen','3',()=>{});
  capture.stop();
  await assert.rejects(pending,/取消|停止/);
});
