import {
  AgentId,
  AgentFullConfig,
  AgentInstalledSkill,
  SkillItem,
  DockerSystemInfo,
  LLMHealthReport,
  ModelPresetSnapshot,
  SystemUpdateItem,
  LastKnownGoodConfigSnapshot
} from '../types';
import { MODEL_OPTIONS } from '../data/defaults';
import { DEFAULT_AGENT_INSTALLED_SKILLS } from '../data/agentDefaultSkills';
import { INITIAL_PRESETS } from '../data/presetsData';
import { INITIAL_UPDATES } from '../data/updatesData';
import { sanitizeConfigString } from './configParser';

export { sanitizeConfigString };

const PERSISTENCE_KEY = 'clawdock_persistence_v2';
const AGENT_STATES_KEY = 'clawdock_agent_states_v2';
const UPDATES_KEY = 'clawdock_updates_v2';
const PRESETS_KEY = 'clawdock_presets_v2';

export interface ModelOptionItem {
  value: string;
  label: string;
  tag?: string;
  memoryUsage?: string;
  contextWindow?: number;
}

export const DEFAULT_PROVIDER_MODELS: Record<string, ModelOptionItem[]> = {
  openai: MODEL_OPTIONS.openai || [],
  anthropic: MODEL_OPTIONS.anthropic || [],
  gemini: MODEL_OPTIONS.gemini || [],
  deepseek: MODEL_OPTIONS.deepseek || [],
  groq: MODEL_OPTIONS.groq || [],
  mistral: MODEL_OPTIONS.mistral || [],
  ollama: MODEL_OPTIONS.ollama || [],
  openrouter: MODEL_OPTIONS.openrouter || [],
  custom: [
    ...(MODEL_OPTIONS.ollama || []).slice(0, 6),
    ...(MODEL_OPTIONS.custom || [])
  ]
};

export const DEFAULT_LOCAL_MODELS: ModelOptionItem[] = DEFAULT_PROVIDER_MODELS.ollama;
export const DEFAULT_GENERIC_MODELS: ModelOptionItem[] = [
  ...DEFAULT_PROVIDER_MODELS.openai,
  ...DEFAULT_PROVIDER_MODELS.anthropic,
  ...DEFAULT_PROVIDER_MODELS.deepseek
];

export interface AgentExecResult {
  success: boolean;
  agentId: AgentId | string;
  command: string;
  container?: string;
  output: string;
  error?: string;
  exitCode?: number;
  timestamp: string;
  isSimulated?: boolean;
}

export interface ApiHealthStatus {
  status: 'healthy' | 'unhealthy' | 'checking';
  latencyMs: number | null;
  statusCode: number | null;
  uptime: number | null;
  timestamp?: string;
  errorMessage?: string;
}

let lastKnownHealth: ApiHealthStatus = {
  status: 'checking',
  latencyMs: null,
  statusCode: null,
  uptime: null,
  timestamp: new Date().toISOString()
};

export function getLastKnownApiHealth(): ApiHealthStatus {
  return lastKnownHealth;
}

let inFlightHealthProbe: Promise<ApiHealthStatus> | null = null;
let consecutiveHealthFailures = 0;

function formatHealthProbeError(err: any, timedOut: boolean, timeoutMs: number): string {
  if (timedOut || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    return `Health check timed out (${secs}s)`;
  }
  const msg = typeof err?.message === 'string' ? err.message.trim() : '';
  if (!msg || /aborted without reason/i.test(msg)) {
    return 'Health check timed out';
  }
  return msg;
}

