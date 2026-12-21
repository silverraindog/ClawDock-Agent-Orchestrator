/**
 * Persistent local redacted audit trail for config changes, container lifecycle,
 * gateway/env mutations, and rejected unauthorized mutation attempts.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSensitiveData, redactSensitiveString } from './middleware';

export type AuditCategory = 'config' | 'container' | 'gateway' | 'env' | 'skills' | 'security' | 'system';
export type AuditOutcome = 'success' | 'rejected' | 'error';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  category: AuditCategory;
  target: string;
  outcome: AuditOutcome;
  status: number;
  requestId?: string;
  actor: string;
  summary: string;
  tenantId?: string;
  changedPaths?: string[];
}

export interface AppendAuditInput {
  action: string;
  category: AuditCategory;
  target: string;
  outcome: AuditOutcome;
  status: number;
  requestId?: string;
  actor?: string;
  summary: string;
  tenantId?: string;
  changedPaths?: string[];
  timestamp?: string;
}

export interface AuditLogQuery {
  category?: string;
  target?: string;
  tenantId?: string;
  limit?: number;
}

const MAX_AUDIT_ENTRIES = 500;
const AUDIT_FILE_NAME = 'audit-log.json';

function maskActor(rawActor: unknown): string {
  const text = typeof rawActor === 'string' ? rawActor.trim() : '';
  if (!text) return 'local-operator';
  if (text === '::1' || text === '127.0.0.1' || text === '::ffff:127.0.0.1') {
    return 'localhost';
  }
  return redactSensitiveString(text).slice(0, 64);
}

export function resolveAuditDataDir(customDir?: string): string {
  const baseRoot = process.cwd();
  const candidate = (customDir || process.env.CLAWDOCK_DATA_DIR || '').trim();
  if (!candidate) {
    return path.resolve(baseRoot, 'data', 'clawdock');
  }
  const resolved = path.resolve(candidate);
  return resolved;
}

function collectSafeChangedKeys(body: unknown, prefix = '', depth = 0, out: string[] = []): string[] {
  if (depth > 2 || !body || typeof body !== 'object' || Array.isArray(body) || out.length >= 16) {
    return out;
  }
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const keyPath = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) {
      collectSafeChangedKeys(v, keyPath, depth + 1, out);
    } else {
      out.push(keyPath);
    }
    if (out.length >= 16) break;
  }
  return out;
}

export function classifyApiMutationAudit(
  method: string,
  reqPath: string,
  body?: unknown,
  status = 200
): {
  record: boolean;
  action: string;
  category: AuditCategory;
  target: string;
  summary: string;
  changedPaths?: string[];
} {
  const upper = method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(upper)) {
    return { record: false, action: 'read', category: 'system', target: reqPath, summary: '' };
  }

  // Skip ephemeral audit log read/clear recursion & passive probe checks unless rejected (401/403)
  if (status !== 401 && status !== 403) {
    if (
      reqPath.startsWith('/api/test-conn') ||
      reqPath === '/api/benchmark' ||
      reqPath === '/api/proxy/models' ||
      reqPath === '/api/proxy/llm' ||
      reqPath === '/api/chat'
    ) {
      return { record: false, action: 'probe', category: 'system', target: reqPath, summary: '' };
    }
  }

  if (status === 401) {
    return {
      record: true,
      action: 'auth.rejected',
      category: 'security',
      target: reqPath,
      summary: `Rejected unauthorized ${upper} ${reqPath} (token guard)`,
    };
  }

  const agentConfigMatch = reqPath.match(/^\/api\/agents\/([^/]+)\/config(?:\/rollback)?$/);
  if (agentConfigMatch) {
    const agentId = decodeURIComponent(agentConfigMatch[1]);
    const isRollback = reqPath.endsWith('/rollback');
    const changedPaths = collectSafeChangedKeys((body as any)?.config || body);
    return {
      record: true,
      action: isRollback ? 'config.rollback' : 'config.save',
      category: 'config',
      target: agentId,
      summary: isRollback
        ? `Rolled back configuration for ${agentId}`
        : `Saved configuration for ${agentId}`,
      changedPaths,
    };
  }

  if (reqPath === '/api/save-config' || reqPath === '/api/persistence/commit') {
    const target = String((body as any)?.agentId || 'fleet');
    return {
      record: true,
      action: reqPath === '/api/save-config' ? 'config.save' : 'persistence.commit',
      category: 'config',
      target,
      summary: reqPath === '/api/save-config' ? `Saved configuration for ${target}` : `Committed fleet persistence state`,
      changedPaths: collectSafeChangedKeys((body as any)?.config || body),
    };
  }

  if (reqPath.startsWith('/api/presets/apply')) {
    const presetName = String((body as any)?.presetName || (body as any)?.presetId || 'preset');
    const target = String((body as any)?.agentId || 'agent');
    return {
      record: true,
      action: 'preset.apply',
      category: 'config',
      target,
      summary: `Applied preset "${redactSensitiveString(presetName)}" to ${target}`,
    };
  }

  const lifecycleMatch = reqPath.match(/^\/api\/agents\/([^/]+)\/(start|stop|restart|install|repair)$/);
  if (lifecycleMatch) {
    const agentId = decodeURIComponent(lifecycleMatch[1]);
    const op = lifecycleMatch[2];
    return {
      record: true,
      action: `container.${op}`,
      category: 'container',
      target: agentId,
      summary: `Executed container ${op} for ${agentId}`,
    };
  }

  if (reqPath === '/api/agents/restart-all') {
    return {
      record: true,
      action: 'container.restart_all',
      category: 'container',
      target: 'fleet',
      summary: 'Executed bulk restart across all agent containers',
    };
  }

  if (reqPath === '/api/agents/openclaw/fix' || reqPath.startsWith('/api/openclaw/repair') || reqPath.startsWith('/api/zeroclaw/repair')) {
    return {
      record: true,
      action: 'container.repair',
      category: 'container',
      target: reqPath.includes('zeroclaw') ? 'zeroclaw' : 'openclaw',
      summary: `Ran runtime repair flow (${upper} ${reqPath})`,
    };
  }

  if (reqPath.startsWith('/api/docker/containers/') || reqPath.startsWith('/api/agentgateway/container/')) {
    return {
      record: true,
      action: 'container.control',
      category: 'container',
      target: reqPath.split('/').slice(-2).join('/'),
      summary: `Container action ${upper} ${reqPath}`,
    };
  }

  if (reqPath.startsWith('/api/gateway') || reqPath.startsWith('/api/agentgateway/')) {
    return {
      record: true,
      action: 'gateway.update',
      category: 'gateway',
      target: String((body as any)?.agentId || 'gateway'),
      summary: `Updated gateway setting (${upper} ${reqPath})`,
    };
  }

  if (reqPath.startsWith('/api/env-files')) {
    return {
      record: true,
      action: upper === 'DELETE' ? 'env.delete' : 'env.write',
      category: 'env',
      target: reqPath,
      summary: `Modified environment file via ${upper} ${reqPath}`,
    };
  }

  if (reqPath.includes('/skills') || reqPath.includes('/installed-skills')) {
    return {
      record: true,
      action: `skills.${upper.toLowerCase()}`,
      category: 'skills',
      target: String((body as any)?.skillId || reqPath),
      summary: `Skill action via ${upper} ${reqPath}`,
    };
  }

  if (reqPath === '/api/audit-logs' && upper === 'DELETE') {
    return {
      record: false,
      action: 'audit.clear',
      category: 'system',
      target: 'audit-log',
      summary: 'Cleared audit log',
    };
  }

  if (reqPath.startsWith('/api/diagnostics/')) {
    return { record: false, action: 'diagnostics', category: 'system', target: reqPath, summary: '' };
  }

  return {
    record: true,
    action: `${upper.toLowerCase()}.mutation`,
    category: reqPath.includes('memory-backend') || reqPath.includes('everos') ? 'config' : 'system',
    target: reqPath,
    summary: `${upper} ${reqPath}`,
  };
}

export function createAuditStore(customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, AUDIT_FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Audit log path escaped target directory');
  }

  const readAll = (): AuditLogEntry[] => {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as AuditLogEntry[]) : [];
    } catch {
      return [];
    }
  };

  const writeAll = (entries: AuditLogEntry[]): void => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const bounded = entries.slice(0, MAX_AUDIT_ENTRIES);
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Best-effort local audit log never blocks API operations
    }
  };

  const append = (input: AppendAuditInput): AuditLogEntry => {
    const safeSummary = redactSensitiveString(String(input.summary || input.action)).slice(0, 400);
    const safeTarget = redactSensitiveString(String(input.target || 'system')).slice(0, 160);
    const safePaths = Array.isArray(input.changedPaths)
      ? input.changedPaths.map((p) => redactSensitiveString(String(p)).slice(0, 120)).slice(0, 20)
      : undefined;

    const safeTenant = String(input.tenantId || 'default').trim().toLowerCase().slice(0, 64) || 'default';
    const entry: AuditLogEntry = redactSensitiveData({
      id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      timestamp: input.timestamp || new Date().toISOString(),
      action: String(input.action || 'system.event').slice(0, 80),
      category: input.category,
      target: safeTarget,
      outcome: input.outcome,
      status: Number(input.status) || 200,
      requestId: input.requestId ? String(input.requestId).slice(0, 128) : undefined,
      actor: maskActor(input.actor),
      summary: safeSummary,
      tenantId: safeTenant,
      ...(safePaths && safePaths.length > 0 ? { changedPaths: safePaths } : {}),
    }) as AuditLogEntry;

    const existing = readAll();
    existing.unshift(entry);
    writeAll(existing);
    return entry;
  };

  const query = (opts: AuditLogQuery = {}): { logs: AuditLogEntry[]; total: number; filePath: string } => {
    const all = readAll();
    const cat = (opts.category || '').trim().toLowerCase();
    const tgt = (opts.target || '').trim().toLowerCase();
    const tenant = (opts.tenantId || '').trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (cat && cat !== 'all' && String(item.category).toLowerCase() !== cat) return false;
      if (tenant && tenant !== 'all' && String(item.tenantId || 'default').toLowerCase() !== tenant) return false;
      if (tgt && !String(item.target).toLowerCase().includes(tgt) && !String(item.summary).toLowerCase().includes(tgt)) {
        return false;
      }
      return true;
    });
    const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), MAX_AUDIT_ENTRIES);
    return {
      logs: filtered.slice(0, limit),
      total: filtered.length,
      filePath,
    };
  };

  const clear = (): void => {
    writeAll([]);
  };

  return {
    filePath,
    append,
    query,
    clear,
  };
}

export const defaultAuditStore = createAuditStore();
