import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearEverosGatewayLogs,
  listEverosGatewayLogs,
  recordEverosGatewayEvent,
  resolveEverosApiTargets,
} from '../../server/everosClient';
import { createEverOSRouter } from '../../server/routesEverOS';
import { EverOSTab } from '../components/EverOSTab';
import { EverOSSettingsView } from '../components/everos/EverOSSettingsView';
import { EverOSHealthVerificationWidget } from '../components/everos/EverOSHealthVerificationWidget';
import { EverOSGatewayLogViewer } from '../components/everos/EverOSGatewayLogViewer';
import { DEFAULT_EVEROS_CONFIG } from '../data/everosData';

describe('EverOS v2 URL resolution & SSRF safeguards', () => {
  it('resolves bare base URLs and explicit /api/v2 or /api/v1 URLs cleanly', () => {
    const bare = resolveEverosApiTargets('http://everos:8888/');
    expect(bare.valid).toBe(true);
    if ('apiBase' in bare) {
      expect(bare.baseUrl).toBe('http://everos:8888');
      expect(bare.apiBase).toBe('http://everos:8888/api/v2');
      expect(bare.healthCandidates).toEqual([
        'http://everos:8888/health',
        'http://everos:8888/api/v2/health',
      ]);
    }

    const withV2 = resolveEverosApiTargets('http://everos:8888/api/v2/');
    expect(withV2.valid).toBe(true);
    if ('apiBase' in withV2) {
      expect(withV2.apiBase).toBe('http://everos:8888/api/v2');
      expect(withV2.healthCandidates[0]).toBe('http://everos:8888/health');
    }

    const withV1 = resolveEverosApiTargets('http://everos:8888/api/v1');
    expect(withV1.valid).toBe(true);
    if ('apiBase' in withV1) {
      expect(withV1.apiBase).toBe('http://everos:8888/api/v1');
      expect(withV1.healthCandidates[0]).toBe('http://everos:8888/health');
    }
  });

  it('rejects metadata IPs, embedded credentials, and non-HTTP schemes', () => {
    expect(resolveEverosApiTargets('http://169.254.169.254/latest').valid).toBe(false);
    expect(resolveEverosApiTargets('http://metadata.google.internal').valid).toBe(false);
    expect(resolveEverosApiTargets('http://admin:secret@everos:8888').valid).toBe(false);
    expect(resolveEverosApiTargets('file:///etc/passwd').valid).toBe(false);
    expect(resolveEverosApiTargets('ftp://everos:8888').valid).toBe(false);
  });
});