export async function probeApiHealth(options?: {
  manual?: boolean;
  timeoutMs?: number;
}): Promise<ApiHealthStatus> {
  if (inFlightHealthProbe && !options?.manual) {
    return inFlightHealthProbe;
  }

  const manual = Boolean(options?.manual);
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? 8000);

  const run = (async (): Promise<ApiHealthStatus> => {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const res = await fetch('/api/health?ping=1', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });

      const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const latencyMs = Math.max(1, Math.round(end - start));

      if (!res.ok) {
        consecutiveHealthFailures += 1;
        if (manual || lastKnownHealth.status !== 'healthy' || consecutiveHealthFailures >= 2) {
          lastKnownHealth = {
            status: 'unhealthy',
            latencyMs,
            statusCode: res.status,
            uptime: null,
            timestamp: new Date().toISOString(),
            errorMessage: `HTTP ${res.status} ${res.statusText}`
          };
        }
      } else {
        const data = await res.json().catch(() => ({}));
        const ok = data?.status === 'ok' || res.ok;
        consecutiveHealthFailures = ok ? 0 : consecutiveHealthFailures + 1;
        lastKnownHealth = {
          status: ok ? 'healthy' : 'unhealthy',
          latencyMs,
          statusCode: res.status,
          uptime: typeof data?.uptime === 'number' ? data.uptime : null,
          timestamp: data?.timestamp || new Date().toISOString()
        };
      }
    } catch (err: any) {
      consecutiveHealthFailures += 1;
      if (manual || lastKnownHealth.status !== 'healthy' || consecutiveHealthFailures >= 2) {
        lastKnownHealth = {
          status: 'unhealthy',
          latencyMs: null,
          statusCode: 0,
          uptime: null,
          timestamp: new Date().toISOString(),
          errorMessage: formatHealthProbeError(err, timedOut, timeoutMs)
        };
      }
    } finally {
      clearTimeout(timer);
    }

    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('clawdock:api-health', { detail: lastKnownHealth }));
    }
    return lastKnownHealth;
  })();

  inFlightHealthProbe = run;
  try {
    return await run;
  } finally {
    if (inFlightHealthProbe === run) {
      inFlightHealthProbe = null;
    }
  }
}

export function logApiFailure(details: {
  endpoint: string;
  status?: number;
  context?: string;
  fallbackAction?: string;
  error?: any;
}): void {
  console.warn(
    `[ClawDock API] ${details.endpoint} (${details.status || 'network'}) in ${details.context || 'unknown'}: ${details.fallbackAction || ''}`,
    details.error?.message || details.error || ''
  );
}

// ==========================================
// Local Storage Persistence Helpers
// ==========================================

function safeStorageGet<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeStorageSet(key: string, value: any): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function getLocalPersistence(): Record<string, any> {
  return safeStorageGet<Record<string, any>>(PERSISTENCE_KEY, {});
}

export function saveLocalPersistence(key: string, value: any): void {
  const current = getLocalPersistence();
  current[key] = value;
  safeStorageSet(PERSISTENCE_KEY, current);
}

export function getLocalAgentStates(): Record<string, any> {
  return safeStorageGet<Record<string, any>>(AGENT_STATES_KEY, {});
}

export function saveLocalAgentStates(states: Record<string, any>): void {
  safeStorageSet(AGENT_STATES_KEY, states);
}

export function getLocalUpdates(): SystemUpdateItem[] {
  const saved = safeStorageGet<SystemUpdateItem[] | null>(UPDATES_KEY, null);
  return Array.isArray(saved) && saved.length > 0 ? saved : INITIAL_UPDATES;
}

export function saveLocalUpdates(updates: SystemUpdateItem[]): void {
  safeStorageSet(UPDATES_KEY, updates);
}

export function getLocalPresets(): ModelPresetSnapshot[] {
  const saved = safeStorageGet<ModelPresetSnapshot[] | null>(PRESETS_KEY, null);
  if (Array.isArray(saved) && saved.length > 0) return saved;
  const p = getLocalPersistence();
  if (Array.isArray(p.presets) && p.presets.length > 0) return p.presets;
  return INITIAL_PRESETS;
}

export function saveLocalPresets(presets: ModelPresetSnapshot[]): void {
  safeStorageSet(PRESETS_KEY, presets);
  saveLocalPersistence('presets', presets);
}

export function getLocalLastKnownGoodConfigs(): Record<AgentId, LastKnownGoodConfigSnapshot> {
  const p = getLocalPersistence();
  return (p.lastKnownGoodConfigs || {}) as Record<AgentId, LastKnownGoodConfigSnapshot>;
}

