import test from 'node:test';
import assert from 'node:assert/strict';
import { installModel,stopModel } from '../electron/studio-models.ts';

test('Ollama pull checks the installed tag after success and cancels pending transfers',async t=>{
  let present=false,abort=false;
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/tags')) return Response.json({models:present?[{name:'qwen2.5vl:7b'}]:[]});
    assert.equal(url,'http://127.0.0.1:11434/api/pull');
    assert.equal(options.redirect,'error');
    assert.equal(JSON.parse(String(options.body)).model,'qwen2.5vl:7b');
    if(abort) {
      stopModel();
      options.signal!.throwIfAborted();
    }
    present=true;
    return Response.json({status:'success'});
  });
  await assert.rejects(installModel('arbitrary'),/Unknown/);
  assert.equal(await installModel('qwen2.5vl:7b'),true);
  present=false;abort=true;
  await assert.rejects(installModel('qwen2.5vl:7b'),{name:'AbortError'});
});

test('remote Ollama aliases never receive editing prompts or sampled frames', async t => {
  const { studioModels, studioPlan, studioVision } = await import('../electron/studio-assistant.ts');
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json({ models: [
      { name: 'local' }, { name: 'remote:cloud' },
      { name: 'private-alias', remote_model: 'hosted' },
      { name: 'qwen2.5vl:7b', remote_host: 'https://example.invalid' },
    ] });
  });
  assert.deepEqual(await studioModels(), ['local']);
  await assert.rejects(studioPlan('private-alias', 'mute'), /unavailable/);
  await assert.rejects(studioVision('qwen2.5vl:7b', ['YWJj'], 'review'), /Install/);
  assert.ok(requests.every(url => url.endsWith('/tags')));
});
