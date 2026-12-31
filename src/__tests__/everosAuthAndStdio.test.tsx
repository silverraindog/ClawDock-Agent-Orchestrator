import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { createEverOSRouter } from '../../server/routesEverOS';
import { maskSecretToken } from '../../server/everosDiagnostics';
import { FleetOverviewTab } from '../components/FleetOverviewTab';
import { EverOSTab } from '../components/EverOSTab';
import { EverOSStdioDiagnosticsView } from '../components/everos/EverOSStdioDiagnosticsView';
import { INITIAL_AGENTS } from '../data/defaults';

async function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('EverOS auth/token verification & stdio streams diagnostics API', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];
  const origEnv = {
    CLAWDOCK_HOME_ROOT: process.env.CLAWDOCK_HOME_ROOT,
    CLAWDOCK_COMPOSE_DIR: process.env.CLAWDOCK_COMPOSE_DIR,
    CLAWDOCK_OPENCLAW_MCP: process.env.CLAWDOCK_OPENCLAW_MCP,
    CLAWDOCK_ZEROCLAW_MCP: process.env.CLAWDOCK_ZEROCLAW_MCP,
    EVEROS_STORAGE_DIR: process.env.EVEROS_STORAGE_DIR,
    EVEROS_API_KEY: process.env.EVEROS_API_KEY,
    EVEROS_USER_ID: process.env.EVEROS_USER_ID,
    EVEROS_BASE_URL: process.env.EVEROS_BASE_URL,
  };

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function setupTempAgentEnv(everosUrl: string, rawToken: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everos-auth-stdio-'));
    tempDirs.push(dir);

    const homeRoot = path.join(dir, 'home');
    const composeDir = path.join(dir, 'compose');
    const storageDir = path.join(dir, 'storage');
    fs.mkdirSync(composeDir, { recursive: true });
    fs.mkdirSync(storageDir, { recursive: true });

    const agents: Array<[string, string]> = [
      ['hermes-agent', 'hermes'],
      ['zeroclaw', 'zeroclaw'],
      ['openclaw', 'openclaw'],
      ['picoclaw', 'picoclaw'],
    ];
    for (const [agentId, expectedUser] of agents) {
      const agentDir = path.join(homeRoot, agentId);
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentDir, '.env'),
        [
          `EVEROS_BASE_URL=${everosUrl}`,
          `EVEROS_USER_ID=${expectedUser}`,
          `EVEROS_API_KEY=${rawToken}`,
          'EVEROS_MCP_TRANSPORT=stdio',
          '',
        ].join('\n'),
        'utf8'
      );
    }

    process.env.CLAWDOCK_HOME_ROOT = homeRoot;
    process.env.CLAWDOCK_COMPOSE_DIR = composeDir;
    process.env.CLAWDOCK_OPENCLAW_MCP = path.join(homeRoot, 'openclaw', '.env-mcp');
    process.env.CLAWDOCK_ZEROCLAW_MCP = path.join(homeRoot, 'zeroclaw', '.env-mcp');
    process.env.EVEROS_STORAGE_DIR = storageDir;
    process.env.EVEROS_BASE_URL = everosUrl;
    process.env.EVEROS_USER_ID = 'clawdock';
    process.env.EVEROS_API_KEY = rawToken;

    return { dir, homeRoot };
  }

  it('masks secret tokens without leaking plaintext', () => {
    expect(maskSecretToken('sk-secret-everos-token-987654321')).toBe('sk-s***4321');
    expect(maskSecretToken('short')).toBe('sh*** (len 5)');
    expect(maskSecretToken('')).toBeNull();
  });

  it('verifies EVEROS_BASE_URL, EVEROS_USER_ID, masked bearer tokens, and blocks SSRF metadata URLs', async () => {
    const rawSecret = 'evk-live-super-secret-token-99887766';
    let seenAuthHeader: string | undefined;
    let seenUserHeader: string | undefined;

    const fakeEveros = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      if (req.url?.startsWith('/api/v2/memory/get')) {
        seenAuthHeader = req.headers.authorization;
        seenUserHeader = req.headers['x-everos-user-id'] as string | undefined;
        if (seenAuthHeader === `Bearer ${rawSecret}`) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ items: [] }));
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
        }
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => fakeEveros.listen(0, '127.0.0.1', resolve));
    servers.push(fakeEveros);
    const addr = fakeEveros.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind fake EverOS');
    const everosUrl = `http://127.0.0.1:${addr.port}`;

    setupTempAgentEnv(everosUrl, rawSecret);

    const app = express();
    app.use(express.json());
    app.use(
      createEverOSRouter({
        getAgentStates: () => ({
          'hermes-agent': { status: 'running', containerName: 'hermes-agent' },
          zeroclaw: { status: 'stopped' },
        }),
      }).router
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    const verifyRes = await fetch(`${baseUrl}/api/everos/verify-auth`);
    expect(verifyRes.status).toBe(200);
    const verifyText = await verifyRes.text();
    expect(verifyText).not.toContain(rawSecret);

    const verifyJson = JSON.parse(verifyText);
    expect(verifyJson.overallStatus).toBe('verified');
    expect(verifyJson.baseUrl.valid).toBe(true);
    expect(verifyJson.userId.value).toBe('clawdock');
    expect(verifyJson.userId.alignedCount).toBe(4);
    expect(verifyJson.token.configured).toBe(true);
    expect(verifyJson.token.authAccepted).toBe(true);
    expect(verifyJson.token.authMode).toBe('bearer-token');
    expect(verifyJson.token.masked).toBe('evk-***7766');
    expect(verifyJson.agents).toHaveLength(4);
    expect(seenAuthHeader).toBe(`Bearer ${rawSecret}`);
    expect(seenUserHeader).toBe('clawdock');

    // Rejects 401 when daemon expects a different token
    process.env.EVEROS_API_KEY = 'wrong-token-value-12345';
    const rejectedRes = await fetch(`${baseUrl}/api/everos/verify-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: everosUrl, userId: 'clawdock' }),
    });
    expect(rejectedRes.status).toBe(200);
    const rejectedJson = await rejectedRes.json();
    expect(rejectedJson.overallStatus).toBe('failed');
    expect(rejectedJson.token.authMode).toBe('token-rejected');
    expect(rejectedJson.token.authAccepted).toBe(false);

    // Blocks SSRF link-local cloud metadata target
    const ssrfRes = await fetch(`${baseUrl}/api/everos/verify-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: 'http://169.254.169.254/latest/meta-data' }),
    });
    expect(ssrfRes.status).toBe(400);

    // Reports failed validation status for invalid EVEROS_USER_ID
    const badUserRes = await fetch(`${baseUrl}/api/everos/verify-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '../bad user!' }),
    });
    expect(badUserRes.status).toBe(200);
    const badUserJson = await badUserRes.json();
    expect(badUserJson.overallStatus).toBe('failed');
    expect(badUserJson.userId.valid).toBe(false);
  });

  it('returns stdio pipe flags and active streams snapshot across all 4 agent containers', async () => {
    setupTempAgentEnv('http://everos:8888', 'evk-token-1234567890');

    const app = express();
    app.use(express.json());
    app.use(
      createEverOSRouter({
        getAgentStates: () => ({
          'hermes-agent': { status: 'running', containerName: 'hermes-agent' },
          zeroclaw: { status: 'running', containerName: 'zeroclaw' },
          openclaw: { status: 'stopped', containerName: 'openclaw' },
          picoclaw: { status: 'stopped', containerName: 'picoclaw' },
        }),
      }).router
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/api/everos/stdio-streams`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(Array.isArray(json.containers)).toBe(true);
    expect(json.containers.map((c: { agentId: string }) => c.agentId)).toEqual([
      'hermes-agent',
      'zeroclaw',
      'openclaw',
      'picoclaw',
    ]);
    for (const c of json.containers) {
      expect(c.pipeFlags).toHaveProperty('openStdin');
      expect(c.pipeFlags).toHaveProperty('attachStdout');
      expect(Array.isArray(c.activeStreams)).toBe(true);
    }

    const probeRes = await fetch(`${baseUrl}/api/everos/stdio-streams/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'hermes-agent', command: 'everos-mcp', timeoutMs: 1200 }),
    });
    expect(probeRes.status).toBe(200);
    const probeJson = await probeRes.json();
    expect(probeJson.success).toBe(true);
    expect(Array.isArray(probeJson.results)).toBe(true);
    expect(probeJson.containers).toHaveLength(4);
  });

  it('rotates EverOS tokens with masked dry-run diffs, applies disk alignment, and heals stdio pipes', async () => {
    const oldToken = 'evk-old-secret-token-11112222';
    const nextToken = 'evk-rotated-secret-token-88889999';

    const fakeEveros = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      if (req.url?.startsWith('/api/v2/memory/get')) {
        if (req.headers.authorization === `Bearer ${nextToken}`) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ items: [] }));
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
        }
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => fakeEveros.listen(0, '127.0.0.1', resolve));
    servers.push(fakeEveros);
    const addr = fakeEveros.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind fake EverOS');
    const everosUrl = `http://127.0.0.1:${addr.port}`;

    const { homeRoot } = setupTempAgentEnv('http://stale-everos:8888', oldToken);
    // Deliberately misalign one agent's user ID to test alignment
    fs.writeFileSync(
      path.join(homeRoot, 'zeroclaw', '.env'),
      `EVEROS_BASE_URL=http://stale-everos:8888\nEVEROS_USER_ID=wrong-user\nEVEROS_API_KEY=${oldToken}\n`,
      'utf8'
    );

    const app = express();
    app.use(express.json());
    app.use(
      createEverOSRouter({
        getAgentStates: () => ({
          'hermes-agent': { status: 'running', containerName: 'hermes-agent' },
          zeroclaw: { status: 'stopped' },
        }),
      }).router
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    // 1. Dry-run rotation produces masked diffs without leaking plaintext secret or mutating disk
    const dryRes = await fetch(`${baseUrl}/api/everos/rotate-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrl: everosUrl,
        apiToken: nextToken,
        alignNamespaces: true,
        dryRun: true,
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryText = await dryRes.text();
    expect(dryText).not.toContain(oldToken);
    expect(dryText).not.toContain(nextToken);
    const dryJson = JSON.parse(dryText);
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.tokenMasked).toBe('evk-***9999');
    expect(dryJson.diffs.length).toBe(4);
    expect(dryJson.diffs.some((d: { addedCount: number }) => d.addedCount > 0)).toBe(true);
    expect(fs.readFileSync(path.join(homeRoot, 'zeroclaw', '.env'), 'utf8')).toContain('wrong-user');

    // 2. Apply rotation updates all 4 agents, aligns EVEROS_USER_ID, and verifies against daemon
    const applyRes = await fetch(`${baseUrl}/api/everos/rotate-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrl: everosUrl,
        apiToken: nextToken,
        alignNamespaces: true,
        dryRun: false,
      }),
    });
    expect(applyRes.status).toBe(200);
    const applyText = await applyRes.text();
    expect(applyText).not.toContain(nextToken);
    const applyJson = JSON.parse(applyText);
    expect(applyJson.dryRun).toBe(false);
    expect(applyJson.updatedAgents).toHaveLength(4);
    expect(applyJson.verification.overallStatus).toBe('verified');
    expect(applyJson.verification.token.authAccepted).toBe(true);
    expect(fs.readFileSync(path.join(homeRoot, 'zeroclaw', '.env'), 'utf8')).toContain('EVEROS_USER_ID=zeroclaw');
    expect(fs.readFileSync(path.join(homeRoot, 'hermes-agent', '.env'), 'utf8')).toContain(`EVEROS_API_KEY=${nextToken}`);

    // 3. Stdio pipe heal dry-run, targeted apply, and bad agentId rejection
    const healDryRes = await fetch(`${baseUrl}/api/everos/stdio-streams/heal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'hermes-agent', dryRun: true }),
    });
    expect(healDryRes.status).toBe(200);
    const healDryJson = await healDryRes.json();
    expect(healDryJson.success).toBe(true);
    expect(healDryJson.dryRun).toBe(true);
    expect(healDryJson.actions).toHaveLength(1);
    expect(healDryJson.actions[0].restartStatus).toBe('simulated');

    const healApplyRes = await fetch(`${baseUrl}/api/everos/stdio-streams/heal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'hermes-agent', dryRun: false }),
    });
    expect(healApplyRes.status).toBe(200);
    const healApplyJson = await healApplyRes.json();
    expect(healApplyJson.success).toBe(true);
    expect(healApplyJson.dryRun).toBe(false);
    expect(healApplyJson.actions[0].agentId).toBe('hermes-agent');

    const healBadRes = await fetch(`${baseUrl}/api/everos/stdio-streams/heal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'bad-agent', dryRun: true }),
    });
    expect(healBadRes.status).toBe(400);
  });
});

describe('FleetOverviewTab auth card & EverOSTab stdio diagnostics UI rendering', () => {
  it('renders EverOS Authentication & API Token Verification inside FleetOverviewTab', () => {
    const html = renderToStaticMarkup(
      <FleetOverviewTab
        agents={INITIAL_AGENTS}
        fallbackAgents={INITIAL_AGENTS}
        configs={{}}
        savedConfigs={{}}
        dockerInfo={{
          serverVersion: '26.1.0',
          totalContainers: 4,
          runningContainers: 2,
          pausedContainers: 0,
          stoppedContainers: 2,
          images: 6,
          cpus: 8,
          memoryTotalGB: 32,
          os: 'Ubuntu 24.04',
          architecture: 'x86_64',
        }}
        onDetectAll={() => {}}
        onStartAgent={() => {}}
        onStopAgent={() => {}}
        onRestartAgent={() => {}}
        onRestartAllAgents={() => {}}
        onOpenAgentTab={() => {}}
        onOpenConfigBackup={() => {}}
        onDownloadSupportBundle={() => {}}
      />
    );

    expect(html).toContain('data-testid="fleet-verify-everos-auth-btn"');
    expect(html).toContain('data-testid="fleet-everos-auth-card"');
    expect(html).toContain('data-testid="fleet-everos-rotate-toggle"');
    expect(html).toContain('Rotate &amp; Align Tokens');
    expect(html).toContain('EverOS Authentication &amp; API Token Verification');
    expect(html).toContain('EVEROS_BASE_URL');
    expect(html).toContain('EVEROS_USER_ID');
  });

  it('renders Stdio Pipes & Streams diagnostic sub-tab in EverOSTab and standalone view', () => {
    const hubHtml = renderToStaticMarkup(<EverOSTab />);
    expect(hubHtml).toContain('id="everos-tab-stdio-diagnostics"');
    expect(hubHtml).toContain('Stdio Pipes &amp; Streams');

    const viewHtml = renderToStaticMarkup(<EverOSStdioDiagnosticsView />);
    expect(viewHtml).toContain('data-testid="everos-stdio-diagnostics-view"');
    expect(viewHtml).toContain('data-testid="everos-stdio-dryheal-btn"');
    expect(viewHtml).toContain('data-testid="everos-stdio-heal-all-btn"');
    expect(viewHtml).toContain('data-testid="everos-stdio-export-btn"');
    expect(viewHtml).toContain('Stdio Pipe Health &amp; Active Container Streams');
    expect(viewHtml).toContain('Running Containers');
    expect(viewHtml).toContain('Healthy Stdio Pipes');
    expect(viewHtml).toContain('Active Streams');
    expect(viewHtml).toContain('Probe All Stdio Pipes');
  });
});