export function saveLocalLastKnownGoodConfig(snapshot: LastKnownGoodConfigSnapshot): void {
  const p = getLocalPersistence();
  const lkgc = p.lastKnownGoodConfigs || {};
  lkgc[snapshot.agentId] = snapshot;
  p.lastKnownGoodConfigs = lkgc;
  safeStorageSet(PERSISTENCE_KEY, p);
}

export function getLocalCheckpointHistory(): Record<string, LastKnownGoodConfigSnapshot[]> {
  const p = getLocalPersistence();
  return (p.checkpointHistory || {}) as Record<string, LastKnownGoodConfigSnapshot[]>;
}

export function deleteLocalCheckpointSnapshot(agentId: AgentId, checkpointId: string): void {
  const p = getLocalPersistence();
  const history = p.checkpointHistory || {};
  const list: LastKnownGoodConfigSnapshot[] = Array.isArray(history[agentId]) ? history[agentId] : [];
  history[agentId] = list.filter(s => s.id !== checkpointId);
  p.checkpointHistory = history;
  if (p.lastKnownGoodConfigs?.[agentId]?.id === checkpointId) {
    if (history[agentId][0]) {
      p.lastKnownGoodConfigs[agentId] = history[agentId][0];
    } else {
      delete p.lastKnownGoodConfigs[agentId];
    }
  }
  safeStorageSet(PERSISTENCE_KEY, p);
}

// ==========================================
// Backend API Operations
// ==========================================

export async function fetchRuntimeAgentStates(): Promise<Record<string, any>> {
  try {
    const res = await fetch('/api/state', { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const data = await res.json();
    return data?.agentStates || {};
  } catch {
    return {};
  }
}

export async function fetchAllAgentConfigs(): Promise<Record<string, AgentFullConfig>> {
  try {
    const res = await fetch('/api/agents/all/configs', { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const data = await res.json();
    const rawConfigs = data?.configs || {};
    const result: Record<string, AgentFullConfig> = {};
    for (const [id, entry] of Object.entries<any>(rawConfigs)) {
      if (entry?.configSchema) {
        result[id] = entry.configSchema as AgentFullConfig;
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
      headers: { Accept: 'application/json' }
    });
    const data = await res.json();
    return data;
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to fetch live agent config' };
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, nativeContent, restartContainer })
    });
    const data = await res.json();
    return data;
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save configuration' };
  }
}

export async function commitState(
  agentId: AgentId,
  config: AgentFullConfig,
  meta: Record<string, any> = {},
  options?: { method?: 'POST' | 'PUT' }
): Promise<{ success: boolean; error?: string; data?: any }> {
  const httpMethod = options?.method || 'POST';
  console.group(`%c[Persistence Commit] HTTP ${httpMethod} /api/persistence/commit`, 'color: #3b82f6; font-weight: bold;');
  console.log(`[Persistence Commit] Target Agent: "${agentId}"`);
  console.log(`[Persistence Commit] HTTP Method: ${httpMethod}`);
  console.log('[Persistence Commit] Meta Context:', meta);
  console.groupEnd();

  try {
    const res = await fetch('/api/persistence/commit', {
      method: httpMethod,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId,
        config,
        meta,
        timestamp: new Date().toISOString()
      })
    });
    const data = await res.json();
    console.log(`[Persistence Commit] Response (${res.status} ${res.statusText}) for HTTP ${httpMethod}:`, data);
    return { success: Boolean(res.ok && data?.success !== false), data, error: data?.error };
  } catch (err: any) {
    console.error(`[Persistence Commit] Failed HTTP ${httpMethod} request:`, err);
    return { success: false, error: err?.message || 'Commit state network failure' };
  }
}

