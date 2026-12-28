import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { ArtifactStore } from '../electron/ai-artifacts.ts';
import { JobManager } from '../electron/ai-jobs.ts';
import { createLocalApiServer, type LocalApiOptions } from '../electron/local-api.ts';
import type { McpOptions } from '../electron/mcp.ts';

function options(port = 0): LocalApiOptions & { mcp: McpOptions } {
  return {
    port,
    token: 'test-token',
    log: () => {},
    mcp: {
      tools: [{
        name: 'test.echo',
        description: 'Echo a bounded message',
        inputSchema: { message: z.string().min(1).max(20) },
        risk: 'low' as const,
        handler: async ({ message }: { message: string }) => ({ message }),
      }],
    },
  };
}

async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token = 'test-token') {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      connection: 'close',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await response.text();
  if (!response.ok) return { status: response.status, text };
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = text.split('\n').find(line => line.startsWith('data: '));
    return { status: response.status, body: data ? JSON.parse(data.slice(6)) : null };
  }
  return { status: response.status, body: JSON.parse(text) };
}

test('MCP endpoint rejects missing and wrong bearer tokens', async () => {
  const api = createLocalApiServer(options());
  const port = await api.listen();
  try {
    assert.equal((await rpc(port, 'initialize', {}, '')).status, 401);
    assert.equal((await rpc(port, 'initialize', {}, 'wrong')).status, 401);
  } finally { await api.close(); }
});

test('MCP endpoint initializes, lists tools and calls a valid tool', async () => {
  const api = createLocalApiServer(options());
  const port = await api.listen();
  try {
    const initialized = await rpc(port, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(initialized.status, 200);
    assert.equal(initialized.body?.result?.serverInfo?.name, 'EasyShot');

    const listed = await rpc(port, 'tools/list');
    assert.equal(listed.body?.result?.tools?.[0]?.name, 'test.echo');
    assert.equal(listed.body?.result?.tools?.[0]?.inputSchema?.required?.[0], 'message');

    const called = await rpc(port, 'tools/call', { name: 'test.echo', arguments: { message: 'hello' } });
    assert.equal(called.status, 200);
    assert.equal(called.body?.result?.isError, undefined);
    assert.deepEqual(JSON.parse(called.body?.result?.content?.[0]?.text), { message: 'hello' });
  } finally { await api.close(); }
});

test('MCP endpoint accepts bounded audio-sized request bodies', async () => {
  const configured = options();
  configured.mcp.tools = [{
    name: 'test.large', description: 'Accept a bounded audio-sized payload', inputSchema: { data: z.string().max(10 * 1024 * 1024) },
    risk: 'low' as const, handler: async ({ data }: { data: string }) => ({ size: data.length }),
  }];
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  try {
    const called = await rpc(port, 'tools/call', { name: 'test.large', arguments: { data: 'x'.repeat(9 * 1024 * 1024) } });
    assert.equal(called.status, 200);
    assert.equal(JSON.parse(called.body.result.content[0].text).size, 9 * 1024 * 1024);
  } finally { await api.close(); }
});

test('MCP tool validation failures are tool errors and never invoke the handler', async () => {
  let calls = 0;
  const configured = options();
  configured.mcp.tools[0].handler = async ({ message }: { message: string }) => { calls += 1; return { message }; };
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  try {
    const called = await rpc(port, 'tools/call', { name: 'test.echo', arguments: { message: '' } });
    assert.equal(called.status, 200);
    assert.equal(called.body?.result?.isError, true);
    assert.equal(calls, 0);
  } finally { await api.close(); }
});

test('MCP unknown tools return a structured tool error', async () => {
  const api = createLocalApiServer(options());
  const port = await api.listen();
  try {
    const called = await rpc(port, 'tools/call', { name: 'test.missing', arguments: {} });
    assert.equal(called.status, 200);
    assert.equal(called.body?.result?.isError, true);
    assert.match(called.body?.result?.content?.[0]?.text, /not found|unknown/i);
  } finally { await api.close(); }
});

test('legacy path-taking project routes are not exposed', async () => {
  const configured = options();
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  try {
    for (const [path, body] of [
      ['/projects/import', { path: '/etc/passwd' }],
      ['/projects/adopt', { path: '/etc/passwd' }],
      ['/projects/00000000-0000-4000-8000-000000000001/render', { output: '/tmp/output', revision: 0 }],
    ] as const) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 404, path);
    }
  } finally { await api.close(); }
});

