import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { checkTrustedClientAccess } from '../../server/trustedClientGuard';
import { computeTomlLineDiff } from '../../server/everosTomlDiff';
import { createMcpRouter } from '../../server/routesMcp';
import { createEverOSRouter } from '../../server/routesEverOS';
import { defaultRbacStore } from '../../server/rbacStore';

async function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('trustedClientGuard', () => {
  const originalCidrs = process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;
  afterEach(() => {
    if (originalCidrs === undefined) delete process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;
    else process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = originalCidrs;
  });

  const makeReq = (remoteAddress: string, headers: Record<string, string> = {}) =>
    ({
      socket: { remoteAddress },
      headers,
      get(name: string) {
        return headers[name.toLowerCase()];
      },
    }) as unknown as express.Request;

  it('returns 503 when CLAWDOCK_HERMES_CLIENT_CIDRS is unset or invalid', () => {
    delete process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;
    const unset = checkTrustedClientAccess(makeReq('127.0.0.1'));
    expect(unset.ok).toBe(false);
    if ('status' in unset) expect(unset.status).toBe(503);

    process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = 'not-a-cidr';
    const invalid = checkTrustedClientAccess(makeReq('127.0.0.1'));
    expect(invalid.ok).toBe(false);
    if ('status' in invalid) expect(invalid.status).toBe(503);
  });

  it('enforces CIDR allowlist including IPv4-mapped IPv6 addresses', () => {
    process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = '127.0.0.1/32,10.0.0.0/8';
    expect(checkTrustedClientAccess(makeReq('127.0.0.1')).ok).toBe(true);
    expect(checkTrustedClientAccess(makeReq('::ffff:127.0.0.1')).ok).toBe(true);
    expect(checkTrustedClientAccess(makeReq('10.42.0.5')).ok).toBe(true);

    const denied = checkTrustedClientAccess(makeReq('203.0.113.10'));
    expect(denied.ok).toBe(false);
    if ('status' in denied) expect(denied.status).toBe(403);
  });

  it('blocks cross-site Sec-Fetch-Site and mismatched Origin headers', () => {
    process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = '127.0.0.1/32';
    const crossSite = checkTrustedClientAccess(
      makeReq('127.0.0.1', { 'sec-fetch-site': 'cross-site' })
    );
    expect(crossSite.ok).toBe(false);
    if ('status' in crossSite) expect(crossSite.status).toBe(403);

    const badOrigin = checkTrustedClientAccess(
      makeReq('127.0.0.1', { host: 'localhost:3000', origin: 'https://evil.example' })
    );
    expect(badOrigin.ok).toBe(false);
    if ('status' in badOrigin) expect(badOrigin.status).toBe(403);

    const sameOrigin = checkTrustedClientAccess(
      makeReq('127.0.0.1', { host: 'localhost:3000', origin: 'http://localhost:3000' })
    );
    expect(sameOrigin.ok).toBe(true);
  });
});

describe('computeTomlLineDiff', () => {
  it('detects identical content and changed lines accurately', () => {
    const unchanged = computeTomlLineDiff('port = 8888\nlog_level = "info"\n', 'port = 8888\nlog_level = "info"\n');
    expect(unchanged.hasChanges).toBe(false);
    expect(unchanged.addedCount).toBe(0);
    expect(unchanged.removedCount).toBe(0);

    const changed = computeTomlLineDiff(
      'port = 8888\nlog_level = "info"\n',
      'port = 8888\nlog_level = "debug"\nhybrid_mrag_alpha = 0.75\n'
    );
    expect(changed.hasChanges).toBe(true);
    expect(changed.removedCount).toBe(1);
    expect(changed.addedCount).toBe(2);
    expect(changed.lines.some((l) => l.type === 'remove' && l.line.includes('info'))).toBe(true);
    expect(changed.lines.some((l) => l.type === 'add' && l.line.includes('debug'))).toBe(true);
  });
});

describe('RBAC route mappings for EverOS TOML and restart', () => {
  it('requires config:write on GET /api/everos/toml-config and containers:exec on POST /api/everos/restart', () => {
    expect(defaultRbacStore.resolveRequiredPermissionForPath('/api/everos/toml-config', 'GET')).toBe('config:write');
    expect(defaultRbacStore.resolveRequiredPermissionForPath('/api/everos/toml-config', 'POST')).toBe('config:write');
    expect(defaultRbacStore.resolveRequiredPermissionForPath('/api/everos/toml-config/diff', 'POST')).toBe('config:write');
    expect(defaultRbacStore.resolveRequiredPermissionForPath('/api/everos/restart', 'POST')).toBe('containers:exec');
  });
});

