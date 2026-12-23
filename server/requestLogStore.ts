/**
 * Structured JSON logger, request ring buffer, and API audit logging middleware.
 */

import type express from 'express';
import { classifyApiMutationAudit, defaultAuditStore } from './auditLog';
import { getRequestId, redactSensitiveData } from './middleware';
import { defaultRbacStore } from './rbacStore';

export function jsonConsoleLog(
  level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG',
  source: string,
  message: string,
  meta: Record<string, unknown> = {}
): void {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    source,
    message,
    container: 'picoclaw-applet',
    ...meta,
  };
  console.log(JSON.stringify(record));
}

export interface ServerRequestLog {
  id: string;
  requestId?: string;
  timestamp: string;
  method: string;
  url: string;
  pathname: string;
  status: number;
  durationMs: number;
  clientIp: string;
  payload?: unknown;
  requestHeaders?: unknown;
  stackTrace?: string;
}

export function createRequestLogRuntime(): {
  apiLogsBuffer: Array<{ method: string; url: string; status: number; timestamp: string; requestId?: string }>;
  serverRequestLogs: ServerRequestLog[];
  apiLoggingMiddleware: express.RequestHandler;
} {
  const apiLogsBuffer: Array<{ method: string; url: string; status: number; timestamp: string; requestId?: string }> = [];
  const serverRequestLogs: ServerRequestLog[] = [];

  const initialEndpoints = [
    { method: 'GET', path: '/api/health', baseMs: 14 },
    { method: 'GET', path: '/api/agents/all/config', baseMs: 42 },
    { method: 'GET', path: '/api/models', baseMs: 78 },
    { method: 'GET', path: '/api/diagnostics/request-logs', baseMs: 9 },
    { method: 'GET', path: '/api/diagnostics/logs', baseMs: 16 },
    { method: 'GET', path: '/api/docker/status', baseMs: 60 },
    { method: 'POST', path: '/api/test-conn-v2', baseMs: 115 },
    { method: 'GET', path: '/api/app/version', baseMs: 11 },
    { method: 'GET', path: '/api/agents/hermes-agent/status', baseMs: 28 },
    { method: 'GET', path: '/api/agents/zeroclaw/config', baseMs: 34 },
    { method: 'POST', path: '/api/save-config', baseMs: 92 },
  ];

  const seedNow = Date.now();
  for (let i = 0; i < 50; i++) {
    const ep = initialEndpoints[i % initialEndpoints.length];
    const jitter = Math.floor(Math.sin(i * 0.8) * 22) + (i % 7 === 0 ? 45 : 0);
    const durationMs = Math.max(6, ep.baseMs + jitter);
    const status = i === 17 ? 404 : i === 39 ? 500 : 200;
    serverRequestLogs.push({
      id: `req_init_${50 - i}`,
      timestamp: new Date(seedNow - i * 14000).toISOString(),
      method: ep.method,
      url: ep.path,
      pathname: ep.path,
      status,
      durationMs,
      clientIp: '127.0.0.1',
      requestHeaders: {
        host: 'localhost:3000',
        accept: 'application/json',
        'user-agent': 'Clawdock-Monitor/1.0',
      },
      payload: ep.method === 'POST' ? { agentId: 'hermes-agent', test: true } : undefined,
      stackTrace:
        status === 500
          ? `Error: Internal Server Error on ${ep.path}\n    at handleRequest (/app/applet/server.ts:138:11)`
          : undefined,
    });
  }

  serverRequestLogs.unshift({
    id: 'req_seed_405_commit',
    timestamp: new Date(seedNow - 20000).toISOString(),
    method: 'DELETE',
    url: '/api/persistence/commit',
    pathname: '/api/persistence/commit',
    status: 405,
    durationMs: 12,
    clientIp: '127.0.0.1',
    requestHeaders: {
      host: 'localhost:3000',
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'Clawdock-Diagnostic-Interceptor/1.0',
    },
    payload: {
      agentId: 'hermes-agent',
      action: 'delete_persistence_state',
      reason: 'simulated_method_mismatch',
    },
    stackTrace: `HTTP 405 Method Interceptor: Method 'DELETE' not allowed on route '/api/persistence/commit'
Allowed Methods: GET, POST, PUT, OPTIONS
    at app.all (/app/applet/server.ts:2455:24)
    at Layer.handle [as handle_request] (/app/applet/node_modules/express/lib/router/layer.js:95:5)`,
  });

  const apiLoggingMiddleware: express.RequestHandler = (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      const startTime = Date.now();
      const origEnd = res.end;
      res.end = function (...args: unknown[]) {
        const elapsedMs = Date.now() - startTime;

        jsonConsoleLog(
          res.statusCode >= 400 ? 'WARN' : 'INFO',
          'express-api',
          `${req.method} ${req.originalUrl || req.url} HTTP ${res.statusCode} (${elapsedMs}ms)`,
          {
            method: req.method,
            url: req.originalUrl || req.url,
            path: req.path,
            status: res.statusCode,
            elapsedMs,
            requestId: getRequestId(req),
            userAgent: req.get('user-agent') || 'browser',
            ip: req.ip || req.socket.remoteAddress,
          }
        );

        if (req.path !== '/api/diagnostics/logs' && req.path !== '/api/diagnostics/request-logs') {
          const requestId = getRequestId(req);
          apiLogsBuffer.unshift({
            method: req.method,
            url: String(redactSensitiveData(req.originalUrl || req.url)),
            status: res.statusCode,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            requestId,
          });
          if (apiLogsBuffer.length > 100) apiLogsBuffer.pop();

          serverRequestLogs.unshift({
            id: `req_${Math.random().toString(36).substring(2, 9)}`,
            requestId,
            timestamp: new Date().toISOString(),
            method: req.method,
            url: String(redactSensitiveData(req.originalUrl || req.url)),
            pathname: req.path,
            status: res.statusCode,
            durationMs: elapsedMs,
            clientIp: (req.ip || req.socket?.remoteAddress || '127.0.0.1') as string,
            payload: req.body ? redactSensitiveData(req.body) : null,
            requestHeaders: redactSensitiveData(req.headers || {}),
            stackTrace:
              (req as unknown as { stackTrace?: string }).stackTrace ||
              (res.statusCode === 405
                ? `HTTP 405 Method Not Allowed on ${req.path}`
                : res.statusCode >= 500
                  ? `HTTP ${res.statusCode} Server Error on ${req.path}`
                  : undefined),
          });
          if (serverRequestLogs.length > 200) serverRequestLogs.pop();

          const auditMeta = classifyApiMutationAudit(req.method, req.path, req.body, res.statusCode);
          if (auditMeta.record && res.statusCode !== 401) {
            defaultAuditStore.append({
              action: auditMeta.action,
              category: auditMeta.category,
              target: auditMeta.target,
              outcome: res.statusCode < 400 ? 'success' : 'error',
              status: res.statusCode,
              requestId,
              actor: defaultRbacStore.getOperatorActorLabel(req),
              summary: auditMeta.summary,
              changedPaths: auditMeta.changedPaths,
            });
          }
        }
        return origEnd.apply(res, args as Parameters<typeof origEnd>);
      } as typeof res.end;
    }
    next();
  };

  return {
    apiLogsBuffer,
    serverRequestLogs,
    apiLoggingMiddleware,
  };
}
