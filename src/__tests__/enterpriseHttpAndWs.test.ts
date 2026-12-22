import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createAuditStore } from '../../server/auditLog';
import { createBackupScheduler } from '../../server/backupScheduler';
import { createDashboardLayoutStore } from '../../server/dashboardPresetsStore';
import { createFederationStore } from '../../server/federationStore';
import { createMetricsStore } from '../../server/metricsStore';
import {
  attachRequestIdMiddleware,
  createApiRateLimiter,
  securityHeadersMiddleware,
} from '../../server/middleware';
import { createPipelinesStore } from '../../server/pipelinesStore';
import { createPlaybooksStore } from '../../server/playbooksStore';
import { createRbacStore } from '../../server/rbacStore';
import { createAgentsRouter } from '../../server/routesAgents';
import { createAutomationRouter } from '../../server/routesAutomation';
import { createSecurityOpsRouter } from '../../server/routesSecurityOps';
import { createVaultStore } from '../../server/vaultStore';
import { createWebhooksStore } from '../../server/webhooksStore';
import { attachTerminalWebSocketServer } from '../../server/wsTerminal';

const cleanupCallbacks: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()!;
    try {
      await fn();
    } catch {}
  }
});

function buildMaskedClientFrame(payloadText: string, opcode = 0x1): Buffer {
  const payload = Buffer.from(payloadText, 'utf8');
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  const header =
    len < 126
      ? Buffer.from([0x80 | opcode, 0x80 | len])
      : Buffer.from([0x80 | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

function parseServerWsFrames(buf: Buffer): { messages: any[]; remainder: Buffer } {
  const messages: any[] = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    let payloadLen = buf[offset + 1] & 0x7f;
    let headerLen = 2;
    if (payloadLen === 126) {
      if (offset + 4 > buf.length) break;
      payloadLen = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    }
    if (offset + headerLen + payloadLen > buf.length) break;
    const payload = buf.subarray(offset + headerLen, offset + headerLen + payloadLen);
    if (opcode === 0x1) {
      try {
        messages.push(JSON.parse(payload.toString('utf8')));
      } catch {
        messages.push(payload.toString('utf8'));
      }
    }
    offset += headerLen + payloadLen;
  }
  return { messages, remainder: buf.subarray(offset) };
}

async function startIsolatedServer(rateMax = 50) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-http-'));
  const rbacStore = createRbacStore(tmpDir, {});
  const vaultStore = createVaultStore(tmpDir);
  const auditStore = createAuditStore(tmpDir);
  const playbooksStore = createPlaybooksStore(tmpDir);
  const federationStore = createFederationStore(tmpDir);
  const webhooksStore = createWebhooksStore({ customDir: tmpDir });
  const metricsStore = createMetricsStore(tmpDir);
  const pipelinesStore = createPipelinesStore(tmpDir);
  const dashboardLayoutStore = createDashboardLayoutStore(tmpDir);
  const backupScheduler = createBackupScheduler(
    {
      collectData: () => ({ health: 'ok' }),
      onRestore: () => ({ restoredSections: ['health'] }),
    },
    tmpDir
  );

  const limiter = createApiRateLimiter({ windowMs: 10_000, maxRequests: rateMax, proxyMaxRequests: 10 });
  const app = express();
  app.use(express.json());
  app.use(attachRequestIdMiddleware);
  app.use(securityHeadersMiddleware);
  app.use(limiter.middleware);
  app.use(
    rbacStore.enforceApiMutationRbac({
      onRejected: ({ req, status, permission, requestId }) => {
        auditStore.append({
          action: status === 401 ? 'rbac.auth_required' : 'rbac.forbidden',
          category: 'security',
          target: req.path,
          outcome: 'rejected',
          status,
          requestId,
          actor: rbacStore.getOperatorActorLabel(req),
          summary: `Blocked ${req.method} ${req.path} (${permission})`,
        });
      },
    })
  );

  const agentStates: Record<string, any> = {
    'hermes-agent': {
      status: 'running',
      containerId: 'hermes-test-01',
      version: '1.2.3',
      logs: ['INFO Gateway ready', 'INFO Telemetry nominal'],
      avgLatencyMs: 28,
    },
  };

  app.use(
    createSecurityOpsRouter({
      backupScheduler,
      getWebhookCount: () => webhooksStore.list().integrations.length,
      getPlaybookCount: () => playbooksStore.list().playbooks.length,
      getAgentCounts: () => ({ running: 1, total: 1 }),
      hasDockerControlChannel: () => false,
      rbacStore,
      vaultStore,
      auditStore,
    })
  );

  const agentStatsHistory: Record<string, any> = {};
  app.use(
    createAgentsRouter({
      AGENT_CONTAINER_MAPPING: { 'hermes-agent': ['hermes-agent'] },
      ALLOWED_LOG_AGENT_IDS: new Set(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']),
      SAFE_CONTAINER_REF_RE: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
      getAgentStates: () => agentStates,
      agentStatsHistory,
      cachedContainerTargets: new Map(),
      clampLogTail: (v: any, def = 100) => Number(v) || def,
      clearedLogAgents: new Set(),
      computeAgentUptimeSeconds: () => 120,
      execDockerLogsAsync: async () => '',
      generateAgentPoint: (_id: string, status: string, t?: string) => ({
        time: t || '12:00:00',
        cpu: status === 'running' ? 18.4 : 0,
        memoryMb: status === 'running' ? 420 : 0,
        memoryPct: status === 'running' ? 20.5 : 0,
      }),
      getAgentConfigData: () => ({}),
      getAgentImageForVersion: () => 'hermes:latest',
      getDockerExecEnv: () => ({}),
      handleSaveAgentConfig: (_req, res) => res.json({ success: true }),
      hasDockerControlChannel: () => false,
      loadClawdockPersistence: () => ({}),
      mergeDockerLogStreams: () => [],
      resolveAgentContainerTarget: (id: string) => ({ containerId: id, containerName: id, isRealDocker: false }),
      resolveDockerSocketPath: () => '/var/run/docker.sock',
      sanitizePicoClawRuntimeFilesBeforeStartServer: () => {},
      savePersistentState: () => {},
      syncOpenClawGatewayConfig: () => {},
      getSystemUpdatesStore: () => [],
    })
  );

  app.use(
    createAutomationRouter({
      playbooksStore,
      federationStore,
      webhooksStore,
      metricsStore,
      pipelinesStore,
      dashboardLayoutStore,
      getAgentStates: () => agentStates,
      getServerRequestLogs: () => [],
      hasDockerControlChannel: () => false,
      rbacStore,
      auditStore,
      playbookExecutors: {
        restartAgent: async (id) => ({ ok: true, detail: `Restarted ${id}` }),
        captureSnapshot: async (label) => {
          const snap = backupScheduler.createSnapshot(label, 'manual');
          return { ok: true, detail: snap.id };
        },
        sendWebhook: async (alert) => ({ ok: true, detail: `Dispatched ${alert.title}` }),
        rotateLogs: async (id) => ({ ok: true, detail: `Rotated logs for ${id}` }),
      },
      pipelineExecutors: {
        runAgentPrompt: async (agentId, prompt) => ({
          ok: true,
          output: `[${agentId}] processed: ${prompt.slice(0, 60)}`,
        }),
        checkMcpServer: async (serverId) => ({
          ok: true,
          output: `MCP server ${serverId} responded OK`,
        }),
        runSkillAction: async (skillId) => ({
          ok: true,
          output: `Skill ${skillId} applied`,
        }),
        triggerWebhook: async (summary) => ({
          ok: true,
          output: `Webhook queued: ${summary.slice(0, 40)}`,
        }),
      },
    })
  );

  const server = http.createServer(app);
  const openSockets = new Set<net.Socket>();
  server.on('connection', (sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
  });
  attachTerminalWebSocketServer(server, {
    getAgentStates: () => agentStates,
    hasDockerControlChannel: () => false,
    getDockerExecEnv: () => ({}),
    isRbacEnforced: () => rbacStore.isEnforced(),
    getSessionByToken: (tok) => rbacStore.getSessionByToken(tok),
    hasPermission: (sess, perm) => rbacStore.hasPermission(sess, perm),
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test HTTP server');

  cleanupCallbacks.push(async () => {
    limiter.stop();
    for (const sock of openSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await Promise.race([
      new Promise<void>((resolve) => server.close(() => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 200)),
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    auditStore,
    rbacStore,
  };
}

describe('Live Express HTTP + RBAC + Pipeline + Rate Limit Integration', () => {
  it('enforces first-run bootstrap, RBAC permissions, tenant switching, playbook scheduler, live pipelines, and rate limits', async () => {
    const { baseUrl, auditStore } = await startIsolatedServer(22);

    // 1. Before bootstrap, RBAC status reports needsBootstrap=true
    const statusBefore = await fetch(`${baseUrl}/api/rbac/status`);
    expect(statusBefore.status).toBe(200);
    expect(statusBefore.headers.get('x-content-type-options')).toBe('nosniff');
    expect(statusBefore.headers.get('x-request-id')).toBeTruthy();
    const beforeJson = await statusBefore.json();
    expect(beforeJson.needsBootstrap).toBe(true);
    expect(beforeJson.enforced).toBe(false);

    // 2. Claim initial Owner account
    const bootRes = await fetch(`${baseUrl}/api/rbac/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'lead@clawdock.local',
        displayName: 'Lead Owner',
        password: 'OwnerPassphrase!2026',
      }),
    });
    expect(bootRes.status).toBe(200);
    const bootJson = await bootRes.json();
    expect(bootJson.token).toMatch(/^cd_/);
    const ownerToken = bootJson.token as string;

    // 3. Unauthenticated mutating route returns 401 AUTH_REQUIRED & appends security audit log
    const unauthMutate = await fetch(`${baseUrl}/api/playbooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Should fail' }),
    });
    expect(unauthMutate.status).toBe(401);
    const unauthJson = await unauthMutate.json();
    expect(unauthJson.code).toBe('AUTH_REQUIRED');
    const secLogs = auditStore.query({ category: 'security' }).logs;
    expect(secLogs.length).toBeGreaterThan(0);
    expect(secLogs.some((l) => l.action.startsWith('rbac.'))).toBe(true);

    // 4. Create a viewer operator & test viewer read vs blocked write
    const createViewer = await fetch(`${baseUrl}/api/rbac/operators`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        email: 'auditor@clawdock.local',
        displayName: 'Compliance Auditor',
        password: 'ViewerPassword!2026',
        role: 'viewer',
        tenantIds: ['default'],
      }),
    });
    expect(createViewer.status).toBe(201);

    const viewerLogin = await fetch(`${baseUrl}/api/rbac/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'auditor@clawdock.local',
        password: 'ViewerPassword!2026',
      }),
    });
    expect(viewerLogin.status).toBe(200);
    const viewerToken = (await viewerLogin.json()).token as string;

    const viewerExport = await fetch(`${baseUrl}/api/compliance/export?format=json`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerExport.status).toBe(200);

    const viewerBlocked = await fetch(`${baseUrl}/api/playbooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ name: 'Viewer cannot create playbook' }),
    });
    expect(viewerBlocked.status).toBe(403);
    expect((await viewerBlocked.json()).code).toBe('FORBIDDEN');

    // 5. Switch tenant workspace & verify /api/rbac/status reflects activeTenantId
    const switchRes = await fetch(`${baseUrl}/api/rbac/tenant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ tenantId: 'production' }),
    });
    expect(switchRes.status).toBe(200);
    expect((await switchRes.json()).activeTenantId).toBe('production');

    const statusAuthed = await fetch(`${baseUrl}/api/rbac/status`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const statusAuthedJson = await statusAuthed.json();
    expect(statusAuthedJson.session.activeTenantId).toBe('production');

    // 6. Toggle playbook scheduler and run live MCP pipeline
    const toggleSched = await fetch(`${baseUrl}/api/playbooks/scheduler`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ autoEvaluateEnabled: false }),
    });
    expect(toggleSched.status).toBe(200);
    expect((await toggleSched.json()).scheduler.autoEvaluateEnabled).toBe(false);

    const livePipeRes = await fetch(`${baseUrl}/api/pipelines/pipe_default_research/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ inputText: 'Check container memory usage' }),
    });
    expect(livePipeRes.status).toBe(200);
    const livePipeJson = await livePipeRes.json();
    expect(livePipeJson.mode).toBe('live');
    expect(livePipeJson.steps.length).toBeGreaterThan(0);

    // 7. Rate limiter headers and 429 enforcement
    expect(Number(livePipeRes.headers.get('x-ratelimit-limit'))).toBe(22);
    let saw429 = false;
    for (let i = 0; i < 25; i += 1) {
      const probe = await fetch(`${baseUrl}/api/anomalies`);
      if (probe.status === 429) {
        saw429 = true;
        expect(Number(probe.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it('enforces RBAC on /ws/terminal WebSocket handshake and executes safe commands', async () => {
    const { port, rbacStore } = await startIsolatedServer(100);
    const owner = rbacStore.bootstrapAdmin({
      email: 'ws-owner@clawdock.local',
      password: 'WsOwnerPassword!2026',
    });
    if (!owner.ok) throw new Error('Bootstrap failed');
    rbacStore.createOperator({
      email: 'ws-viewer@clawdock.local',
      password: 'WsViewerPassword!2026',
      role: 'viewer',
      tenantIds: ['default'],
    });
    const viewer = rbacStore.login({
      email: 'ws-viewer@clawdock.local',
      password: 'WsViewerPassword!2026',
    });
    if (!viewer.ok) throw new Error('Viewer login failed');

    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      let rawBuf = Buffer.alloc(0);
      let upgraded = false;
      const received: any[] = [];
      let stage = 0;

      const finish = (err?: Error) => {
        try {
          socket.destroy();
        } catch {}
        if (err) reject(err);
        else resolve();
      };

      const timeout = setTimeout(() => finish(new Error(`WS test timed out at stage ${stage}: ${JSON.stringify(received)}`)), 5000);

      socket.on('connect', () => {
        const wsKey = crypto.randomBytes(16).toString('base64');
        socket.write(
          [
            'GET /ws/terminal?agentId=hermes-agent HTTP/1.1',
            `Host: 127.0.0.1:${port}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${wsKey}`,
            'Sec-WebSocket-Version: 13',
            '\r\n',
          ].join('\r\n')
        );
      });

      socket.on('data', (chunk) => {
        rawBuf = Buffer.concat([rawBuf, chunk]);
        if (!upgraded) {
          const idx = rawBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const headers = rawBuf.subarray(0, idx).toString('utf8');
          expect(headers).toContain('HTTP/1.1 101 Switching Protocols');
          upgraded = true;
          rawBuf = rawBuf.subarray(idx + 4);
        }

        const parsed = parseServerWsFrames(rawBuf);
        rawBuf = parsed.remainder;
        for (const msg of parsed.messages) {
          received.push(msg);

          if (stage === 0 && msg.type === 'connected') {
            stage = 1;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'exec', command: 'ls' })));
          } else if (stage === 1 && msg.type === 'output') {
            // Unauthenticated blocked
            expect(msg.exitCode).toBe(403);
            stage = 2;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'auth', token: viewer.token })));
          } else if (stage === 2 && msg.type === 'auth:ack') {
            expect(msg.authenticated).toBe(true);
            stage = 3;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'exec', command: 'ls' })));
          } else if (stage === 3 && msg.type === 'output') {
            // Viewer lacks containers:exec
            expect(msg.exitCode).toBe(403);
            stage = 4;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'auth', token: owner.token })));
          } else if (stage === 4 && msg.type === 'auth:ack') {
            expect(msg.authenticated).toBe(true);
            stage = 5;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'exec', command: 'ls' })));
          } else if (stage === 5 && msg.type === 'output') {
            expect(msg.exitCode).toBe(0);
            expect(msg.output).toContain('runtime.json');
            stage = 6;
            socket.write(buildMaskedClientFrame(JSON.stringify({ type: 'exec', command: 'ls; id' })));
          } else if (stage === 6 && msg.type === 'output') {
            // Shell injection blocked cleanly
            expect(msg.exitCode).toBe(1);
            clearTimeout(timeout);
            finish();
          }
        }
      });

      socket.on('error', (err) => {
        clearTimeout(timeout);
        finish(err);
      });
    });
  });

  it('scopes playbooks, webhooks, and audit logs by tenant and supports password rotation and session revocation', async () => {
    const { baseUrl, auditStore } = await startIsolatedServer(100);

    const boot = await fetch(`${baseUrl}/api/rbac/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ops@clawdock.local',
        displayName: 'Ops Lead',
        password: 'InitialPassword!2026',
      }),
    });
    expect(boot.status).toBe(200);
    const { token: ownerToken } = await boot.json();

    // Open a second session for the same operator so password rotation revokes it
    const secondLogin = await fetch(`${baseUrl}/api/rbac/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ops@clawdock.local',
        password: 'InitialPassword!2026',
      }),
    });
    expect(secondLogin.status).toBe(200);
    const { token: otherToken } = await secondLogin.json();

    // List sessions (should see 2)
    const sessBefore = await fetch(`${baseUrl}/api/rbac/sessions`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(sessBefore.status).toBe(200);
    const sessBeforeJson = await sessBefore.json();
    expect(sessBeforeJson.sessions.length).toBe(2);

    // Rotate password (should revoke the other session while keeping current)
    const pwRes = await fetch(`${baseUrl}/api/rbac/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        currentPassword: 'InitialPassword!2026',
        newPassword: 'RotatedPassword!2026',
      }),
    });
    expect(pwRes.status).toBe(200);
    expect((await pwRes.json()).revokedOtherSessions).toBe(1);

    // Old other session is no longer valid
    const otherStatus = await fetch(`${baseUrl}/api/rbac/status`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    expect((await otherStatus.json()).session).toBeNull();

    // Create playbook & webhook in tenant 'staging' and confirm isolation from 'default'
    const pbStaging = await fetch(`${baseUrl}/api/playbooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        name: 'Staging Only Rule',
        tenantId: 'staging',
        trigger: { type: 'manual', threshold: 1 },
        actions: ['record_incident'],
        dryRun: true,
      }),
    });
    expect(pbStaging.status).toBe(201);

    const pbStagingList = await (await fetch(`${baseUrl}/api/playbooks?tenantId=staging`)).json();
    const pbProdList = await (await fetch(`${baseUrl}/api/playbooks?tenantId=production`)).json();
    expect(pbStagingList.playbooks.some((p: any) => p.name === 'Staging Only Rule')).toBe(true);
    expect(pbProdList.playbooks.some((p: any) => p.name === 'Staging Only Rule')).toBe(false);

    const whStaging = await fetch(`${baseUrl}/api/webhooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        name: 'Staging Slack',
        provider: 'slack',
        url: 'https://hooks.slack.com/services/T000/B000/staging',
        tenantId: 'staging',
      }),
    });
    expect(whStaging.status).toBe(201);

    const whStagingList = await (await fetch(`${baseUrl}/api/webhooks?tenantId=staging`)).json();
    const whProdList = await (await fetch(`${baseUrl}/api/webhooks?tenantId=production`)).json();
    expect(whStagingList.integrations.some((w: any) => w.name === 'Staging Slack')).toBe(true);
    expect(whProdList.integrations.some((w: any) => w.name === 'Staging Slack')).toBe(false);

    // Audit log tenant filtering
    auditStore.append({
      action: 'test.staging',
      category: 'system',
      target: 'staging-node',
      outcome: 'success',
      status: 200,
      tenantId: 'staging',
      summary: 'Staging-scoped event',
    });
    expect(auditStore.query({ tenantId: 'staging' }).logs.some((l) => l.action === 'test.staging')).toBe(true);
    expect(auditStore.query({ tenantId: 'production' }).logs.some((l) => l.action === 'test.staging')).toBe(false);

    // Revoke own session via DELETE /api/rbac/sessions/:id
    const sessAfter = await (
      await fetch(`${baseUrl}/api/rbac/sessions`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).json();
    expect(sessAfter.sessions.length).toBe(1);
    const revokeRes = await fetch(`${baseUrl}/api/rbac/sessions/${sessAfter.sessions[0].id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).revokedSelf).toBe(true);
  });

  it('streams real-time container SSE telemetry and isolates pipelines, federation, dashboard layouts, compliance, and agent visibility by tenant', async () => {
    const { baseUrl } = await startIsolatedServer(100);

    const boot = await fetch(`${baseUrl}/api/rbac/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'tenant-lead@clawdock.local',
        displayName: 'Tenant Lead',
        password: 'TenantPassword!2026',
      }),
    });
    expect(boot.status).toBe(200);
    const { token: ownerToken } = await boot.json();

    // 1. SSE metrics stream emits immediate event: metrics frame with history
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/agents/hermes-agent/metrics/stream`, {
      signal: sseController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    sseController.abort();
    expect(sseText).toContain('retry: 2500');
    expect(sseText).toContain('event: metrics');
    expect(sseText).toContain('"agentId":"hermes-agent"');
    expect(sseText).toContain('"cpuUsagePct":18.4');

    const logSseController = new AbortController();
    const logSseRes = await fetch(`${baseUrl}/api/agents/hermes-agent/logs/stream?tail=12`, {
      signal: logSseController.signal,
    });
    expect(logSseRes.status).toBe(200);
    expect(logSseRes.headers.get('content-type')).toContain('text/event-stream');
    const logReader = logSseRes.body!.getReader();
    const firstLogChunk = await logReader.read();
    const logSseText = new TextDecoder().decode(firstLogChunk.value);
    logSseController.abort();
    expect(logSseText).toContain('event: meta');
    expect(logSseText).toContain('event: log');

    // 2. Tenant-scoped pipelines
    const pipeRes = await fetch(`${baseUrl}/api/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        name: 'Staging Triage',
        tenantId: 'staging',
        nodes: [{ id: 'n1', label: 'Hermes', kind: 'agent', refId: 'hermes-agent', x: 40, y: 40 }],
        edges: [],
      }),
    });
    expect(pipeRes.status).toBe(200);
    const pipesStaging = await (await fetch(`${baseUrl}/api/pipelines?tenantId=staging`)).json();
    const pipesProd = await (await fetch(`${baseUrl}/api/pipelines?tenantId=production`)).json();
    expect(pipesStaging.pipelines.some((p: any) => p.name === 'Staging Triage')).toBe(true);
    expect(pipesProd.pipelines.some((p: any) => p.name === 'Staging Triage')).toBe(false);

    // 3. Tenant-scoped federation nodes
    const fedRes = await fetch(`${baseUrl}/api/federation/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        name: 'Staging West Node',
        kind: 'ssh',
        region: 'us-west-2',
        endpoint: 'staging-west.internal',
        tenantId: 'staging',
      }),
    });
    expect(fedRes.status).toBe(201);
    const fedStaging = await (await fetch(`${baseUrl}/api/federation/nodes?tenantId=staging`)).json();
    const fedProd = await (await fetch(`${baseUrl}/api/federation/nodes?tenantId=production`)).json();
    expect(fedStaging.nodes.some((n: any) => n.name === 'Staging West Node')).toBe(true);
    expect(fedProd.nodes.some((n: any) => n.name === 'Staging West Node')).toBe(false);

    // 4. Tenant-scoped custom dashboard layout presets
    const saveLayout = await fetch(`${baseUrl}/api/preferences/dashboard`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        tenantId: 'staging',
        activePresetId: 'sre',
        widgets: [{ id: 'w1', type: 'fleet-kpi', title: 'Staging Health', span: 'full', visible: true }],
      }),
    });
    expect(saveLayout.status).toBe(200);
    const layoutStaging = await (await fetch(`${baseUrl}/api/preferences/dashboard?tenantId=staging`)).json();
    const layoutDefault = await (await fetch(`${baseUrl}/api/preferences/dashboard?tenantId=default`)).json();
    expect(layoutStaging.activePresetId).toBe('sre');
    expect(layoutDefault.activePresetId).toBe('executive');

    // 5. Per-tenant agent allowlist update + resolution + compliance report scoping
    const patchTenant = await fetch(`${baseUrl}/api/rbac/tenants/staging`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ allowedAgents: ['hermes-agent', 'openclaw'] }),
    });
    expect(patchTenant.status).toBe(200);
    const patchTenantJson = await patchTenant.json();
    expect(patchTenantJson.tenant.allowedAgents).toEqual(['hermes-agent', 'openclaw']);
    const tenantAgents = await (await fetch(`${baseUrl}/api/rbac/tenants/staging/agents`)).json();
    expect(tenantAgents.visibleAgents).toEqual(['hermes-agent', 'openclaw']);

    const compliance = await (await fetch(`${baseUrl}/api/compliance/report?framework=SOC2&tenantId=staging`)).json();
    expect(compliance.report.tenantId).toBe('staging');
  });
});