export async function restartAgentContainer(
  agentId: AgentId
): Promise<{
  success: boolean;
  containerId?: string;
  containerName?: string;
  action?: string;
  containerRestarted?: boolean;
  simulated?: boolean;
  message?: string;
  error?: string;
}> {
  const res = await fetch(`/api/agents/${agentId}/restart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  return res.json();
}

export async function restartAllAgentContainers(): Promise<{
  success: boolean;
  error?: string;
  results?: Array<{ agentId: AgentId; success: boolean; status?: string; error?: string }>;
}> {
  const res = await fetch('/api/containers/restart-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail || data?.error || `Restart request failed (HTTP ${res.status})`);
  if (typeof data?.success !== 'boolean') throw new Error('Invalid restart response from the server.');
  return data;
}

export async function fetchSystemUpdates(): Promise<SystemUpdateItem[]> {
  try {
    const res = await fetch('/api/updates', { headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.updates)) return data.updates;
    return [];
  } catch {
    return [];
  }
}

export async function fetchDockerSystemStatus(): Promise<DockerSystemInfo | null> {
  try {
    const res = await fetch('/api/docker/status', { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    return data as DockerSystemInfo;
  } catch {
    return null;
  }
}

export async function executeAgentCommand(
  agentId: AgentId,
  command: string
): Promise<AgentExecResult> {
  const res = await fetch(`/api/agents/${agentId}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command })
  });
  const data = await res.json();
  return {
    success: Boolean(data?.success),
    agentId: data?.agentId || agentId,
    command: data?.command || command,
    container: data?.container,
    output: data?.output || '',
    error: data?.error,
    exitCode: data?.exitCode,
    timestamp: data?.timestamp || new Date().toISOString(),
    isSimulated: data?.isSimulated
  };
}

export async function fetchPresets(): Promise<ModelPresetSnapshot[]> {
  try {
    const res = await fetch('/api/presets', { headers: { Accept: 'application/json' } });
    if (!res.ok) return getLocalPresets();
    const data = await res.json();
    if (Array.isArray(data?.presets) && data.presets.length > 0) {
      saveLocalPresets(data.presets);
      return data.presets;
    }
    return getLocalPresets();
  } catch {
    return getLocalPresets();
  }
}

export async function persistPresetsToBackend(presets: ModelPresetSnapshot[]): Promise<boolean> {
  saveLocalPresets(presets);
  try {
    const res = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets })
    });
    return res.ok;
  } catch {
    return false;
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

export async function fetchProxyModels(
  baseUrl?: string,
  provider?: string,
  apiKey?: string,
  agentId?: string
): Promise<{
  success: boolean;
  models: ModelOptionItem[];
  rawModelNames: string[];
  isLiveProbed?: boolean;
  error?: string;
}> {
  const cleanProvider = (provider || 'ollama').toLowerCase();
  const fallback = DEFAULT_PROVIDER_MODELS[cleanProvider] || DEFAULT_LOCAL_MODELS;
  try {
    const res = await fetch('/api/proxy/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl, provider: cleanProvider, apiKey, agentId })
    });
    if (!res.ok) {
      return {
        success: false,
        models: fallback,
        rawModelNames: fallback.map(m => m.value),
        isLiveProbed: false,
        error: `HTTP ${res.status}`
      };
    }
    const data = await res.json();
    const modelsList: ModelOptionItem[] = Array.isArray(data?.models) && data.models.length > 0
      ? data.models.map((m: any) =>
          typeof m === 'string'
            ? { value: m, label: m }
            : { value: m.value || m.id || '', label: m.label || m.name || m.value || '', tag: m.tag, memoryUsage: m.memoryUsage, contextWindow: m.contextWindow }
        )
      : fallback;
    return {
      success: Boolean(data?.success ?? true),
      models: modelsList,
      rawModelNames: modelsList.map(m => m.value).filter(Boolean),
      isLiveProbed: Boolean(data?.isLiveProbed)
    };
  } catch (err: any) {
    return {
      success: false,
      models: fallback,
      rawModelNames: fallback.map(m => m.value),
      isLiveProbed: false,
      error: err?.message
    };
  }
}

export async function testLLMConnection(
  provider: string,
  apiKey?: string,
  baseUrl?: string
): Promise<{ success: boolean; message?: string; error?: string; errorType?: string }> {
  try {
    const res = await fetch('/api/test-conn-v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey, baseUrl })
    });
    const data = await res.json();
    return {
      success: Boolean(data?.success),
      message: data?.message,
      error: data?.error || (data?.success ? undefined : data?.message),
      errorType: data?.errorType
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Connection test failed' };
  }
}

