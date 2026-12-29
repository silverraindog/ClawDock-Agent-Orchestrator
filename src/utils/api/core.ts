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
} from '../../types';
import { MODEL_OPTIONS } from '../../data/defaults';
import { DEFAULT_AGENT_INSTALLED_SKILLS } from '../../data/agentDefaultSkills';
import { INITIAL_PRESETS } from '../../data/presetsData';
import { INITIAL_UPDATES } from '../../data/updatesData';
import { sanitizeConfigString } from '../configParser';

export { sanitizeConfigString };

const PERSISTENCE_KEY = 'clawdock_persistence_v2';
const AGENT_STATES_KEY = 'clawdock_agent_states_v2';
const UPDATES_KEY = 'clawdock_updates_v2';
const PRESETS_KEY = 'clawdock_presets_v2';

let inMemoryApiToken = '';
let inMemoryOperatorToken = '';

export function setApiClientToken(token: string): void {
  inMemoryApiToken = typeof token === 'string' ? token.trim() : '';
}

export function getApiClientToken(): string {
  return inMemoryApiToken;
}

export function setOperatorSessionToken(token: string): void {
  inMemoryOperatorToken = typeof token === 'string' ? token.trim() : '';
}

export function getOperatorSessionToken(): string {
  return inMemoryOperatorToken;
}

export function getApiAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (inMemoryApiToken) headers['X-ClawDock-Token'] = inMemoryApiToken;
  if (inMemoryOperatorToken) headers.Authorization = `Bearer ${inMemoryOperatorToken}`;
  return headers;
}

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function apiFetch(input: RequestInfo | URL, init: ApiFetchOptions = {}): Promise<Response> {
  const { timeoutMs, headers: rawHeaders, signal: externalSignal, ...rest } = init;
  const authHeaders = getApiAuthHeaders();
  const mergedHeaders: Record<string, string> = {};
  if (rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, key) => {
      mergedHeaders[key] = value;
    });
  } else if (Array.isArray(rawHeaders)) {
    for (const [key, value] of rawHeaders) {
      mergedHeaders[key] = value;
    }
  } else if (rawHeaders && typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined) {
        mergedHeaders[key] = String(value);
      }
    }
  }
  const existingKeysLower = new Set(Object.keys(mergedHeaders).map((k) => k.toLowerCase()));
  for (const [key, value] of Object.entries(authHeaders)) {
    if (!existingKeysLower.has(key.toLowerCase())) {
      mergedHeaders[key] = value;
    }
  }

  if (!timeoutMs || timeoutMs <= 0) {
    return fetch(input, {
      ...rest,
      headers: mergedHeaders,
      signal: externalSignal,
    });
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    controller.abort(new DOMException(`Request timed out (${secs}s)`, 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetch(input, {
      ...rest,
      headers: mergedHeaders,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const secs = Math.max(1, Math.round(timeoutMs / 1000));
      throw new Error(`Request timed out (${secs}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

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
  simulated?: boolean;
  dryRun?: boolean;
  remediation?: string[];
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

export function getErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return fallback;
}

function formatHealthProbeError(err: unknown, timedOut: boolean, timeoutMs: number): string {
  const errName =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  if (timedOut || errName === 'AbortError' || errName === 'TimeoutError') {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    return `Health check timed out (${secs}s)`;
  }
  const msg = getErrorMessage(err, '');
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
    } catch (err: unknown) {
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
  error?: unknown;
}): void {
  const errSummary =
    details.error instanceof Error
      ? details.error.message
      : details.error !== undefined
        ? String(details.error)
        : '';
  console.warn(
    `[ClawDock API] ${details.endpoint} (${details.status || 'network'}) in ${details.context || 'unknown'}: ${details.fallbackAction || ''}`,
    errSummary
  );
}

// ==========================================
// Local Storage Persistence Helpers
// ==========================================

export interface LocalPersistenceStore {
  presets?: ModelPresetSnapshot[];
  lastKnownGoodConfigs?: Partial<Record<AgentId, LastKnownGoodConfigSnapshot>>;
  checkpointHistory?: Record<string, LastKnownGoodConfigSnapshot[]>;
  nativeFiles?: Record<string, string>;
  gateway?: {
    mode?: string;
    port?: number;
    bind?: string;
    auth?: { mode?: string; token?: string };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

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

function safeStorageSet(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function getLocalPersistence(): LocalPersistenceStore {
  return safeStorageGet<LocalPersistenceStore>(PERSISTENCE_KEY, {});
}

export function saveLocalPersistence(key: string, value: unknown): void {
  const current = getLocalPersistence();
  current[key] = value;
  safeStorageSet(PERSISTENCE_KEY, current);
}

export interface LocalAgentStateSnapshot {
  status?: import('../../types').AgentStatus;
  containerId?: string;
  containerName?: string;
  version?: string;
  dockerImage?: string;
  uptimeSeconds?: number;
  uptimeHistory?: number[];
  latencyHistory?: number[];
  uptimePct?: number;
  avgLatencyMs?: number;
}

export function getLocalAgentStates(): Record<string, LocalAgentStateSnapshot> {
  return safeStorageGet<Record<string, LocalAgentStateSnapshot>>(AGENT_STATES_KEY, {});
}

export function saveLocalAgentStates(states: Record<string, LocalAgentStateSnapshot>): void {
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