test('MCP server closes its loopback listener', async () => {
  const api = createLocalApiServer(options());
  const port = await api.listen();
  assert.ok(port > 0);
  await api.close();
  await assert.rejects(fetch(`http://127.0.0.1:${port}/health`));
});

test('MCP asynchronous tools return jobs that can be inspected and cancelled', async () => {
  const jobs = new JobManager();
  let started!: () => void;
  let finish!: () => void;
  const didStart = new Promise<void>(resolve => { started = resolve; });
  const canFinish = new Promise<void>(resolve => { finish = resolve; });
  const configured = options();
  configured.mcp.jobs = jobs;
  configured.mcp.tools.push({
    name: 'test.wait', description: 'Wait', inputSchema: {}, risk: 'medium', execution: 'job',
    handler: async (_args, context) => { started(); await canFinish; return { done: context.signal.aborted }; },
  });
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  try {
    const called = await rpc(port, 'tools/call', { name: 'test.wait', arguments: {} });
    const jobId = JSON.parse(called.body.result.content[0].text).jobId as string;
    await didStart;
    const running = await rpc(port, 'tools/call', { name: 'easyshot.job.get', arguments: { id: jobId } });
    assert.equal(JSON.parse(running.body.result.content[0].text).status, 'running');
    const cancelled = await rpc(port, 'tools/call', { name: 'easyshot.job.cancel', arguments: { id: jobId } });
    assert.equal(JSON.parse(cancelled.body.result.content[0].text).status, 'cancelled');
    finish();
  } finally { await api.close(); }
});

test('MCP exposes managed artifact metadata and deletion without file paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mcp-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new ArtifactStore(root);
  const artifact = await artifacts.put('capture.png', Buffer.from('png'), 'image/png');
  const configured = options();
  configured.mcp.artifacts = artifacts;
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  try {
    const found = await rpc(port, 'tools/call', { name: 'easyshot.artifact.get', arguments: { id: artifact.id } });
    const value = JSON.parse(found.body.result.content[0].text);
    assert.equal(value.name, 'capture.png');
    assert.equal(value.path, undefined);
    const listed = await rpc(port, 'tools/call', { name: 'easyshot.artifact.list', arguments: {} });
    assert.equal(JSON.parse(listed.body.result.content[0].text).artifacts.length, 1);
    const removed = await rpc(port, 'tools/call', { name: 'easyshot.artifact.delete', arguments: { id: artifact.id } });
    assert.equal(JSON.parse(removed.body.result.content[0].text).deleted, true);
  } finally { await api.close(); }
});

test('artifact downloads require authentication and return only managed bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mcp-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new ArtifactStore(root);
  const artifact = await artifacts.put('capture.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png');
  const configured = options();
  configured.mcp.artifacts = artifacts;
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  const url = `http://127.0.0.1:${port}/artifacts/${artifact.id}`;
  try {
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers: { authorization: 'Bearer test-token' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    assert.equal((await fetch(`${url}/extra`, { headers: { authorization: 'Bearer test-token' } })).status, 404);
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer test-token' } })).status, 405);
    const head = await fetch(url, { method: 'HEAD', headers: { authorization: 'Bearer test-token' } });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  } finally { await api.close(); }
});

test('closing the local API cancels active MCP jobs', async () => {
  const jobs = new JobManager();
  let started!: () => void;
  const didStart = new Promise<void>(resolve => { started = resolve; });
  let signal: AbortSignal | undefined;
  const configured = options();
  configured.mcp.jobs = jobs;
  configured.mcp.tools.push({
    name: 'test.wait', description: 'Wait', inputSchema: {}, risk: 'medium', execution: 'job',
    handler: async (_args, context) => { signal = context.signal; started(); await new Promise(() => {}); },
  });
  const api = createLocalApiServer(configured);
  const port = await api.listen();
  const called = await rpc(port, 'tools/call', { name: 'test.wait', arguments: {} });
  const jobId = JSON.parse(called.body.result.content[0].text).jobId as string;
  await didStart;
  await api.close();
  assert.equal(signal?.aborted, true);
  assert.equal(jobs.get(jobId)?.status, 'cancelled');
});