/**
 * Synchronize skills and MCP server registry from /api/openclaw/skills-sync.
 */
export async function fetchOpenClawSkillsSync(): Promise<{
  success: boolean;
  skills: any[];
  mcpServers: any[];
  isFallback: boolean;
  statusMessage: string;
}> {
  const candidateEndpoints = [
    '/api/openclaw/skills-sync',
    '/api/openclaw/skills',
    '/api/agents/openclaw/skills'
  ];

  for (const endpoint of candidateEndpoints) {
    try {
      const result = await fetch(endpoint, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
      });

      if (result.ok) {
        const data = await result.json();
        if (data && data.success) {
          return {
            success: true,
            skills: Array.isArray(data.skills) ? data.skills : [],
            mcpServers: Array.isArray(data.mcpServers) ? data.mcpServers : [],
            isFallback: false,
            statusMessage: 'Synchronized with OpenClaw VPS registry.'
          };
        }
      }
    } catch {
      // Try next endpoint
    }
  }

  return {
    success: false,
    skills: [],
    mcpServers: [],
    isFallback: true,
    statusMessage: 'Failed to synchronize skills registry. Retrying later.'
  };
}

/**
 * Fetch official MCP catalog from the registry.
 */
export async function fetchOfficialMcpCatalog(): Promise<{
  success: boolean;
  models: any[];
  servers: any[];
  mcpServers: any[];
  isFallback: boolean;
  statusMessage: string;
}> {
  try {
    const result = await fetch('/api/mcp/official-catalog', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    });

    if (result.ok) {
      const data = await result.json();
      const serversList = Array.isArray(data?.servers)
        ? data.servers
        : Array.isArray(data?.mcpServers)
        ? data.mcpServers
        : [];
      return {
        success: true,
        models: Array.isArray(data?.models) ? data.models : [],
        servers: serversList,
        mcpServers: serversList,
        isFallback: false,
        statusMessage: 'Official MCP catalog synchronized.'
      };
    }
  } catch {
    // Fallback below
  }

  return {
    success: false,
    models: [],
    servers: [],
    mcpServers: [],
    isFallback: true,
    statusMessage: 'Failed to fetch official MCP catalog.'
  };
}

/**
 * Validates persistence schema and returns mismatches.
 */
export function validatePersistenceSchema(config: any): {
  isValid: boolean;
  mismatches: string[];
  validatedConfigs?: any;
} {
  const mismatches: string[] = [];

  if (!config || typeof config !== 'object') {
    return { isValid: false, mismatches: ['Invalid configuration object'] };
  }

  if (!config.configs) {
    return { isValid: false, mismatches: ['Missing configs object'] };
  }

  const validatedConfigs = config.configs as any;

  for (const [agentId, agentConfig] of Object.entries<any>(validatedConfigs)) {
    if (!agentConfig || typeof agentConfig !== 'object') {
      mismatches.push(`Agent '${agentId}' has invalid configuration`);
      continue;
    }

    const model = agentConfig.model;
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
    validatedConfigs: config
  };
}

/**
 * Fetch LLM health status from backend monitoring endpoints.
 */
