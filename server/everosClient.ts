import crypto from 'node:crypto';
import { AgentId, AgentTaskItem, EverOSMemoryItem, EverOSMemoryType, EverOSSkillItem } from '../src/types';
import { redactSensitiveData } from './middleware';

export interface ValidatedEverosTargets {
  valid: true;
  baseUrl: string;
  origin: string;
  apiBase: string;
  healthCandidates: string[];
}

export interface InvalidEverosTargets {
  valid: false;
  error: string;
}

export type EverosTargetResolution = ValidatedEverosTargets | InvalidEverosTargets;

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

function isLinkLocalMetadataAddress(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_METADATA_HOSTS.has(lower)) return true;
  if (lower.startsWith('169.254.')) return true;
  if (lower.startsWith('fe80:')) return true;
  if (lower.startsWith('::ffff:169.254.')) return true;
  return false;
}

export function resolveEverosApiTargets(rawUrl: unknown): EverosTargetResolution {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!text) {
    return { valid: false, error: 'EverOS serverUrl cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { valid: false, error: 'EverOS serverUrl must be a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: `Unsupported EverOS URL scheme: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Embedded credentials in EverOS serverUrl are not allowed.' };
  }
  if (!parsed.hostname || isLinkLocalMetadataAddress(parsed.hostname)) {
    return { valid: false, error: 'Blocked or metadata host in EverOS serverUrl.' };
  }

  const trimmedPath = (parsed.pathname || '').replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${trimmedPath}`;
  const hasVersionSuffix = /\/api\/v[12]$/i.test(trimmedPath);
  const rootPath = hasVersionSuffix ? trimmedPath.replace(/\/api\/v[12]$/i, '') : trimmedPath;
  const rootUrl = `${parsed.origin}${rootPath}`;
  const apiBase = hasVersionSuffix ? baseUrl : `${baseUrl}/api/v2`;

  const healthCandidates = Array.from(
    new Set([
      `${rootUrl}/health`,
      `${apiBase}/health`,
      `${parsed.origin}/health`,
    ])
  );

  return {
    valid: true,
    baseUrl,
    origin: parsed.origin,
    apiBase,
    healthCandidates,
  };
}

export interface EverosRemoteCallResult {
  ok: boolean;
  status: number | null;
  url: string;
  latencyMs: number;
  data: any;
  error: string | null;
}

export interface EverosGatewayLogEntry {
  id: string;
  timestamp: string;
  method: string;
  endpointPath: string;
  targetUrl: string;
  operation: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  requestPayload: unknown;
  responsePayload: unknown;
  error: string | null;
}

export interface EverosEndpointCheckResult {
  id: string;
  label: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  url: string;
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  error: string | null;
  responsePreview: unknown;
}

export interface EverosVerificationReport {
  success: boolean;
  overallStatus: 'healthy' | 'degraded' | 'offline';
  reachable: boolean;
  serverUrl: string;
  apiBase: string;
  checkedAt: string;
  reachableCount: number;
  totalEndpoints: number;
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
  error: string | null;
  endpoints: EverosEndpointCheckResult[];
}

const MAX_GATEWAY_LOG_ENTRIES = 120;
const gatewayLogsBuffer: EverosGatewayLogEntry[] = [];
const gatewayLogListeners = new Set<(entry: EverosGatewayLogEntry) => void>();

function boundPayloadDepthAndSize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') {
    return value.length > 2000 ? `${value.slice(0, 2000)}… (${value.length} chars)` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 5) return '[Truncated nested object]';
  if (Array.isArray(value)) {
    const sliced = value.slice(0, 20).map((item) => boundPayloadDepthAndSize(item, depth + 1));
    if (value.length > 20) {
      sliced.push(`… (+${value.length - 20} more items)`);
    }
    return sliced;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, val] of entries.slice(0, 30)) {
      out[key] = boundPayloadDepthAndSize(val, depth + 1);
    }
    if (entries.length > 30) {
      out._truncatedKeys = entries.length - 30;
    }
    return out;
  }
  return String(value).slice(0, 500);
}

function sanitizeGatewayPayload(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    const redacted = redactSensitiveData(value);
    return boundPayloadDepthAndSize(redacted);
  } catch {
    return '[Unserializable payload]';
  }
}

