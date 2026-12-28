import assert from 'node:assert/strict';
import test from 'node:test';
import { JobManager } from '../electron/ai-jobs.ts';

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test('jobs expose queued, running and succeeded states', async () => {
  const manager = new JobManager();
  const work = deferred();
  const queued = manager.enqueue({ tool: 'test.wait', args: {}, key: 'one' }, async () => work.promise);
  assert.equal(manager.get(queued.jobId)?.status, 'queued');

  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(manager.get(queued.jobId)?.status, 'running');
  work.resolve({ answer: 42 });
  await work.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(manager.get(queued.jobId), {
    id: queued.jobId, tool: 'test.wait', status: 'succeeded', progress: 1,
    createdAt: manager.get(queued.jobId)?.createdAt, startedAt: manager.get(queued.jobId)?.startedAt,
    finishedAt: manager.get(queued.jobId)?.finishedAt, result: { answer: 42 },
  });
  assert.equal(manager.list()[0].id, queued.jobId);
  await manager.close();
});

test('idempotency keys reuse a job and reject conflicting arguments', async () => {
  const manager = new JobManager();
  const first = manager.enqueue({ tool: 'test.echo', args: { value: 'a' }, key: 'same' }, async () => 'ok');
  const second = manager.enqueue({ tool: 'test.echo', args: { value: 'a' }, key: 'same' }, async () => 'wrong');
  assert.equal(first.jobId, second.jobId);
  assert.throws(() => manager.enqueue({ tool: 'test.echo', args: { value: 'b' }, key: 'same' }, async () => 'bad'), /idempotency/i);
  await manager.close();
});

test('failed jobs retain an error and do not become unhandled rejections', async () => {
  const manager = new JobManager();
  const job = manager.enqueue({ tool: 'test.fail', args: {} }, async () => { throw new Error('expected failure'); });
  await new Promise<void>(resolve => setTimeout(resolve, 10));
  assert.equal(manager.get(job.jobId)?.status, 'failed');
  assert.equal(manager.get(job.jobId)?.error, 'expected failure');
  await manager.close();
});

test('cancelling a running job aborts its signal and ignores late results', async () => {
  const manager = new JobManager();
  const work = deferred();
  let signal: AbortSignal | undefined;
  const job = manager.enqueue({ tool: 'test.cancel', args: {} }, async context => {
    signal = context.signal;
    return work.promise;
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(manager.cancel(job.jobId).status, 'cancelled');
  assert.equal(signal?.aborted, true);
  work.resolve({ late: true });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(manager.get(job.jobId)?.status, 'cancelled');
  assert.equal(manager.get(job.jobId)?.result, undefined);
  await manager.close();
});

test('queued jobs can be cancelled before their handler starts', async () => {
  const manager = new JobManager();
  let called = false;
  const job = manager.enqueue({ tool: 'test.queued', args: {} }, async () => { called = true; });
  manager.cancel(job.jobId);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(called, false);
  assert.equal(manager.get(job.jobId)?.status, 'cancelled');
  await manager.close();
});

test('job history is bounded and exposes progress updates', async () => {
  const manager = new JobManager({ maxJobs: 2 });
  for (let index = 0; index < 3; index += 1) {
    const job = manager.enqueue({ tool: 'test.progress', args: { index } }, async context => {
      context.progress(0.5, 'halfway');
      return index;
    });
    await new Promise<void>(resolve => setTimeout(resolve, 5));
    assert.equal(manager.get(job.jobId)?.progress, 1);
  }
  const listed = manager.list();
  assert.equal(listed.length, 2);
  assert.deepEqual(listed.map(item => item.result), [2, 1]);
  await manager.close();
});

test('closing cancels queued jobs and rejects new work', async () => {
  const manager = new JobManager();
  const job = manager.enqueue({ tool: 'test.close', args: {} }, async () => 'never');
  await manager.close();
  assert.equal(manager.get(job.jobId)?.status, 'cancelled');
  assert.throws(() => manager.enqueue({ tool: 'test.close', args: {} }, async () => 'late'), /closed/i);
});
