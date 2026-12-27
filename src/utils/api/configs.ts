import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../../types';
import { getApiAuthHeaders, getLocalCheckpointHistory, getLocalLastKnownGoodConfigs, logApiFailure } from './core';

export async function fetchAllAgentConfigs(): Promise<Record<string, AgentFullConfig>> {
  try {
    const res = await fetch('/api/agents/all/configs', { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const data = await res.json();
    const rawConfigs = (data?.configs || {}) as Record<
      string,
      { configSchema?: AgentFullConfig; model?: unknown } & Partial<AgentFullConfig>
    >;
    const result: Record<string, AgentFullConfig> = {};
    for (const [id, entry] of Object.entries(rawConfigs)) {
      if (entry?.configSchema) {
        result[id] = entry.configSchema;
      } else if (entry?.model) {
        result[id] = entry as AgentFullConfig;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export async function fetchAgentLiveConfig(
  agentId: AgentId,
  formatVersion?: string
): Promise<{
  success: boolean;
  configSchema?: AgentFullConfig;
  nativeContent?: string;
  nativeFormat?: 'yaml' | 'toml' | 'json';
  nativeFileName?: string;
  source?: string;
  error?: string;
}> {
  try {
    const query = formatVersion ? `?formatVersion=${encodeURIComponent(formatVersion)}` : '';
    const res = await fetch(`/api/agents/${agentId}/config${query}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const data = await res.json();
    return data;
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to fetch live agent config',
    };
  }
}

export async function saveAgentConfigToBackend(
  agentId: AgentId,
  config: AgentFullConfig,
  nativeContent?: string,
  restartContainer: boolean = false
): Promise<{ success: boolean; message?: string; error?: string; execLogs?: string[] }> {
  try {
    const res = await fetch(`/api/agents/${agentId}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ config, nativeContent, restartContainer })
    });
    const data = await res.json();
    return data;
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to save configuration',
    };
  }
}

export async function commitState(
  agentId: AgentId,
  config: AgentFullConfig,
  meta: Record<string, unknown> = {},
  options?: { method?: 'POST' | 'PUT' }
): Promise<{ success: boolean; error?: string; data?: unknown }> {
  const httpMethod = options?.method || 'POST';

  try {
    const res = await fetch('/api/persistence/commit', {
      method: httpMethod,
      headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({
        agentId,
        config,
        meta,
        timestamp: new Date().toISOString()
      })
    });
    const data = await res.json();
    return { success: Boolean(res.ok && data?.success !== false), data, error: data?.error };
  } catch (err: unknown) {
    console.error(`[Persistence Commit] Failed HTTP ${httpMethod} request:`, err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Commit state network failure',
    };
  }
}


export async function fetchLastKnownGoodConfigs(): Promise<Record<string, LastKnownGoodConfigSnapshot>> {
  try {
    const res = await fetch('/api/persistence', { headers: { Accept: 'application/json' } });
    if (!res.ok) return getLocalLastKnownGoodConfigs();
    const payload = await res.json();
    const lkgc = payload?.data?.lastKnownGoodConfigs;
    if (lkgc && typeof lkgc === 'object') {
      return lkgc;
    }
    return getLocalLastKnownGoodConfigs();
  } catch {
    return getLocalLastKnownGoodConfigs();
  }
}

export async function fetchCheckpointHistory(): Promise<Record<string, LastKnownGoodConfigSnapshot[]>> {
  try {
    const res = await fetch('/api/persistence', { headers: { Accept: 'application/json' } });
    if (!res.ok) return getLocalCheckpointHistory();
    const payload = await res.json();
    const history = payload?.data?.checkpointHistory;
    if (history && typeof history === 'object') {
      return history;
    }
    return getLocalCheckpointHistory();
  } catch {
    return getLocalCheckpointHistory();
  }
}


export function validatePersistenceSchema(config: unknown): {
  isValid: boolean;
  mismatches: string[];
  validatedConfigs?: { configs?: Record<string, Record<string, unknown>> };
} {
  const mismatches: string[] = [];

  if (!config || typeof config !== 'object') {
    return { isValid: false, mismatches: ['Invalid configuration object'] };
  }

  const cfgObj = config as { configs?: Record<string, Record<string, unknown>> };
  if (!cfgObj.configs || typeof cfgObj.configs !== 'object') {
    return { isValid: false, mismatches: ['Missing configs object'] };
  }

  const validatedConfigs = cfgObj.configs;

  for (const [agentId, agentConfig] of Object.entries(validatedConfigs)) {
    if (!agentConfig || typeof agentConfig !== 'object') {
      mismatches.push(`Agent '${agentId}' has invalid configuration`);
      continue;
    }

    const model = agentConfig.model as { provider?: unknown; model?: unknown } | null | undefined;
    if (model === null || model === undefined) {
      agentConfig.model = { provider: '', model: '' };
      mismatches.push(`Agent '${agentId}' has missing/invalid model object`);
    } else if (!model.provider || !model.model) {
      mismatches.push(`Agent '${agentId}' is missing provider or model`);
    }
  }

  return {
    isValid: mismatches.length === 0,
    mismatches,
    validatedConfigs: cfgObj
  };
}

/**
 * Fetch LLM health status from backend monitoring endpoints.
 */