function inferOperationName(method: string, pathname: string, explicit?: string): string {
  if (explicit) return explicit;
  if (pathname.endsWith('/health')) return 'health_probe';
  if (pathname.endsWith('/memory/get')) return 'memory_get';
  if (pathname.endsWith('/memory/add')) return 'memory_add';
  if (pathname.endsWith('/memory/search')) return 'memory_search';
  if (pathname.endsWith('/memory/delete_by_ids') || pathname.endsWith('/memory/delete')) return 'memory_delete';
  if (pathname.endsWith('/ome/trigger')) return 'ome_trigger';
  if (pathname.endsWith('/cascade/quiesce')) return 'cascade_quiesce';
  if (pathname.endsWith('/tasks')) return 'tasks_list';
  return `${method.toLowerCase()}_${pathname.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '_') || 'root'}`;
}

export function recordEverosGatewayEvent(entry: Omit<EverosGatewayLogEntry, 'id' | 'timestamp'>): EverosGatewayLogEntry {
  const sanitized: EverosGatewayLogEntry = {
    ...entry,
    id: `evg_${crypto.randomUUID().slice(0, 12)}`,
    timestamp: new Date().toISOString(),
    targetUrl: String(redactSensitiveData(entry.targetUrl)),
    requestPayload: sanitizeGatewayPayload(entry.requestPayload),
    responsePayload: sanitizeGatewayPayload(entry.responsePayload),
    error: entry.error ? String(redactSensitiveData(entry.error)).slice(0, 240) : null,
  };
  gatewayLogsBuffer.unshift(sanitized);
  if (gatewayLogsBuffer.length > MAX_GATEWAY_LOG_ENTRIES) {
    gatewayLogsBuffer.length = MAX_GATEWAY_LOG_ENTRIES;
  }
  for (const listener of gatewayLogListeners) {
    try {
      listener(sanitized);
    } catch {
      // ignore disconnected listener errors
    }
  }
  return sanitized;
}

export function listEverosGatewayLogs(filters: {
  method?: string;
  outcome?: string;
  search?: string;
  limit?: number;
} = {}): { logs: EverosGatewayLogEntry[]; totalCount: number } {
  let items = [...gatewayLogsBuffer];
  const methodFilter = String(filters.method || '').trim().toUpperCase();
  if (methodFilter && methodFilter !== 'ALL') {
    items = items.filter((item) => item.method === methodFilter);
  }
  const outcomeFilter = String(filters.outcome || '').trim().toLowerCase();
  if (outcomeFilter === 'ok' || outcomeFilter === 'success') {
    items = items.filter((item) => item.ok);
  } else if (outcomeFilter === 'error' || outcomeFilter === 'errors') {
    items = items.filter((item) => !item.ok);
  }
  const searchFilter = String(filters.search || '').trim().toLowerCase();
  if (searchFilter) {
    items = items.filter((item) => {
      const hay = `${item.endpointPath} ${item.operation} ${item.error || ''} ${JSON.stringify(item.requestPayload ?? '')} ${JSON.stringify(item.responsePayload ?? '')}`.toLowerCase();
      return hay.includes(searchFilter);
    });
  }
  const rawLimit = Number(filters.limit ?? 80);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_GATEWAY_LOG_ENTRIES, rawLimit)) : 80;
  return {
    logs: items.slice(0, limit),
    totalCount: gatewayLogsBuffer.length,
  };
}

export function clearEverosGatewayLogs(): number {
  const count = gatewayLogsBuffer.length;
  gatewayLogsBuffer.length = 0;
  return count;
}

export function subscribeEverosGatewayLogs(listener: (entry: EverosGatewayLogEntry) => void): () => void {
  gatewayLogListeners.add(listener);
  return () => {
    gatewayLogListeners.delete(listener);
  };
}

export function getEverosGatewayStreamSubscriberCount(): number {
  return gatewayLogListeners.size;
}

