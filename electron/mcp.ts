import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z, type ZodType } from 'zod/v4';
import type { ArtifactStore } from './ai-artifacts.ts';
import type { JobContext, JobManager } from './ai-jobs.ts';

export type McpRisk = 'low' | 'medium' | 'high';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, ZodType>;
  risk: McpRisk;
  execution?: 'sync' | 'job';
  handler: (args: any, context: JobContext) => unknown | Promise<unknown>;
}

export interface McpOptions {
  tools: McpToolDefinition[];
  version?: string;
  log?: (line: string) => void;
  jobs?: JobManager;
  artifacts?: ArtifactStore;
}

function toolResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) ?? 'null' }] };
}

function errorResult(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: message }) }] };
}

function builtInTools(options: McpOptions): McpToolDefinition[] {
  const tools: McpToolDefinition[] = [];
  if (options.jobs) {
    const jobs = options.jobs;
    tools.push(
      { name: 'easyshot.job.get', description: 'Get an asynchronous EasyShot job by ID.', inputSchema: { id: z.string().uuid() }, risk: 'low', handler: ({ id }) => jobs.get(id) ?? { error: 'Job not found' } },
      { name: 'easyshot.job.list', description: 'List recent asynchronous EasyShot jobs.', inputSchema: { limit: z.number().int().min(1).max(100).default(20) }, risk: 'low', handler: ({ limit }) => ({ jobs: jobs.list().slice(0, limit) }) },
      { name: 'easyshot.job.cancel', description: 'Cancel a queued or running EasyShot job.', inputSchema: { id: z.string().uuid() }, risk: 'medium', handler: ({ id }) => jobs.cancel(id) },
    );
  }
  if (options.artifacts) {
    const artifacts = options.artifacts;
    tools.push(
      { name: 'easyshot.artifact.get', description: 'Get managed artifact metadata by opaque artifact ID.', inputSchema: { id: z.string().uuid() }, risk: 'low', handler: async ({ id }) => (await artifacts.get(id)) ?? { error: 'Artifact not found' } },
      { name: 'easyshot.artifact.list', description: 'List managed EasyShot artifacts.', inputSchema: {}, risk: 'low', handler: async () => ({ artifacts: await artifacts.list() }) },
      { name: 'easyshot.artifact.delete', description: 'Delete a managed EasyShot artifact.', inputSchema: { id: z.string().uuid() }, risk: 'medium', handler: async ({ id }) => ({ deleted: await artifacts.delete(id) }) },
      { name: 'easyshot.audio.import', description: 'Import bounded PCM WAV bytes as a managed audio artifact for recording timelines.', inputSchema: { dataUrl: z.string().min(48).max(14 * 1024 * 1024), name: z.string().min(1).max(200) }, risk: 'medium', execution: 'job', handler: async ({ dataUrl, name }) => {
        const match = /^data:audio\/wav;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
        if (!match) throw new Error('dataUrl 必须是 audio/wav Base64 数据');
        const bytes = Buffer.from(match[1], 'base64');
        if (bytes.length > 12 * 1024 * 1024 || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('仅支持 44 字节至 12 MB 的有效 PCM WAV 文件');
        return { artifact: await artifacts.put(name, bytes, 'audio/wav') };
      } },
    );
  }
  return tools;
}

export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, body: unknown, options: McpOptions): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } }));
    return;
  }
  const server = new McpServer({ name: 'EasyShot', version: options.version ?? '1.0.0' }, { capabilities: { tools: {} }, maxToolInputElements: 10000 });
  for (const tool of [...options.tools, ...builtInTools(options)]) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: tool.risk === 'low',
        destructiveHint: tool.risk === 'high',
        openWorldHint: tool.name.includes('web'),
      },
    }, async args => {
      try {
        if (tool.execution === 'job') {
          if (!options.jobs) throw new Error('Asynchronous jobs are not enabled');
          const key = args && typeof args === 'object' && typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined;
          const queued = options.jobs.enqueue({ tool: tool.name, args, key }, context => tool.handler(args, context));
          return toolResult({ jobId: queued.jobId, status: options.jobs.get(queued.jobId)?.status ?? 'queued' });
        }
        return toolResult(await tool.handler(args, { signal: new AbortController().signal, progress: () => {} }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        options.log?.(`[EasyShot:mcp] ${tool.name}: ${message}`);
        return errorResult(message);
      }
    });
  }
  const localPort = req.socket.localPort;
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    enableDnsRebindingProtection: true,
    allowedHosts: [`127.0.0.1:${localPort}`, `localhost:${localPort}`],
    maxRequestBodySize: 16 * 1024 * 1024,
  });
  await server.connect(transport);
  try {
    await transport.handleRequest(req, res, body);
  } finally {
    res.once('close', () => {
      void transport.close();
      void server.close();
    });
  }
}
