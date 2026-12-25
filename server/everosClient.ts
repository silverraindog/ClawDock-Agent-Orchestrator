import { AgentId, AgentTaskItem, EverOSMemoryItem, EverOSMemoryType, EverOSSkillItem } from '../src/types';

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

export async function callEverosHttp(
  url: string,
  init: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; timeoutMs?: number } = {}
): Promise<EverosRemoteCallResult> {
  const timeoutMs = init.timeoutMs ?? 4000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(init.body);
    }
    const res = await fetch(url, {
      method: init.method || 'GET',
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
      return {
        ok: false,
        status: res.status,
        url,
        latencyMs,
        data: parsedData,
        error: String(detail),
      };
    }
    return {
      ok: true,
      status: res.status,
      url,
      latencyMs,
      data: parsedData,
      error: null,
    };
  } catch (err: any) {
    clearTimeout(timer);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const detail =
      err?.name === 'AbortError'
        ? `Timed out connecting to ${url}`
        : String(err?.cause?.message || err?.message || `Failed to connect to ${url}`).slice(0, 180);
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
  init: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; timeoutMs?: number } = {}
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
