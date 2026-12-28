import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { handleMcpRequest, type McpOptions } from './mcp.ts';

/** A deliberately small, loopback-only control surface for agent-driven recording/editing.
 * It is dormant unless EASYSHOT_API_TOKEN is set, so normal app behaviour is unchanged. */
export interface LocalApiOptions {
  port: number;
  token: string;
  mcp?: McpOptions;
  log: (line: string) => void;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const value: unknown = text ? JSON.parse(text) : {};
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be a JSON object');
        resolve(value as Record<string, unknown>);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

export function createLocalApiServer(options: LocalApiOptions) {
  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (req.headers.authorization !== `Bearer ${options.token}`) { send(res, 401, { ok: false, error: 'unauthorized' }); return; }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const parts = url.pathname.split('/').filter(Boolean);
        const method = req.method ?? 'GET';

        if (parts.length === 1 && parts[0] === 'mcp') {
          if (!options.mcp) { send(res, 404, { ok: false, error: 'MCP is not enabled' }); return; }
          if (method !== 'POST') { send(res, 405, { ok: false, error: 'method not allowed', allow: 'POST' }); return; }
          const body = await readBody(req);
          await handleMcpRequest(req, res, body, options.mcp);
          return;
        }
        if (parts[0] === 'artifacts') {
          const artifacts = options.mcp?.artifacts;
          if (!artifacts || parts.length !== 2) { send(res, 404, { ok: false, error: 'artifact not found' }); return; }
          if (!['GET', 'HEAD'].includes(method)) { send(res, 405, { ok: false, error: 'method not allowed', allow: 'GET, HEAD' }); return; }
          const opened = method === 'HEAD' ? undefined : await artifacts.open(parts[1]);
          const artifact = opened?.artifact ?? await artifacts.get(parts[1]);
          if (!artifact) { send(res, 404, { ok: false, error: 'artifact not found' }); return; }
          const encodedName = encodeURIComponent(artifact.name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
          res.writeHead(200, {
            'Content-Type': artifact.mimeType,
            'Content-Length': artifact.size,
            'Content-Disposition': `inline; filename*=UTF-8''${encodedName}`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          if (method === 'HEAD') { res.end(); return; }
          const stream = opened!.stream;
          res.once('close', () => stream.destroy());
          stream.on('error', () => res.destroy());
          stream.pipe(res);
          return;
        }
        if (method === 'GET' && parts.length === 1 && parts[0] === 'health') {
          send(res, 200, { ok: true, app: 'EasyShot', port: options.port });
          return;
        }
        send(res, 404, { ok: false, error: 'not found' });
      } catch (error) {
        options.log(`[EasyShot:local-api] ${String(error)}`);
        if (!res.headersSent) send(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });

  return {
    async listen(): Promise<number> {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(options.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('EasyShot API did not bind a TCP port');
      options.log(`[EasyShot:local-api] listening on 127.0.0.1:${address.port}`);
      return address.port;
    },
    async close(): Promise<void> {
      await options.mcp?.jobs?.close();
      await options.mcp?.artifacts?.cleanup();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