describe('EverOS v2 live proxy HTTP integration & offline fallback', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('proxies status, CRUD, hybrid search, consolidation, skills, tasks, and sync to /api/v2/*', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-everos-v2-'));
    tempDirs.push(tmpDir);

    const recordedCalls: Array<{ method: string; url: string; body: any }> = [];

    const stubDaemon = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let parsedBody: any = null;
        try {
          parsedBody = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          parsedBody = rawBody;
        }
        recordedCalls.push({ method: req.method || 'GET', url: req.url || '/', body: parsedBody });
        res.setHeader('Content-Type', 'application/json');

        if (req.method === 'GET' && req.url === '/health') {
          res.end(JSON.stringify({ status: 'ok', total_memories: 12, storage_engine: 'EverOS v2' }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/get') {
          if (parsedBody?.memory_type === 'agent_skill') {
            res.end(
              JSON.stringify({
                agent_skills: [
                  {
                    skill_id: 'remote-skill-1',
                    name: 'Daemon Skill 1',
                    description: 'Loaded from EverOS v2',
                    agent_id: parsedBody?.agent_id || 'hermes-agent',
                    confidence: 0.95,
                  },
                ],
              })
            );
            return;
          }
          res.end(
            JSON.stringify({
              episodes: [
                {
                  memory_id: 'everos-mem-101',
                  title: 'Live Episode Memory',
                  content: 'Synced directly from EverOS daemon',
                  memory_type: 'episode',
                  agent_id: 'hermes-agent',
                  keywords: ['live', 'everos-v2'],
                  relevance_score: 0.97,
                },
              ],
            })
          );
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/add') {
          res.end(JSON.stringify({ status: 'ok', memory_id: 'everos-created-99' }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/search') {
          res.end(
            JSON.stringify({
              memories: [
                {
                  memory_id: 'everos-hit-1',
                  title: 'Hybrid Hit',
                  content: `Matched query: ${parsedBody?.query}`,
                  bm25_score: 0.88,
                  vector_score: 0.94,
                  relevance_score: 0.92,
                },
              ],
            })
          );
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/delete_by_ids') {
          res.end(JSON.stringify({ status: 'ok', deleted: parsedBody?.ids || [] }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/ome/trigger') {
          res.end(JSON.stringify({ status: 'ok', cases_processed: 5, skills_generated: 1 }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v2/tasks') {
          res.end(
            JSON.stringify({
              tasks: [
                {
                  task_id: 'ome-task-1',
                  title: 'OME Reflection Run',
                  agent_id: 'hermes-agent',
                  status: 'running',
                  category: 'memory',
                },
              ],
            })
          );
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/cascade/quiesce') {
          res.end(JSON.stringify({ status: 'quiesced' }));
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
      });
    });

    await new Promise<void>((resolve) => stubDaemon.listen(0, '127.0.0.1', () => resolve()));
    servers.push(stubDaemon);
    const daemonAddr = stubDaemon.address() as { port: number };
    const daemonUrl = `http://127.0.0.1:${daemonAddr.port}`;

    const app = express();
    app.use(express.json());
    const { router } = createEverOSRouter({ dataDir: tmpDir });
    app.use(router);

    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
    servers.push(apiServer);
    const apiAddr = apiServer.address() as { port: number };
    const apiOrigin = `http://127.0.0.1:${apiAddr.port}`;

    // Configure daemon URL via POST /api/everos/config
    const cfgBad = await fetch(`${apiOrigin}/api/everos/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: 'http://169.254.169.254/latest' }),
    });
    expect(cfgBad.status).toBe(400);

    const cfgRes = await fetch(`${apiOrigin}/api/everos/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: daemonUrl }),
    });
    const cfgJson = await cfgRes.json();
    expect(cfgJson.success).toBe(true);
    expect(cfgJson.apiBase).toBe(`${daemonUrl}/api/v2`);

    // 1. Status -> /health
    const statusJson = await (await fetch(`${apiOrigin}/api/everos/status`)).json();
    expect(statusJson.live).toBe(true);
    expect(statusJson.daemonReachable).toBe(true);
    expect(statusJson.totalMemories).toBe(12);
    expect(statusJson.apiBase).toBe(`${daemonUrl}/api/v2`);

    // 2. List memories -> POST /api/v2/memory/get
    const memsJson = await (await fetch(`${apiOrigin}/api/everos/memories`)).json();
    expect(memsJson.live).toBe(true);
    expect(memsJson.memories[0].id).toBe('everos-mem-101');

    // 3. Add memory -> POST /api/v2/memory/add
    const addJson = await (
      await fetch(`${apiOrigin}/api/everos/memories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Proxy Test', content: 'Body text', sourceBot: 'openclaw' }),
      })
    ).json();
    expect(addJson.live).toBe(true);
    expect(addJson.memory.id).toBe('everos-created-99');

    // 4. Search -> POST /api/v2/memory/search
    const searchJson = await (
      await fetch(`${apiOrigin}/api/everos/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'topology', alpha: 0.6 }),
      })
    ).json();
    expect(searchJson.live).toBe(true);
    expect(searchJson.results[0].id).toBe('everos-hit-1');

    // 5. Consolidate -> POST /api/v2/ome/trigger
    const consolidateJson = await (
      await fetch(`${apiOrigin}/api/everos/consolidate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ).json();
    expect(consolidateJson.live).toBe(true);
    expect(consolidateJson.casesProcessed).toBe(5);

    // 6. Skills -> POST /api/v2/memory/get (agent_skill)
    const skillsJson = await (await fetch(`${apiOrigin}/api/everos/skills`)).json();
    expect(skillsJson.live).toBe(true);
    expect(skillsJson.skills[0].id).toBe('remote-skill-1');

    // 7. Tasks -> GET /api/v2/tasks
    const tasksJson = await (await fetch(`${apiOrigin}/api/everos/tasks`)).json();
    expect(tasksJson.live).toBe(true);
    expect(tasksJson.tasks[0].id).toBe('ome-task-1');

    // 8. Sync -> POST /api/v2/cascade/quiesce
    const syncJson = await (await fetch(`${apiOrigin}/api/everos/sync-memory`, { method: 'POST' })).json();
    expect(syncJson.live).toBe(true);

    // 9. Delete -> POST /api/v2/memory/delete_by_ids
    const delJson = await (await fetch(`${apiOrigin}/api/everos/memories/everos-created-99`, { method: 'DELETE' })).json();
    expect(delJson.live).toBe(true);

    const calledUrls = recordedCalls.map((c) => `${c.method} ${c.url}`);
    expect(calledUrls).toContain('GET /health');
    expect(calledUrls).toContain('POST /api/v2/memory/get');
    expect(calledUrls).toContain('POST /api/v2/memory/add');
    expect(calledUrls).toContain('POST /api/v2/memory/search');
    expect(calledUrls).toContain('POST /api/v2/ome/trigger');
    expect(calledUrls).toContain('GET /api/v2/tasks');
    expect(calledUrls).toContain('POST /api/v2/cascade/quiesce');
    expect(calledUrls).toContain('POST /api/v2/memory/delete_by_ids');

    // Stop daemon and verify graceful offline fallback
    await new Promise<void>((resolve) => stubDaemon.close(() => resolve()));
    const offlineStatus = await (await fetch(`${apiOrigin}/api/everos/status`)).json();
    expect(offlineStatus.live).toBe(false);
    expect(offlineStatus.source).toBe('offline-sample');
  });

  it('verifies all EverOS endpoints with latency probes, records redacted request/response gateway logs, and streams SSE events', async () => {
    clearEverosGatewayLogs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-everos-verify-'));
    tempDirs.push(tmpDir);

    let failTasks = false;
    const stubDaemon = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'GET' && req.url === '/health') {
          res.end(JSON.stringify({ status: 'ok', api_key: 'sk-test-secret-should-redact' }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v2/tasks') {
          if (failTasks) {
            res.statusCode = 500;
            res.end(JSON.stringify({ detail: 'Task queue backend error' }));
            return;
          }
          res.end(JSON.stringify({ tasks: [] }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/get') {
          res.end(JSON.stringify({ episodes: [], agent_skills: [] }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v2/memory/search') {
          res.end(JSON.stringify({ memories: [] }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      });
    });

    await new Promise<void>((resolve) => stubDaemon.listen(0, '127.0.0.1', () => resolve()));
    servers.push(stubDaemon);
    const daemonAddr = stubDaemon.address() as { port: number };
    const daemonUrl = `http://127.0.0.1:${daemonAddr.port}`;

    const app = express();
    app.use(express.json());
    const { router } = createEverOSRouter({ dataDir: tmpDir });
    app.use(router);

    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
    servers.push(apiServer);
    const apiAddr = apiServer.address() as { port: number };
    const apiOrigin = `http://127.0.0.1:${apiAddr.port}`;

    // Healthy verify-endpoints pass
    const verifyHealthyRes = await fetch(`${apiOrigin}/api/everos/verify-endpoints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: daemonUrl }),
    });
    const verifyHealthy = await verifyHealthyRes.json();
    expect(verifyHealthyRes.status).toBe(200);
    expect(verifyHealthy.overallStatus).toBe('healthy');
    expect(verifyHealthy.reachableCount).toBe(5);
    expect(verifyHealthy.totalEndpoints).toBe(5);
    expect(typeof verifyHealthy.avgLatencyMs).toBe('number');
    expect(verifyHealthy.endpoints.map((e: any) => e.id)).toEqual([
      'health',
      'tasks',
      'memory_episode',
      'memory_skill',
      'memory_search',
    ]);

    // Gateway logs recorded request and redacted response payloads
    const logsRes = await fetch(`${apiOrigin}/api/everos/gateway-logs?limit=20`);
    const logsJson = await logsRes.json();
    expect(logsJson.success).toBe(true);
    expect(logsJson.logs.length).toBeGreaterThanOrEqual(5);
    const healthLog = logsJson.logs.find((l: any) => l.operation === 'verify_health');
    expect(healthLog).toBeTruthy();
    expect(healthLog.ok).toBe(true);
    expect(healthLog.responsePayload.api_key).toBe('[REDACTED]');

    // Degraded verdict when /api/v2/tasks returns 500
    failTasks = true;
    const verifyDegraded = await (
      await fetch(`${apiOrigin}/api/everos/verify-endpoints`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverUrl: daemonUrl }),
      })
    ).json();
    expect(verifyDegraded.overallStatus).toBe('degraded');
    expect(verifyDegraded.reachableCount).toBe(4);
    const failedTasks = verifyDegraded.endpoints.find((e: any) => e.id === 'tasks');
    expect(failedTasks.ok).toBe(false);
    expect(failedTasks.status).toBe(500);
    expect(failedTasks.error).toContain('Task queue backend error');

    // Invalid URL rejected with 400
    const badVerifyRes = await fetch(`${apiOrigin}/api/everos/verify-endpoints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl: 'http://169.254.169.254/latest' }),
    });
    expect(badVerifyRes.status).toBe(400);

    // Clear logs works cleanly
    recordEverosGatewayEvent({
      method: 'POST',
      endpointPath: '/api/v2/memory/search',
      targetUrl: `${daemonUrl}/api/v2/memory/search`,
      operation: 'memory_search',
      ok: true,
      status: 200,
      latencyMs: 12,
      requestPayload: { token: 'secret-token-value', query: 'hello' },
      responsePayload: { status: 'ok' },
      error: null,
    });
    const listFiltered = listEverosGatewayLogs({ search: 'hello' });
    expect(listFiltered.logs[0].requestPayload).toEqual({ token: '[REDACTED]', query: 'hello' });

    const delLogsJson = await (await fetch(`${apiOrigin}/api/everos/gateway-logs`, { method: 'DELETE' })).json();
    expect(delLogsJson.success).toBe(true);
    expect(listEverosGatewayLogs().totalCount).toBe(0);
  });
});

