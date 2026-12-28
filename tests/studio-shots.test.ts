import test from 'node:test';
import assert from 'node:assert/strict';
import {coverage,shotBudget} from '../src/shared/studio-shots.ts';
test('a busy intro leaves room for the ending',()=>{
  const candidates=Array.from({length:200},(_,at)=>({at,change:200-at}));
  const selected=coverage(candidates,shotBudget(180000));
  assert.equal(selected.length,12);
  assert.ok(selected.at(-1)!.at>=180);
  assert.equal(shotBudget(1800000),32);
});