export async function fetchLLMHealth(forceRefresh: boolean = false): Promise<LLMHealthReport> {
  const qs = forceRefresh ? '?refresh=true' : '';
  const result = await fetch(`/api/llm-health${qs}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' }
  });
  if (!result.ok) throw new Error(`LLM health request failed (HTTP ${result.status}).`);
  const data = await result.json();
  if (data?.available === false) throw new Error(data.message || 'LLM provider health monitoring is unavailable.');
  if (!data || !['healthy', 'degraded', 'critical'].includes(data.status) || !Array.isArray(data.providers)) {
    throw new Error('LLM health returned an invalid report.');
  }
  return data as LLMHealthReport;
}

/**
 * Validate a model against the official catalog asynchronously.
 */
export async function validateModelAgainstCatalog(
  model: any
): Promise<{ valid: boolean; message?: string }> {
  if (!model || typeof model !== 'object') {
    return { valid: false, message: 'Invalid model object' };
  }

  try {
    const res = await fetchOfficialMcpCatalog();
    const catalog = res.models || [];
    if (catalog.length === 0) {
      return { valid: true, message: 'Catalog unavailable; skipped validation.' };
    }
    const modelId = (model.id || model.value || model.model) as string;
    const isValid = catalog.some((cat: any) => (cat.id || cat.value) === modelId);
    return {
      valid: isValid,
      message: isValid ? 'Model is in the official catalog' : 'Model not found in catalog'
    };
  } catch {
    return { valid: true, message: 'Catalog check skipped' };
  }
}

export interface AgentInstalledSkillsSummary {
  totalInstalled: number;
  updatesAvailable: number;
  upToDateCount: number;
}

export interface AgentInstalledSkillsResponse {
  success: boolean;
  agentId: AgentId;
  source: string;
  skills: AgentInstalledSkill[];
  summary: AgentInstalledSkillsSummary;
  lastSyncedAt: string;
  error?: string;
}

export interface AgentSkillMutationResponse {
  success: boolean;
  agentId: AgentId;
  skill?: AgentInstalledSkill;
  skills?: AgentInstalledSkill[];
  summary?: AgentInstalledSkillsSummary;
  upgradedCount?: number;
  removedSkillId?: string;
  logLines?: string[];
  message?: string;
  error?: string;
}

function summarizeSkillsList(skills: AgentInstalledSkill[]): AgentInstalledSkillsSummary {
  const updatesAvailable = skills.filter(s => s.updateAvailable).length;
  return {
    totalInstalled: skills.length,
    updatesAvailable,
    upToDateCount: Math.max(0, skills.length - updatesAvailable),
  };
}

export async function fetchAgentInstalledSkills(agentId: AgentId): Promise<AgentInstalledSkillsResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/installed-skills`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && Array.isArray(data.skills)) {
      return {
        success: true,
        agentId,
        source: data.source || 'agent_registry_store',
        skills: data.skills as AgentInstalledSkill[],
        summary: data.summary || summarizeSkillsList(data.skills),
        lastSyncedAt: data.lastSyncedAt || new Date().toISOString(),
      };
    }
    const fallback = DEFAULT_AGENT_INSTALLED_SKILLS[agentId] || [];
    return {
      success: false,
      agentId,
      source: 'local_fallback',
      skills: fallback,
      summary: summarizeSkillsList(fallback),
      lastSyncedAt: new Date().toISOString(),
      error: data?.error || `HTTP ${res.status}`,
    };
  } catch (err: any) {
    const fallback = DEFAULT_AGENT_INSTALLED_SKILLS[agentId] || [];
    return {
      success: false,
      agentId,
      source: 'local_fallback',
      skills: fallback,
      summary: summarizeSkillsList(fallback),
      lastSyncedAt: new Date().toISOString(),
      error: err?.message || 'Failed to fetch agent installed skills',
    };
  }
}

export async function upgradeAgentSkill(
  agentId: AgentId,
  skillId: string,
  targetVersion?: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}/upgrade`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targetVersion ? { targetVersion } : {}),
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Upgrade failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Skill upgrade request failed',
    };
  }
}

export async function reinstallAgentSkill(
  agentId: AgentId,
  skillId: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}/reinstall`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Reinstall failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Skill reinstall request failed',
    };
  }
}

export async function upgradeAllAgentSkills(agentId: AgentId): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/upgrade-all`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      upgradedCount: typeof data?.upgradedCount === 'number' ? data.upgradedCount : 0,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      logLines: Array.isArray(data?.logLines) ? data.logLines : undefined,
      message: data?.message,
      error: data?.error || (!res.ok ? `Batch upgrade failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Batch skill upgrade request failed',
    };
  }
}

export async function installSkillForAgent(
  agentId: AgentId,
  skill: Partial<SkillItem> & { id: string }
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skill.id)}/install`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: skill.name,
          category: skill.category,
          description: skill.description,
          version: skill.version,
          author: skill.author,
          builtIn: skill.builtIn,
          requiresDocker: skill.requiresDocker,
          skillMdContent: skill.skillMdContent,
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      skill: data?.skill,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      message: data?.message,
      error: data?.error || (!res.ok ? `Install failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Install skill request failed',
    };
  }
}

