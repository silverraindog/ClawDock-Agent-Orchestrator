import type { AgentId, StorageConfig } from '../../types';
import { getApiAuthHeaders } from './core';

export interface MemoryBackendDefinition {
  label: string;
  defaultUrl: string;
  defaultPathPrefix: string;
  requiresUrl: boolean;
}

export interface MemoryBackendAgentState {
  storage?: Partial<StorageConfig>;
  memoryBackend?: string;
  vectorDbUrl?: string;
  dbPath?: string;
  [key: string]: unknown;
}

export interface MemoryBackendEverosInfo {
  serverUrl: string;
  storagePath?: string;
  storageEngine?: string;
  autoConfigured?: boolean;
}

export interface MemoryBackendOverviewResponse {
  success: boolean;
  agents: Record<string, MemoryBackendAgentState>;
  backends?: Record<string, MemoryBackendDefinition>;
  everos?: MemoryBackendEverosInfo;
  error?: string;
}

export interface MemoryBackendSaveResponse {
  success: boolean;
  agentId: string;
  applyToAll?: boolean;
  envSynced?: boolean;
  storage?: Partial<StorageConfig>;
  agents?: Record<string, MemoryBackendAgentState>;
  message?: string;
  error?: string;
}

export interface MemoryBackendTestResponse {
  success: boolean;
  reachable: boolean;
  pathWritable: boolean;
  pathStatus?: 'writable' | 'permission_denied' | 'container_managed';
  latencyMs?: number;
  checkedAt?: string;
  embeddingCacheSizeMb?: number;
  backend?: string;
  target?: string;
  probedUrl?: string;
  httpStatus?: number | null;
  errorDetail?: string;
  message?: string;
  error?: string;
}

export interface AutoConfigureEverosResponse {
  success: boolean;
  serverUrl?: string;
  envSynced?: boolean;
  agents?: Record<string, MemoryBackendAgentState>;
  everos?: MemoryBackendEverosInfo;
  probe?: {
    reachable: boolean;
    httpStatus?: number | null;
    target?: string;
    probedUrl?: string;
    errorDetail?: string | null;
    latencyMs?: number;
    checkedAt?: string;
  };
  message?: string;
  error?: string;
}

export async function fetchMemoryBackendState(): Promise<MemoryBackendOverviewResponse | null> {
  try {
    const res = await fetch('/api/memory-backend', { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function autoConfigureEverosMemory(
  options?: { agentId?: AgentId; serverUrl?: string }
): Promise<AutoConfigureEverosResponse> {
  try {
    const res = await fetch('/api/memory-backend/auto-configure-everos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify(options || {}),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      serverUrl: data?.serverUrl,
      envSynced: Boolean(data?.envSynced),
      agents: data?.agents,
      everos: data?.everos,
      probe: data?.probe,
      message: data?.message,
      error: data?.error || data?.detail || (!res.ok ? `Auto-configure failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to auto-configure bundled EverOS.',
    };
  }
}

export async function saveMemoryBackendConfig(
  agentId: AgentId,
  storage: Partial<StorageConfig>,
  applyToAll: boolean = false
): Promise<MemoryBackendSaveResponse> {
  try {
    const res = await fetch(`/api/memory-backend/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ storage, applyToAll }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      applyToAll,
      envSynced: Boolean(data?.envSynced),
      storage: data?.storage,
      agents: data?.agents,
      message: data?.message,
      error: data?.error || data?.detail || (!res.ok ? `Save failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      agentId,
      error: err instanceof Error ? err.message : 'Failed to save memory backend configuration.',
    };
  }
}

export async function testMemoryBackendConnection(
  agentId: AgentId,
  storage: Partial<StorageConfig>
): Promise<MemoryBackendTestResponse> {
  try {
    const res = await fetch(`/api/memory-backend/${encodeURIComponent(agentId)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...getApiAuthHeaders() },
      body: JSON.stringify({ storage }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      reachable: Boolean(data?.reachable),
      pathWritable: Boolean(data?.pathWritable),
      pathStatus: data?.pathStatus,
      latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : undefined,
      checkedAt: typeof data?.checkedAt === 'string' ? data.checkedAt : undefined,
      embeddingCacheSizeMb: typeof data?.embeddingCacheSizeMb === 'number' ? data.embeddingCacheSizeMb : undefined,
      backend: data?.backend,
      target: data?.target,
      probedUrl: typeof data?.probedUrl === 'string' ? data.probedUrl : undefined,
      httpStatus: data?.httpStatus,
      errorDetail: typeof data?.errorDetail === 'string' ? data.errorDetail : undefined,
      message: data?.message,
      error: data?.error || data?.detail || (!res.ok ? `Connection test failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: unknown) {
    return {
      success: false,
      reachable: false,
      pathWritable: false,
      error: err instanceof Error ? err.message : 'Failed to test memory backend.',
    };
  }
}

