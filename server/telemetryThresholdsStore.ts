/**
 * Persistent per-agent / per-tenant CPU and memory telemetry alert threshold preferences.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';

export interface TelemetryThresholds {
  cpuWarn: number;
  cpuCrit: number;
  memWarn: number;
  memCrit: number;
  autoThrottleEnabled?: boolean;
  autoSelfHealEnabled?: boolean;
  cpuThrottleCap?: number;
  ramThrottleLimitMb?: number;
  updatedAt?: string;
}

export const DEFAULT_TELEMETRY_THRESHOLDS: TelemetryThresholds = {
  cpuWarn: 65,
  cpuCrit: 85,
  memWarn: 65,
  memCrit: 85,
  autoThrottleEnabled: false,
  autoSelfHealEnabled: false,
  cpuThrottleCap: 75,
  ramThrottleLimitMb: 1024,
};

interface TelemetryPrefsDisk {
  schemaVersion: 1;
  byScope: Record<string, TelemetryThresholds>;
}

const FILE_NAME = 'telemetry-thresholds.json';

function sanitizeThresholds(input: Partial<TelemetryThresholds> | undefined, base: TelemetryThresholds): TelemetryThresholds {
  const clampPct = (v: unknown, fallback: number, min = 10, max = 100) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.round(Math.min(max, Math.max(min, n)));
  };
  const cpuWarn = clampPct(input?.cpuWarn, base.cpuWarn, 10, 95);
  const cpuCrit = clampPct(input?.cpuCrit, base.cpuCrit, cpuWarn + 1, 100);
  const memWarn = clampPct(input?.memWarn, base.memWarn, 10, 95);
  const memCrit = clampPct(input?.memCrit, base.memCrit, memWarn + 1, 100);
  const cpuThrottleCap = clampPct(input?.cpuThrottleCap, base.cpuThrottleCap ?? 75, 10, 100);
  const ramThrottleLimitMb = clampPct(input?.ramThrottleLimitMb, base.ramThrottleLimitMb ?? 1024, 128, 16384);
  const autoThrottleEnabled =
    typeof input?.autoThrottleEnabled === 'boolean' ? input.autoThrottleEnabled : Boolean(base.autoThrottleEnabled);
  const autoSelfHealEnabled =
    typeof input?.autoSelfHealEnabled === 'boolean' ? input.autoSelfHealEnabled : Boolean(base.autoSelfHealEnabled);

  return {
    cpuWarn,
    cpuCrit,
    memWarn,
    memCrit,
    autoThrottleEnabled,
    autoSelfHealEnabled,
    cpuThrottleCap,
    ramThrottleLimitMb,
    updatedAt: new Date().toISOString(),
  };
}

export function createTelemetryThresholdsStore(customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Telemetry thresholds path escaped target directory');
  }

  const readAll = (): TelemetryPrefsDisk => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed.byScope === 'object') {
          return { schemaVersion: 1, byScope: parsed.byScope };
        }
      }
    } catch {}
    return { schemaVersion: 1, byScope: {} };
  };

  const writeAll = (doc: TelemetryPrefsDisk) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  };

  const normalizeScope = (tenantId?: string, agentId?: string) => {
    const tid = String(tenantId || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'default';
    const aid = String(agentId || 'global').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'global';
    return `${tid}:${aid}`;
  };

  const get = (tenantId?: string, agentId?: string): TelemetryThresholds => {
    const doc = readAll();
    const exact = doc.byScope[normalizeScope(tenantId, agentId)];
    if (exact) return sanitizeThresholds(exact, DEFAULT_TELEMETRY_THRESHOLDS);
    const tenantDefault = doc.byScope[normalizeScope(tenantId, 'global')];
    if (tenantDefault) return sanitizeThresholds(tenantDefault, DEFAULT_TELEMETRY_THRESHOLDS);
    return { ...DEFAULT_TELEMETRY_THRESHOLDS };
  };

  const save = (
    input: Partial<TelemetryThresholds>,
    tenantId?: string,
    agentId?: string
  ): TelemetryThresholds => {
    const doc = readAll();
    const scopeKey = normalizeScope(tenantId, agentId);
    const current = get(tenantId, agentId);
    const next = sanitizeThresholds(input, current);
    doc.byScope[scopeKey] = next;
    writeAll(doc);
    return next;
  };

  return { get, save };
}

export const defaultTelemetryThresholdsStore = createTelemetryThresholdsStore();