export async function uninstallSkillForAgent(
  agentId: AgentId,
  skillId: string
): Promise<AgentSkillMutationResponse> {
  try {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/installed-skills/${encodeURIComponent(skillId)}`,
      {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      removedSkillId: data?.removedSkillId || skillId,
      skills: Array.isArray(data?.skills) ? data.skills : undefined,
      summary: data?.summary,
      message: data?.message,
      error: data?.error || (!res.ok ? `Uninstall failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      removedSkillId: undefined,
      skills: undefined,
      error: err?.message || 'Uninstall skill request failed',
    };
  }
}

export interface MemoryBackendDefinition {
  label: string;
  defaultUrl: string;
  defaultPathPrefix: string;
  requiresUrl: boolean;
}

export interface MemoryBackendEverosInfo {
  serverUrl: string;
  storagePath?: string;
  storageEngine?: string;
  autoConfigured?: boolean;
}

export interface MemoryBackendOverviewResponse {
  success: boolean;
  agents: Record<string, any>;
  backends?: Record<string, MemoryBackendDefinition>;
  everos?: MemoryBackendEverosInfo;
  error?: string;
}

export interface MemoryBackendSaveResponse {
  success: boolean;
  agentId: string;
  applyToAll?: boolean;
  envSynced?: boolean;
  storage?: any;
  agents?: Record<string, any>;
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
  agents?: Record<string, any>;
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
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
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
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to auto-configure bundled EverOS.',
    };
  }
}

export async function saveMemoryBackendConfig(
  agentId: AgentId,
  storage: any,
  applyToAll: boolean = false
): Promise<MemoryBackendSaveResponse> {
  try {
    const res = await fetch(`/api/memory-backend/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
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
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Failed to save memory backend configuration.',
    };
  }
}

export async function testMemoryBackendConnection(
  agentId: AgentId,
  storage: any
): Promise<MemoryBackendTestResponse> {
  try {
    const res = await fetch(`/api/memory-backend/${encodeURIComponent(agentId)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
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
  } catch (err: any) {
    return {
      success: false,
      reachable: false,
      pathWritable: false,
      error: err?.message || 'Failed to test memory backend.',
    };
  }
}

export interface DiscordGatewayStatusResponse {
  success: boolean;
  agentId: string;
  webhookConfigured: boolean;
  botEnabled: boolean;
  botTokenPresent: boolean;
  tokenSource: 'supplied' | 'env' | 'persistence' | 'none';
  configHasDiscordChannel: boolean;
  runtimeTokenResolved?: boolean;
  runtimeTokenMatchesEnv?: boolean;
  activeDiscordAlias?: string | null;
  tokenReferenceInConfig?: string;
  ready: boolean;
  issues: string[];
  error?: string;
}

export interface DiscordBotTestResponse {
  success: boolean;
  agentId: string;
  botId?: string | null;
  botUsername?: string;
  guildCount?: number | null;
  gatewayVerified?: boolean;
  liveConfigSynced?: boolean;
  tokenSavedToEnv?: boolean;
  message?: string;
  error?: string;
}

export async function fetchDiscordGatewayStatus(
  agentId: AgentId
): Promise<DiscordGatewayStatusResponse | null> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/status`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function testDiscordBotToken(
  agentId: AgentId,
  botToken?: string
): Promise<DiscordBotTestResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/test-bot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ botToken: botToken || '' }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      botId: data?.botId,
      botUsername: data?.botUsername,
      guildCount: data?.guildCount ?? null,
      gatewayVerified: typeof data?.gatewayVerified === 'boolean' ? data.gatewayVerified : undefined,
      liveConfigSynced: typeof data?.liveConfigSynced === 'boolean' ? data.liveConfigSynced : undefined,
      tokenSavedToEnv: Boolean(data?.tokenSavedToEnv),
      message: data?.message,
      error: data?.error || data?.detail || (!res.ok ? `Bot verification failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      error: err?.message || 'Failed to verify Discord Bot Token.',
    };
  }
}

