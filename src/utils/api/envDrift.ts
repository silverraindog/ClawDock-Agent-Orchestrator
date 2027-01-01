import { apiFetch } from './core';

export interface BotEnvDriftEntry {
  agentId: string;
  expectedUserId: string;
  filePath: string;
  exists: boolean;
  mode: string | null;
  missingKeys: string[];
  legacyKeys: string[];
  wrongUserId: boolean;
  actualUserId: string | null;
  actualBaseUrl: string | null;
  drifted: boolean;
}

export interface BotEnvDriftReport {
  success: boolean;
  homeRoot: string;
  canonicalUrl: string;
  agents: BotEnvDriftEntry[];
  summary: {
    total: number;
    healthy: number;
    drifted: number;
    missing: number;
  };
  checkedAt: string;
  repairedAgents?: string[];
  repairedCount?: number;
  message?: string;
}

export interface BackendParityStatus {
  success: boolean;
  backend: string;
  fastApiStatus: 'online' | 'offline' | 'unconfigured';
  fastApiConfigured?: boolean;
  latencyMs?: number | null;
  canonicalRouteCount: number;
  fastApiRouteCount?: number | null;
  matchedCount: number;
  missingInFastApi: string[];
  inParity: boolean;
  fastApiError?: string | null;
  checkedAt: string;
}

export async function fetchBotEnvDrift(): Promise<BotEnvDriftReport> {
  const res = await apiFetch('/api/env-files/drift', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Drift check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as BotEnvDriftReport;
}

export async function repairBotEnvDrift(): Promise<BotEnvDriftReport> {
  const res = await apiFetch('/api/env-files/drift/repair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`Drift repair failed (HTTP ${res.status})`);
  }
  return (await res.json()) as BotEnvDriftReport;
}

export async function fetchBackendParityStatus(): Promise<BackendParityStatus> {
  const res = await apiFetch('/api/parity/status', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Parity check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as BackendParityStatus;
}