describe('MCP probe tools/list & sync-everos endpoints', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
  });

  it('probes Streamable HTTP JSON/SSE initialize, captures session ID, and lists tools', async () => {
    const fakeMcp = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const rpc = body ? JSON.parse(body) : {};
        if (rpc.method === 'initialize') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Mcp-Session-Id': 'sess-123',
          });
          res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                protocolVersion: '2025-03-26',
                serverInfo: { name: 'everos-mcp', version: '0.4.0' },
              },
            })}\n\n`
          );
          return;
        }
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        if (rpc.method === 'tools/list') {
          expect(req.headers['mcp-session-id']).toBe('sess-123');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  { name: 'everos_search', description: 'Hybrid BM25 + LanceDB memory recall' },
                  { name: 'everos_store', description: 'Store a Markdown memory item' },
                ],
              },
            })
          );
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => fakeMcp.listen(0, '127.0.0.1', resolve));
    servers.push(fakeMcp);
    const mcpAddr = fakeMcp.address();
    if (!mcpAddr || typeof mcpAddr === 'string') throw new Error('bad fake mcp addr');

    let persisted: Record<string, any> = { configs: {} };
    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => persisted,
        savePersistence: (next) => {
          persisted = next;
        },
        log: () => {},
      })
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    const probeRes = await fetch(`${baseUrl}/api/mcp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${mcpAddr.port}/mcp` }),
    });
    expect(probeRes.status).toBe(200);
    const probeJson = await probeRes.json();
    expect(probeJson.reachable).toBe(true);
    expect(probeJson.transportDetected).toBe('http');
    expect(probeJson.protocolVersion).toBe('2025-03-26');
    expect(probeJson.serverInfo).toEqual({ name: 'everos-mcp', version: '0.4.0' });
    expect(probeJson.tools).toHaveLength(2);
    expect(probeJson.tools[0].name).toBe('everos_search');

    // Sync to all 4 agents (deduplicates pre-existing entry)
    persisted = {
      configs: {
        'hermes-agent': { mcpServers: [{ id: 'mcp-everos', name: 'everos', url: 'http://old:8080' }] },
      },
    };
    const syncRes = await fetch(`${baseUrl}/api/mcp/sync-everos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${mcpAddr.port}/mcp` }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = await syncRes.json();
    expect(syncJson.updatedAgents).toEqual(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']);
    for (const agentId of syncJson.updatedAgents) {
      const list = persisted.configs[agentId].mcpServers;
      expect(list.filter((s: any) => s.id === 'mcp-everos')).toHaveLength(1);
      expect(list.find((s: any) => s.id === 'mcp-everos').url).toBe(
        `http://127.0.0.1:${mcpAddr.port}/mcp`
      );
    }

    // Blocks metadata hosts and embedded credentials
    const blockedRes = await fetch(`${baseUrl}/api/mcp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
    });
    expect(blockedRes.status).toBe(400);
  });

  it('does not follow HTTP redirects during /api/mcp/probe', async () => {
    const redirectServer = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
    servers.push(redirectServer);
    const addr = redirectServer.address();
    if (!addr || typeof addr === 'string') throw new Error('bad redirect addr');

    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => ({}),
        savePersistence: () => {},
        log: () => {},
      })
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    const probeRes = await fetch(`${baseUrl}/api/mcp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${addr.port}/mcp` }),
    });
    expect(probeRes.status).toBe(200);
    const json = await probeRes.json();
    expect(json.reachable).toBe(false);
    expect(json.httpStatus).toBe(302);
  });
});

describe('EverOS routes: offline zeros, TOML CIDR guard, diff, and restart', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];
  const origCidrs = process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;
  const origStorageDir = process.env.EVEROS_STORAGE_DIR;

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (origCidrs === undefined) delete process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;
    else process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = origCidrs;
    if (origStorageDir === undefined) delete process.env.EVEROS_STORAGE_DIR;
    else process.env.EVEROS_STORAGE_DIR = origStorageDir;
  });

  it('returns honest zeros when daemon is offline, guards TOML with CIDR allowlist, diffs, and handles restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everos-ops-test-'));
    tempDirs.push(dir);
    process.env.EVEROS_STORAGE_DIR = dir;
    delete process.env.CLAWDOCK_HERMES_CLIENT_CIDRS;

    const app = express();
    app.use(express.json());
    app.use(createEverOSRouter().router);
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    // Offline status emits real zeros & sampleMode
    await fetch(`${baseUrl}/api/everos/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: 'http://127.0.0.1:1' }),
    });
    const statusRes = await fetch(`${baseUrl}/api/everos/status`);
    expect(statusRes.status).toBe(200);
    const status = await statusRes.json();
    expect(status.daemonReachable).toBe(false);
    expect(status.sampleMode).toBe(true);
    expect(status.source).toBe('offline-sample');
    expect(status.totalCases).toBe(0);
    expect(status.diskUsageMb).toBe(0);
    expect(status.vectorEmbeddings).toBe(0);
    expect(status.hybridSearchLatencyMs).toBeNull();

    // Guard returns 503 before CIDR is configured
    const unconfiguredGet = await fetch(`${baseUrl}/api/everos/toml-config`);
    expect(unconfiguredGet.status).toBe(503);

    // Configure loopback CIDR
    process.env.CLAWDOCK_HERMES_CLIENT_CIDRS = '127.0.0.1/32';
    const getRes = await fetch(`${baseUrl}/api/everos/toml-config`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('cache-control')).toContain('no-store');
    const getJson = await getRes.json();

    // Diff preview shows proposed change and never leaks API keys
    const diffRes = await fetch(`${baseUrl}/api/everos/toml-config/diff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'structured',
        config: {
          ...getJson.config,
          server: { ...getJson.config.server, log_level: 'debug' },
          llm: { ...getJson.config.llm, api_key: 'dummy-test-placeholder' },
        },
      }),
    });
    expect(diffRes.status).toBe(200);
    const diffJson = await diffRes.json();
    expect(diffJson.hasChanges).toBe(true);
    expect(diffJson.proposedToml).toContain('log_level = "debug"');
    expect(diffJson.proposedToml).not.toContain('dummy-test-placeholder');
    expect(diffJson.proposedToml).toContain('<REDACTED>');

    // Restart dry-run works even without Docker socket
    const dryRunRes = await fetch(`${baseUrl}/api/everos/restart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRunRes.status).toBe(200);
    const dryRunJson = await dryRunRes.json();
    expect(dryRunJson.dryRun).toBe(true);
    expect(dryRunJson.simulated).toBe(true);
  });
});