export type DiscordWebhookLivenessState =
  | 'live'
  | 'checking'
  | 'unauthorized'
  | 'degraded'
  | 'invalid'
  | 'unreachable'
  | 'unconfigured';

export interface DiscordWebhookHandshakeResponse {
  success: boolean;
  agentId: string;
  configured: boolean;
  live: boolean;
  state: DiscordWebhookLivenessState;
  source: 'supplied' | 'env' | 'persistence' | 'none';
  maskedTarget: string | null;
  webhookId: string | null;
  webhookName: string | null;
  channelId: string | null;
  guildId: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  checkedAt: string;
  message?: string;
  error?: string;
}

export async function checkDiscordWebhookHandshake(
  agentId: AgentId,
  webhookUrl?: string,
  signal?: AbortSignal
): Promise<DiscordWebhookHandshakeResponse> {
  const checkedAt = new Date().toISOString();
  try {
    const trimmed = (webhookUrl || '').trim();
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/discord/webhook-health`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ webhookUrl: trimmed }),
        signal,
      }
    );
    const data = await res.json().catch(() => ({}));
    const validStates: DiscordWebhookLivenessState[] = [
      'live',
      'checking',
      'unauthorized',
      'degraded',
      'invalid',
      'unreachable',
      'unconfigured',
    ];
    const resolvedState: DiscordWebhookLivenessState = validStates.includes(data?.state)
      ? data.state
      : res.status === 400
      ? 'invalid'
      : res.ok && data?.live
      ? 'live'
      : 'unreachable';

    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      configured: Boolean(data?.configured),
      live: Boolean(res.ok && data?.live),
      state: resolvedState,
      source:
        data?.source === 'supplied' ||
        data?.source === 'env' ||
        data?.source === 'persistence'
          ? data.source
          : 'none',
      maskedTarget: typeof data?.maskedTarget === 'string' ? data.maskedTarget : null,
      webhookId: typeof data?.webhookId === 'string' ? data.webhookId : null,
      webhookName: typeof data?.webhookName === 'string' ? data.webhookName : null,
      channelId: typeof data?.channelId === 'string' ? data.channelId : null,
      guildId: typeof data?.guildId === 'string' ? data.guildId : null,
      httpStatus: typeof data?.httpStatus === 'number' ? data.httpStatus : null,
      latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : null,
      checkedAt: typeof data?.checkedAt === 'string' ? data.checkedAt : checkedAt,
      message: typeof data?.message === 'string' ? data.message : undefined,
      error:
        typeof data?.error === 'string'
          ? data.error
          : typeof data?.detail === 'string'
          ? data.detail
          : !res.ok
          ? `Webhook handshake failed (HTTP ${res.status}).`
          : undefined,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    return {
      success: false,
      agentId,
      configured: Boolean((webhookUrl || '').trim()),
      live: false,
      state: 'unreachable',
      source: 'none',
      maskedTarget: null,
      webhookId: null,
      webhookName: null,
      channelId: null,
      guildId: null,
      httpStatus: null,
      latencyMs: null,
      checkedAt,
      message: 'Could not reach the backend webhook handshake endpoint.',
      error: 'Could not reach the backend webhook handshake endpoint.',
    };
  }
}

export interface DiscordSyncEnvResponse {
  success: boolean;
  agentId: string;
  syncedKeys: string[];
  envFiles: string[];
  error?: string;
}

export async function syncAgentDiscordEnvVars(
  agentId: AgentId,
  discord: {
    enabled?: boolean;
    botToken?: string;
    webhookUrl?: string;
    guildIds?: string;
    allowedUsers?: string;
    clientId?: string;
    requireMention?: boolean;
  }
): Promise<DiscordSyncEnvResponse> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/discord/sync-env`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(discord),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data?.success),
      agentId,
      syncedKeys: Array.isArray(data?.syncedKeys) ? data.syncedKeys : [],
      envFiles: Array.isArray(data?.envFiles) ? data.envFiles : [],
      error: data?.error || data?.detail || (!res.ok ? `Sync failed (HTTP ${res.status})` : undefined),
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      syncedKeys: [],
      envFiles: [],
      error: err?.message || 'Failed to sync Discord environment variables.',
    };
  }
}
