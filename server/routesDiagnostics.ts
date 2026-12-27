/**
 * Diagnostics endpoints: API log ring buffer, intercepted request logs,
 * and a secret-redacted downloadable diagnostic support bundle.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type Router } from 'express';
import { getRequestId, redactSensitiveData } from './middleware';

export interface ApiLogEntry {
  method: string;
  url: string;
  status: number;
  timestamp: string;
  requestId?: string;
}

export interface DiagnosticRequestLogEntry {
  id: string;
  requestId?: string;
  timestamp: string;
  method: string;
  url: string;
  pathname: string;
  status: number;
  durationMs: number;
  clientIp: string;
  payload?: any;
  requestHeaders?: any;
  stackTrace?: string;
}

export interface DiagnosticsRouterDeps {
  apiLogsBuffer: ApiLogEntry[];
  serverRequestLogs: DiagnosticRequestLogEntry[];
  getAgentStates: () => Record<string, any>;
  loadPersistence: () => Record<string, any>;
  hasDockerControlChannel: () => boolean;
  resolveDockerSocketPath: () => string;
  getEverosConfigSummary?: () => Record<string, unknown>;
}

function readPackageVersion(): string {
  const envVersion = (process.env.APP_VERSION || '').trim();
  if (envVersion && envVersion.toLowerCase() !== 'dev') {
    return envVersion;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {}
  return envVersion || 'dev';
}

export function createDiagnosticsRouter(deps: DiagnosticsRouterDeps): Router {
  const router = express.Router();

  // Diagnostics Logs
  router.get('/api/diagnostics/logs', (_req, res) => {
    res.json({
      success: true,
      logs: deps.apiLogsBuffer,
      count: deps.apiLogsBuffer.length,
    });
  });

  // Diagnostics Request Logs (Real-time HTTP requests ring buffer)
  router.get('/api/diagnostics/request-logs', (_req, res) => {
    res.json({
      success: true,
      logs: deps.serverRequestLogs,
      total: deps.serverRequestLogs.length,
      timestamp: new Date().toISOString(),
    });
  });

  // Real-time Server-Sent Events (SSE) stream for server request logs
  router.get('/api/diagnostics/request-logs/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    let closed = false;
    let lastSignature = '';

    const emitSnapshot = (force = false) => {
      if (closed || res.writableEnded) return;
      const list = deps.serverRequestLogs || [];
      const first = list[0];
      const signature = `${list.length}:${first?.id || ''}:${first?.status || 0}:${first?.timestamp || ''}`;
      if (!force && signature === lastSignature) return;
      lastSignature = signature;
      const payload = JSON.stringify({
        success: true,
        logs: list,
        total: list.length,
        timestamp: new Date().toISOString(),
      });
      res.write(`event: request-logs\ndata: ${payload}\n\n`);
    };

    emitSnapshot(true);

    const pollTimer = setInterval(() => emitSnapshot(false), 2000);
    const heartbeatTimer = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }
    }, 15000);

    req.on('close', () => {
      closed = true;
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
    });
  });

  // Secret-redacted downloadable diagnostic support bundle
  router.get('/api/diagnostics/bundle', (req, res) => {
    const requestId = getRequestId(req);
    const agentStates = deps.getAgentStates() || {};
    const persistence = deps.loadPersistence() || {};
    const dockerConnected = deps.hasDockerControlChannel();

    const agentsSummary: Record<string, unknown> = {};
    for (const [agentId, state] of Object.entries(agentStates)) {
      const s = state && typeof state === 'object' ? state : {};
      agentsSummary[agentId] = {
        status: s.status || 'unknown',
        containerId: s.containerId || null,
        containerName: s.containerName || null,
        image: s.image || null,
        startedAt: s.startedAt || null,
        uptimeSeconds: typeof s.uptimeSeconds === 'number' ? s.uptimeSeconds : 0,
        recentLogs: Array.isArray(s.logs)
          ? redactSensitiveData(s.logs.slice(-50))
          : [],
      };
    }

    const recentRequests = deps.serverRequestLogs.slice(0, 75).map((entry) => ({
      id: entry.id,
      requestId: entry.requestId,
      timestamp: entry.timestamp,
      method: entry.method,
      url: redactSensitiveData(entry.url),
      pathname: entry.pathname,
      status: entry.status,
      durationMs: entry.durationMs,
      requestHeaders: redactSensitiveData(entry.requestHeaders || {}),
    }));

    const bundle = {
      schemaVersion: 1,
      redacted: true,
      generatedAt: new Date().toISOString(),
      requestId,
      backend: {
        runtime: 'express',
        appVersion: readPackageVersion(),
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptimeSeconds: Math.round(process.uptime()),
        hostname: os.hostname(),
      },
      docker: {
        connected: dockerConnected,
        simulated: !dockerConnected,
        socketPath: deps.resolveDockerSocketPath(),
      },
      agents: agentsSummary,
      configs: redactSensitiveData(persistence.configs || {}),
      gateway: redactSensitiveData(persistence.gateway || {}),
      everos: deps.getEverosConfigSummary ? redactSensitiveData(deps.getEverosConfigSummary()) : undefined,
      recentApiLogs: deps.apiLogsBuffer.slice(0, 75).map((entry) => ({
        ...entry,
        url: redactSensitiveData(entry.url),
      })),
      recentRequests,
    };

    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', 'attachment; filename="clawdock-diagnostic-bundle.json"');
    }
    res.json(bundle);
  });

  return router;
}