export async function callEverosHttp(
  url: string,
  init: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs?: number;
    operation?: string;
    skipGatewayLog?: boolean;
  } = {}
): Promise<EverosRemoteCallResult> {
  const method = init.method || 'GET';
  const timeoutMs = init.timeoutMs ?? 4000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  let endpointPath = url;
  try {
    endpointPath = new URL(url).pathname || '/';
  } catch {
    endpointPath = url;
  }
  const operation = inferOperationName(method, endpointPath, init.operation);

  try {
    const headers: Record<string, string> = {
      ...(init.headers || {}),
      Accept: 'application/json',
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(init.body);
    }
    const res = await fetch(url, {
      method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const rawText = await res.text();
    let parsedData: any = null;
    if (rawText) {
      try {
        parsedData = JSON.parse(rawText);
      } catch {
        parsedData = rawText;
      }
    }
    if (!res.ok) {
      const detail =
        (parsedData && typeof parsedData === 'object' && (parsedData.detail || parsedData.error || parsedData.message)) ||
        (typeof parsedData === 'string' && parsedData.slice(0, 160)) ||
        `HTTP ${res.status}`;
      const result: EverosRemoteCallResult = {
        ok: false,
        status: res.status,
        url,
        latencyMs,
        data: parsedData,
        error: String(detail),
      };
      if (!init.skipGatewayLog) {
        recordEverosGatewayEvent({
          method,
          endpointPath,
          targetUrl: url,
          operation,
          ok: false,
          status: res.status,
          latencyMs,
          requestPayload: init.body ?? null,
          responsePayload: parsedData,
          error: result.error,
        });
      }
      return result;
    }
    const result: EverosRemoteCallResult = {
      ok: true,
      status: res.status,
      url,
      latencyMs,
      data: parsedData,
      error: null,
    };
    if (!init.skipGatewayLog) {
      recordEverosGatewayEvent({
        method,
        endpointPath,
        targetUrl: url,
        operation,
        ok: true,
        status: res.status,
        latencyMs,
        requestPayload: init.body ?? null,
        responsePayload: parsedData,
        error: null,
      });
    }
    return result;
  } catch (err: any) {
    clearTimeout(timer);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const detail =
      err?.name === 'AbortError'
        ? `Timed out connecting to ${url}`
        : String(err?.cause?.message || err?.message || `Failed to connect to ${url}`).slice(0, 180);
    if (!init.skipGatewayLog) {
      recordEverosGatewayEvent({
        method,
        endpointPath,
        targetUrl: url,
        operation,
        ok: false,
        status: null,
        latencyMs,
        requestPayload: init.body ?? null,
        responsePayload: null,
        error: detail,
      });
    }
    return {
      ok: false,
      status: null,
      url,
      latencyMs,
      data: null,
      error: detail,
    };
  }
}

export async function probeEverosDaemonHealth(
  serverUrl: string,
  timeoutMs = 2000
): Promise<{
  reachable: boolean;
  httpStatus: number | null;
  probedUrl: string;
  apiBase: string;
  latencyMs: number | null;
  payload: any;
  error: string | null;
}> {
  const targets = resolveEverosApiTargets(serverUrl);
  if ('error' in targets) {
    return {
      reachable: false,
      httpStatus: null,
      probedUrl: String(serverUrl || ''),
      apiBase: '',
      latencyMs: null,
      payload: null,
      error: targets.error,
    };
  }

  let lastRes: EverosRemoteCallResult | null = null;
  for (const candidate of targets.healthCandidates) {
    const res = await callEverosHttp(candidate, { method: 'GET', timeoutMs });
    if (res.ok) {
      return {
        reachable: true,
        httpStatus: res.status,
        probedUrl: candidate,
        apiBase: targets.apiBase,
        latencyMs: res.latencyMs,
        payload: res.data,
        error: null,
      };
    }
    lastRes = res;
    if (res.status === null) {
      // DNS resolution failure or connection refused -> don't keep hammering same host
      const lower = (res.error || '').toLowerCase();
      if (lower.includes('refused') || lower.includes('enotfound') || lower.includes('getaddrinfo')) {
        break;
      }
    }
  }

  return {
    reachable: false,
    httpStatus: lastRes?.status ?? null,
    probedUrl: lastRes?.url || targets.healthCandidates[0] || targets.baseUrl,
    apiBase: targets.apiBase,
    latencyMs: lastRes?.latencyMs ?? null,
    payload: lastRes?.data ?? null,
    error: lastRes?.error || `No response from ${targets.baseUrl}`,
  };
}

export async function callEverosV2Api(
  serverUrl: string,
  endpointPath: string,
  init: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
    operation?: string;
    skipGatewayLog?: boolean;
  } = {}
): Promise<EverosRemoteCallResult & { apiBase: string }> {
  const targets = resolveEverosApiTargets(serverUrl);
  if ('error' in targets) {
    return {
      ok: false,
      status: null,
      url: String(serverUrl || ''),
      apiBase: '',
      latencyMs: 0,
      data: null,
      error: targets.error,
    };
  }
  const suffix = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const fullUrl = `${targets.apiBase}${suffix}`;
  const res = await callEverosHttp(fullUrl, init);
  return { ...res, apiBase: targets.apiBase };
}

export async function verifyEverosEndpoints(
  serverUrl: string,
  timeoutMs = 2500
): Promise<EverosVerificationReport> {
  const checkedAt = new Date().toISOString();
  const targets = resolveEverosApiTargets(serverUrl);
  if ('error' in targets) {
    return {
      success: false,
      overallStatus: 'offline',
      reachable: false,
      serverUrl: String(serverUrl || ''),
      apiBase: '',
      checkedAt,
      reachableCount: 0,
      totalEndpoints: 0,
      avgLatencyMs: null,
      maxLatencyMs: null,
      error: targets.error,
      endpoints: [],
    };
  }

  const healthUrl = targets.healthCandidates[0] || `${targets.origin}/health`;
  const healthPath = new URL(healthUrl).pathname || '/health';
  const apiPathPrefix = new URL(targets.apiBase).pathname.replace(/\/+$/, '') || '/api/v2';

  const specs: Array<{
    id: string;
    label: string;
    method: 'GET' | 'POST';
    path: string;
    url: string;
    operation: string;
    body?: unknown;
  }> = [
    {
      id: 'health',
      label: 'Daemon Health Check',
      method: 'GET',
      path: healthPath,
      url: healthUrl,
      operation: 'verify_health',
    },
    {
      id: 'tasks',
      label: 'OME Task Queue',
      method: 'GET',
      path: `${apiPathPrefix}/tasks`,
      url: `${targets.apiBase}/tasks`,
      operation: 'verify_tasks',
    },
    {
      id: 'memory_episode',
      label: 'Episode Track Read',
      method: 'POST',
      path: `${apiPathPrefix}/memory/get`,
      url: `${targets.apiBase}/memory/get`,
      operation: 'verify_memory_episode',
      body: {
        memory_type: 'episode',
        user_id: 'default',
        app_id: 'clawdock',
        project_id: 'default',
        page: 1,
        page_size: 1,
      },
    },
    {
      id: 'memory_skill',
      label: 'Skill Track Read',
      method: 'POST',
      path: `${apiPathPrefix}/memory/get`,
      url: `${targets.apiBase}/memory/get`,
      operation: 'verify_memory_skill',
      body: {
        memory_type: 'agent_skill',
        agent_id: 'hermes-agent',
        app_id: 'clawdock',
        project_id: 'default',
        page: 1,
        page_size: 1,
      },
    },
    {
      id: 'memory_search',
      label: 'Hybrid mRAG Search',
      method: 'POST',
      path: `${apiPathPrefix}/memory/search`,
      url: `${targets.apiBase}/memory/search`,
      operation: 'verify_memory_search',
      body: {
        query: 'healthcheck',
        method: 'hybrid',
        retrieve_method: 'hybrid',
        top_k: 1,
        app_id: 'clawdock',
      },
    },
  ];

  const endpoints = await Promise.all(
    specs.map(async (spec): Promise<EverosEndpointCheckResult> => {
      const res = await callEverosHttp(spec.url, {
        method: spec.method,
        body: spec.body,
        timeoutMs,
        operation: spec.operation,
      });
      return {
        id: spec.id,
        label: spec.label,
        method: spec.method,
        path: spec.path,
        url: spec.url,
        ok: res.ok,
        status: res.status,
        latencyMs: res.latencyMs,
        error: res.error,
        responsePreview: sanitizeGatewayPayload(res.data),
      };
    })
  );

  const reachableCount = endpoints.filter((ep) => ep.ok).length;
  const okLatencies = endpoints
    .filter((ep) => ep.ok && typeof ep.latencyMs === 'number')
    .map((ep) => ep.latencyMs as number);
  const allLatencies = endpoints
    .filter((ep) => typeof ep.latencyMs === 'number')
    .map((ep) => ep.latencyMs as number);
  const metricPool = okLatencies.length > 0 ? okLatencies : allLatencies;
  const avgLatencyMs =
    metricPool.length > 0
      ? Math.round(metricPool.reduce((acc, v) => acc + v, 0) / metricPool.length)
      : null;
  const maxLatencyMs = metricPool.length > 0 ? Math.max(...metricPool) : null;

  const overallStatus: EverosVerificationReport['overallStatus'] =
    reachableCount === endpoints.length
      ? 'healthy'
      : reachableCount > 0
        ? 'degraded'
        : 'offline';

  return {
    success: true,
    overallStatus,
    reachable: reachableCount > 0,
    serverUrl: targets.baseUrl,
    apiBase: targets.apiBase,
    checkedAt,
    reachableCount,
    totalEndpoints: endpoints.length,
    avgLatencyMs,
    maxLatencyMs,
    error: reachableCount === 0 ? endpoints.find((ep) => ep.error)?.error || 'EverOS daemon unreachable' : null,
    endpoints,
  };
}

function mapRemoteMemoryType(rawType: unknown): EverOSMemoryType {
  const val = String(rawType || '').toLowerCase().trim();
  if (val === 'preference' || val === 'profile') return 'preference';
  if (val === 'case' || val === 'agent_case' || val === 'trajectory') return 'case';
  if (val === 'skill' || val === 'agent_skill') return 'skill';
  if (val === 'code_snippet' || val === 'snippet' || val === 'code') return 'code_snippet';
  return 'fact';
}

function mapSourceBot(raw: Record<string, any>): AgentId | 'user' {
  const candidate = String(
    raw.sourceBot || raw.source_bot || raw.agent_id || raw.sender_id || ''
  )
    .toLowerCase()
    .trim();
  if (candidate === 'hermes-agent' || candidate === 'hermes') return 'hermes-agent';
  if (candidate === 'zeroclaw') return 'zeroclaw';
  if (candidate === 'openclaw') return 'openclaw';
  if (candidate === 'picoclaw') return 'picoclaw';
  return 'user';
}

function extractRawArraysFromEverosEnvelope(data: any): Array<{ trackType?: string; item: Record<string, any> }> {
  const out: Array<{ trackType?: string; item: Record<string, any> }> = [];
  if (!data || typeof data !== 'object') return out;

  const containers = [data, data.result, data.data].filter(
    (c): c is Record<string, any> => Boolean(c) && typeof c === 'object' && !Array.isArray(c)
  );
  const trackKeys: Array<[string, string]> = [
    ['memories', 'fact'],
    ['results', 'fact'],
    ['items', 'fact'],
    ['episodes', 'fact'],
    ['profiles', 'preference'],
    ['agent_cases', 'case'],
    ['cases', 'case'],
    ['agent_skills', 'skill'],
    ['skills', 'skill'],
    ['facts', 'fact'],
  ];

  for (const container of containers) {
    for (const [key, trackType] of trackKeys) {
      const list = container[key];
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            out.push({ trackType, item });
          }
        }
      }
    }
  }
  return out;
}