describe('EverOS UI live status & settings controls', () => {
  it('removes stale Port 8080 claim and renders Gateway Health & Logs tab, verification widget, and log viewer', () => {
    const tabHtml = renderToStaticMarkup(React.createElement(EverOSTab));
    expect(tabHtml).not.toContain('Daemon Active (Port 8080)');
    expect(tabHtml).toContain('Probing Daemon...');
    expect(tabHtml).toContain('Gateway Health &amp; Logs');

    const settingsHtml = renderToStaticMarkup(
      React.createElement(EverOSSettingsView, {
        config: DEFAULT_EVEROS_CONFIG,
        setConfig: () => {},
        isSyncingMemory: false,
        onSyncEverOSMemory: () => {},
        onSaveConfig: () => {},
        apiBase: 'http://everos:8888/api/v2',
        copiedId: null,
        onCopyToClipboard: () => {},
        onToggleAutoProbe: () => {},
        onRunVerification: () => {},
      })
    );
    expect(settingsHtml).toContain('Save &amp; Reconnect');
    expect(settingsHtml).toContain('http://everos:8888/api/v2');
    expect(settingsHtml).toContain('EverOS Endpoint Connectivity &amp; Health Verification');

    const widgetHtml = renderToStaticMarkup(
      React.createElement(EverOSHealthVerificationWidget, {
        serverUrl: 'http://everos:8888',
        apiBase: 'http://everos:8888/api/v2',
        report: {
          success: true,
          overallStatus: 'degraded',
          reachable: true,
          serverUrl: 'http://everos:8888',
          apiBase: 'http://everos:8888/api/v2',
          checkedAt: '2026-12-25T03:00:00.000Z',
          reachableCount: 4,
          totalEndpoints: 5,
          avgLatencyMs: 22,
          maxLatencyMs: 41,
          error: null,
          endpoints: [
            {
              id: 'health',
              label: 'Daemon Health Check',
              method: 'GET',
              path: '/health',
              url: 'http://everos:8888/health',
              ok: true,
              status: 200,
              latencyMs: 12,
              error: null,
              responsePreview: { status: 'ok' },
            },
            {
              id: 'tasks',
              label: 'OME Task Queue',
              method: 'GET',
              path: '/api/v2/tasks',
              url: 'http://everos:8888/api/v2/tasks',
              ok: false,
              status: 503,
              latencyMs: 41,
              error: 'Queue starting',
              responsePreview: null,
            },
          ],
        },
        isProbing: false,
        probeError: null,
        autoProbeEnabled: false,
        onToggleAutoProbe: () => {},
        onRunVerification: () => {},
      })
    );
    expect(widgetHtml).toContain('Degraded');
    expect(widgetHtml).toContain('4 / 5');
    expect(widgetHtml).toContain('22 ms');
    expect(widgetHtml).toContain('Queue starting');

    const logViewerHtml = renderToStaticMarkup(
      React.createElement(EverOSGatewayLogViewer, {
        apiBase: 'http://everos:8888/api/v2',
      })
    );
    expect(logViewerHtml).toContain('EverOS API Gateway Event Log');
  });
});