export function normalizeRemoteMemories(data: any, fallbackAlpha = 0.6): EverOSMemoryItem[] {
  const entries = extractRawArraysFromEverosEnvelope(data);
  const seenIds = new Set<string>();
  const normalized: EverOSMemoryItem[] = [];

  for (let i = 0; i < entries.length; i++) {
    const { trackType, item } = entries[i];
    const id = String(
      item.id || item.memory_id || item.episode_id || item.event_id || `everos-${i + 1}`
    ).trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const content = String(
      item.content ||
        item.episode ||
        item.narrative ||
        item.summary ||
        item.fact ||
        item.atomic_fact ||
        item.description ||
        item.text ||
        ''
    ).trim();
    const rawTitle = String(
      item.title || item.subject || item.name || item.headline || ''
    ).trim();
    const firstLine = content.split('\n')[0]?.replace(/^#+\s*/, '').trim();
    const title = (rawTitle || firstLine || `EverOS Memory ${id}`).slice(0, 180);

    const sourceBot = mapSourceBot(item);
    const rawType = item.type || item.memory_type || trackType || 'fact';
    const memType = mapRemoteMemoryType(rawType);
    const tags = Array.isArray(item.tags)
      ? item.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
      : Array.isArray(item.keywords)
        ? item.keywords.map((t: unknown) => String(t).trim()).filter(Boolean)
        : [memType];

    const rawScore = Number(item.relevanceScore ?? item.relevance_score ?? item.score ?? 0.85);
    const rawBm25 = Number(item.bm25Score ?? item.bm25_score ?? item.keyword_score ?? rawScore);
    const rawVec = Number(item.vectorScore ?? item.vector_score ?? item.semantic_score ?? rawScore);
    const bm25 = Number.isFinite(rawBm25) ? Math.max(0, Math.min(1, rawBm25)) : 0.85;
    const vector = Number.isFinite(rawVec) ? Math.max(0, Math.min(1, rawVec)) : 0.85;
    const score = Number.isFinite(rawScore)
      ? Math.max(0, Math.min(1, rawScore))
      : parseFloat(((1 - fallbackAlpha) * bm25 + fallbackAlpha * vector).toFixed(2));

    normalized.push({
      id,
      title,
      content: content || title,
      type: memType,
      sourceBot,
      targetBots: (Array.isArray(item.targetBots)
        ? item.targetBots.map(String)
        : Array.isArray(item.target_bots)
          ? item.target_bots.map(String)
          : ['all']) as EverOSMemoryItem['targetBots'],
      tags: tags.length > 0 ? tags : [memType],
      relevanceScore: parseFloat(score.toFixed(2)),
      bm25Score: parseFloat(bm25.toFixed(2)),
      vectorScore: parseFloat(vector.toFixed(2)),
      filePath: String(
        item.filePath || item.file_path || item.path || `memories/${sourceBot}/${id}.md`
      ),
      createdAt: String(
        item.createdAt || item.created_at || item.timestamp || new Date().toISOString()
      ),
      lastAccessed: String(item.lastAccessed || item.last_accessed || item.updated_at || 'Live'),
      accessCount: Number.isFinite(Number(item.accessCount ?? item.access_count))
        ? Number(item.accessCount ?? item.access_count)
        : 1,
    });
  }

  return normalized;
}

export function normalizeRemoteSkills(data: any): EverOSSkillItem[] {
  const entries = extractRawArraysFromEverosEnvelope(data);
  const out: EverOSSkillItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < entries.length; i++) {
    const { item } = entries[i];
    const id = String(item.id || item.skill_id || `remote-skill-${i + 1}`).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const name = String(item.name || item.title || item.skill_name || `Skill ${id}`).trim();
    const description = String(
      item.description || item.summary || item.content || 'Distilled via EverOS OME'
    ).trim();
    out.push({
      id,
      name,
      description,
      pattern: String(item.pattern || item.workflow || item.procedure || description.slice(0, 140)),
      distilledFromCases: Array.isArray(item.distilledFromCases)
        ? item.distilledFromCases.map(String)
        : Array.isArray(item.source_cases)
          ? item.source_cases.map(String)
          : [],
      confidence: Number.isFinite(Number(item.confidence ?? item.score))
        ? Number(item.confidence ?? item.score)
        : 0.9,
      timesApplied: Number.isFinite(Number(item.timesApplied ?? item.times_applied))
        ? Number(item.timesApplied ?? item.times_applied)
        : 1,
      sourceBot: (() => {
        const mapped = mapSourceBot(item);
        return (mapped === 'user' ? 'hermes-agent' : mapped) as AgentId;
      })(),
      createdAt: String(item.createdAt || item.created_at || new Date().toISOString().split('T')[0]),
      executablePrompt: String(
        item.executablePrompt || item.executable_prompt || item.prompt || description
      ),
    });
  }

  return out;
}

export function normalizeRemoteTasks(data: any): AgentTaskItem[] {
  const candidates =
    (Array.isArray(data?.tasks) && data.tasks) ||
    (Array.isArray(data?.result?.tasks) && data.result.tasks) ||
    (Array.isArray(data?.items) && data.items) ||
    (Array.isArray(data?.result) && data.result) ||
    (Array.isArray(data) && data) ||
    [];

  return candidates
    .filter((item: any): item is Record<string, any> => Boolean(item) && typeof item === 'object')
    .map((item: Record<string, any>, idx: number) => ({
      id: String(item.id || item.task_id || `everos-task-${idx + 1}`),
      title: String(item.title || item.name || item.strategy || `OME Task ${item.task_id || idx + 1}`),
      description: String(
        item.description || item.message || `EverOS background task (${item.status || 'queued'})`
      ),
      agentId: (item.agent_id || item.agentId || 'everos-daemon') as AgentId | 'everos-daemon',
      status: (['running', 'active', 'idle', 'completed'].includes(String(item.status || '').toLowerCase())
        ? String(item.status).toLowerCase()
        : 'active') as AgentTaskItem['status'],
      category: (['memory', 'devops', 'coding', 'messaging', 'security', 'edge'].includes(
        String(item.category || '').toLowerCase()
      )
        ? String(item.category).toLowerCase()
        : 'memory') as AgentTaskItem['category'],
      startedAt: String(item.startedAt || item.created_at || item.updated_at || 'Live'),
      priority: (['high', 'medium', 'low'].includes(String(item.priority || '').toLowerCase())
        ? String(item.priority).toLowerCase()
        : 'medium') as AgentTaskItem['priority'],
    }));
}
