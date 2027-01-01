import * as YAML from 'js-yaml';
import * as TOML from 'smol-toml';
import { AgentFullConfig, AgentId, ChannelConfig, FallbackConfig, LLMProvider, ModelConfig, MoAConfig } from '../types';

export type { AgentFullConfig, AgentId, ChannelConfig, FallbackConfig, LLMProvider, ModelConfig, MoAConfig };

export function isLocalDeployment(provider?: string, baseUrl?: string, model?: string): boolean {
  if (provider === 'ollama' || provider === 'custom') return true;
  if (baseUrl) {
    const lowerUrl = baseUrl.toLowerCase();
    if (
      lowerUrl.includes('11434') ||
      lowerUrl.includes('localhost') ||
      lowerUrl.includes('127.0.0.1') ||
      lowerUrl.includes('192.168.') ||
      lowerUrl.includes('10.') ||
      lowerUrl.includes('172.16.') ||
      lowerUrl.includes(':8000') ||
      lowerUrl.includes(':5000')
    ) {
      return true;
    }
  }
  if (model) {
    const lowerModel = model.toLowerCase();
    if (
      lowerModel.includes('ollama') ||
      lowerModel.includes('qwen2.5') ||
      lowerModel.includes(':latest') ||
      lowerModel.includes('gemma') ||
      lowerModel.includes('llama3') ||
      lowerModel.includes('coder') ||
      lowerModel.includes('sonnet')
    ) {
      return true;
    }
  }
  return false;
}

export function detectOpenClawConfigFormat(contentOrObj: string | any, agentVersion?: string): 'v1' | 'v2' {
  if (agentVersion) {
    const cleanVer = agentVersion.replace(/^v/, '').trim();
    if (cleanVer.startsWith('2.') || cleanVer.startsWith('3.')) return 'v2';
  }

  let obj: any = contentOrObj;
  if (typeof contentOrObj === 'string') {
    try {
      obj = JSON.parse(contentOrObj);
    } catch {
      try {
        obj = YAML.load(contentOrObj);
      } catch {}
    }
  }

  if (obj && typeof obj === 'object') {
    if (
      obj.gateway ||
      obj.agents?.ownership ||
      obj.models?.providers ||
      String(obj.version || '').startsWith('2.') ||
      String(obj.version || '').startsWith('3.')
    ) {
      return 'v2';
    }
  }

  return 'v1';
}

function sanitizeStringPrimitive(inputStr: string): string {
  if (!inputStr) return inputStr;

  // Handle "11434host:11434" -> "11434", "http://localhost:11434host:11434" -> "http://localhost:11434"
  let cleaned = inputStr.replace(/11434host:11434/g, '11434');
  // Handle remaining ":11434host:<digits>" or standalone "host:11434" (not "localhost:11434")
  cleaned = cleaned.replace(/:11434host:\d+/g, ':11434');
  cleaned = cleaned.replace(/(^|[^a-zA-Z0-9])host:11434/g, '$111434');

  return cleaned;
}

function sanitizeValueRecursive(value: any): any {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return sanitizeStringPrimitive(value);
  }
  if (Array.isArray(value)) {
    return value.map(item => sanitizeValueRecursive(item));
  }
  if (typeof value === 'object') {
    const cloned: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      cloned[k] = sanitizeValueRecursive(v);
    }
    return cloned;
  }
  return value;
}

export function sanitizeConfigString(input: string): string;
export function sanitizeConfigString<T>(input: T): T;
export function sanitizeConfigString(input: any): any {
  if (input === null || input === undefined) return input;

  if (typeof input !== 'string') {
    return sanitizeValueRecursive(input);
  }

  const trimmed = input.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const obj = JSON.parse(input);
      const sanitizedObj = sanitizeValueRecursive(obj);
      return JSON.stringify(sanitizedObj);
    } catch {
      // Fall back to string sanitization
    }
  }

  return sanitizeStringPrimitive(input);
}

export function parseSimpleJSON(content: string): any {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

export function parseSimpleTOML(content: string): any {
  try {
    return TOML.parse(content);
  } catch {
    const lines = content.split('\n');
    const result: any = {};
    let currentTable: string | undefined;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#')) continue;
      if (/^\[([^\]]+)\]$/.test(line)) {
        currentTable = line.replace(/^\[([^\]]+)\]$/, '$1').trim();
        result[currentTable] = result[currentTable] || {};
      } else {
        const idx = line.indexOf('=');
        if (idx >= 0) {
          const key = line.substring(0, idx).trim();
          let rawValue: any = line.substring(idx + 1).trim();
          if (
            (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
            (rawValue.startsWith("'") && rawValue.endsWith("'"))
          ) {
            rawValue = rawValue.slice(1, -1);
          } else if (rawValue === 'true') {
            rawValue = true;
          } else if (rawValue === 'false') {
            rawValue = false;
          } else if (!isNaN(Number(rawValue)) && rawValue !== '') {
            rawValue = Number(rawValue);
          }
          if (currentTable) {
            result[currentTable][key] = rawValue;
          } else {
            result[key] = rawValue;
          }
        }
      }
    }
    return result;
  }
}

export function parseSimpleYAML(content: string): any {
  try {
    const loaded = YAML.load(content);
    if (loaded && typeof loaded === 'object') {
      return loaded;
    }
  } catch {
    // Fallback to simple line-by-line parser
  }
  const lines = content.split('\n');
  const result: any = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('---')) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx < 0) continue;
    const key = line.substring(0, colonIdx).trim();
    let rawValue: any = line.substring(colonIdx + 1).trim();
    if (
      (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'"))
    ) {
      rawValue = rawValue.slice(1, -1);
    } else if (rawValue === 'true') {
      rawValue = true;
    } else if (rawValue === 'false') {
      rawValue = false;
    } else if (!isNaN(Number(rawValue)) && rawValue !== '') {
      rawValue = Number(rawValue);
    }
    result[key] = rawValue;
  }
  return result;
}

export interface ExtractedZeroClawV4Fields {
  isV4: boolean;
  schemaVersion: number;
  agentAlias: string;
  agentName?: string;
  systemPrompt?: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  contextWindow?: number;
  modelProviderRef?: string;
  fallback?: Record<string, any>;
  storage?: Record<string, any>;
  security?: Record<string, any>;
  boundDiscordAlias?: string;
  boundTelegramAlias?: string;
}

function splitZeroClawProviderRef(ref: unknown): { family: string; alias: string } | null {
  if (typeof ref !== 'string') return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return { family: trimmed, alias: 'default' };
  return {
    family: trimmed.slice(0, dotIdx).trim(),
    alias: trimmed.slice(dotIdx + 1).trim() || 'default',
  };
}

function lookupZeroClawModelProvider(
  modelsRoot: any,
  refStr?: string
): { family: string; alias: string; entry: Record<string, any> } | null {
  if (!modelsRoot || typeof modelsRoot !== 'object' || Array.isArray(modelsRoot)) return null;
  const split = splitZeroClawProviderRef(refStr);
  if (split) {
    const famObj = modelsRoot[split.family];
    if (famObj && typeof famObj === 'object' && !Array.isArray(famObj)) {
      const aliased = famObj[split.alias];
      if (aliased && typeof aliased === 'object' && !Array.isArray(aliased)) {
        return { family: split.family, alias: split.alias, entry: aliased };
      }
      if ('model' in famObj || 'uri' in famObj || 'api_key' in famObj || 'base_url' in famObj) {
        return { family: split.family, alias: 'default', entry: famObj };
      }
      for (const [k, v] of Object.entries(famObj)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && ('model' in v || 'uri' in v || 'api_key' in v || 'base_url' in v)) {
          return { family: split.family, alias: k, entry: v as Record<string, any> };
        }
      }
    }
  }
  for (const [fam, famObj] of Object.entries(modelsRoot)) {
    if (!famObj || typeof famObj !== 'object' || Array.isArray(famObj)) continue;
    const fRec = famObj as Record<string, any>;
    if ('model' in fRec || 'uri' in fRec || 'api_key' in fRec || 'base_url' in fRec) {
      return { family: fam, alias: 'default', entry: fRec };
    }
    for (const [al, entry] of Object.entries(fRec)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry) && ('model' in entry || 'uri' in entry || 'api_key' in entry || 'base_url' in entry)) {
        return { family: fam, alias: al, entry: entry as Record<string, any> };
      }
    }
  }
  return null;
}

export function extractZeroClawV4Fields(raw: any): ExtractedZeroClawV4Fields {
  const result: ExtractedZeroClawV4Fields = {
    isV4: false,
    schemaVersion: Number(raw?.schema_version) || 1,
    agentAlias: 'main',
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;

  const isOpenClawOrPico = Boolean(
    raw.agents?.defaults?.model !== undefined ||
    raw.agents?.defaults?.model_name !== undefined ||
    Array.isArray(raw.model_list) ||
    raw.agents?.entries
  );

  const agentEntries: Array<[string, Record<string, any>]> = !isOpenClawOrPico && raw.agents && typeof raw.agents === 'object' && !Array.isArray(raw.agents)
    ? (Object.entries(raw.agents).filter(
        ([k, v]) => k !== 'defaults' && k !== 'entries' && Boolean(v) && typeof v === 'object' && !Array.isArray(v)
      ) as Array<[string, Record<string, any>]>)
    : [];

  const hasV4Layout = Boolean(
    (typeof raw.schema_version === 'number' && raw.schema_version >= 2) ||
    agentEntries.length > 0 ||
    (raw.providers && typeof raw.providers === 'object' && raw.providers.models) ||
    (raw.memory && typeof raw.memory === 'object') ||
    (raw.risk_profiles && typeof raw.risk_profiles === 'object') ||
    (raw.runtime_profiles && typeof raw.runtime_profiles === 'object')
  );
  if (!hasV4Layout) return result;

  result.isV4 = true;
  if (typeof raw.schema_version === 'number' && raw.schema_version > 0) {
    result.schemaVersion = raw.schema_version;
  }

  const chosenAgentPair =
    agentEntries.find(([k]) => k === 'main' || k === 'zeroclaw' || k === 'amy') ||
    agentEntries[0] ||
    null;

  const agentAlias = chosenAgentPair ? chosenAgentPair[0] : 'main';
  const agentEntry = chosenAgentPair ? chosenAgentPair[1] : null;
  result.agentAlias = agentAlias;
  if (agentEntry) {
    result.agentName = typeof agentEntry.name === 'string' && agentEntry.name.trim()
      ? agentEntry.name.trim()
      : agentAlias;
    if (typeof agentEntry.system_prompt === 'string' && agentEntry.system_prompt.trim()) {
      result.systemPrompt = agentEntry.system_prompt;
    }
    if (Array.isArray(agentEntry.channels)) {
      for (const binding of agentEntry.channels) {
        if (typeof binding !== 'string') continue;
        if (binding.startsWith('discord.') && !result.boundDiscordAlias) {
          result.boundDiscordAlias = binding.slice('discord.'.length).trim();
        } else if (binding.startsWith('telegram.') && !result.boundTelegramAlias) {
          result.boundTelegramAlias = binding.slice('telegram.'.length).trim();
        }
      }
    }
  }

  const runtimeProfileName = typeof agentEntry?.runtime_profile === 'string' ? agentEntry.runtime_profile : '';
  const runtimeProfile =
    (runtimeProfileName && raw.runtime_profiles?.[runtimeProfileName]) ||
    (raw.runtime_profiles && typeof raw.runtime_profiles === 'object'
      ? Object.values(raw.runtime_profiles).find((v: any) => v && typeof v === 'object')
      : null) as Record<string, any> | null;

  const riskProfileName = typeof agentEntry?.risk_profile === 'string' ? agentEntry.risk_profile : '';
  const riskProfile =
    (riskProfileName && raw.risk_profiles?.[riskProfileName]) ||
    (raw.risk_profiles && typeof raw.risk_profiles === 'object'
      ? Object.values(raw.risk_profiles).find((v: any) => v && typeof v === 'object')
      : null) as Record<string, any> | null;

  if (riskProfile && typeof riskProfile === 'object') {
    result.security = {
      sandboxMode:
        riskProfile.sandbox_enabled === false
          ? 'unrestricted'
          : riskProfile.workspace_only
          ? 'host_restricted'
          : 'docker_isolated',
      ...(Array.isArray(riskProfile.allowed_directories)
        ? { allowedDirectories: riskProfile.allowed_directories }
        : {}),
    };
  }

  const modelProviderRef = typeof agentEntry?.model_provider === 'string' ? agentEntry.model_provider : undefined;
  result.modelProviderRef = modelProviderRef;
  const resolvedProvider = lookupZeroClawModelProvider(raw.providers?.models, modelProviderRef);
  if (resolvedProvider) {
    const { family, entry } = resolvedProvider;
    result.provider = family;
    if (typeof entry.model === 'string') result.model = entry.model;
    const baseUrl = entry.uri || entry.base_url || entry.baseUrl;
    if (typeof baseUrl === 'string' && baseUrl.trim()) result.baseUrl = baseUrl.trim();
    if (typeof (entry.api_key ?? entry.apiKey) === 'string') {
      result.apiKey = String(entry.api_key ?? entry.apiKey);
    }
    if (entry.temperature !== undefined) result.temperature = Number(entry.temperature);
    if (entry.max_tokens ?? entry.maxTokens) result.maxTokens = Number(entry.max_tokens ?? entry.maxTokens);
    const ctxVal = entry.context_window ?? entry.num_ctx ?? entry.contextWindow ?? runtimeProfile?.max_context_tokens;
    if (ctxVal !== undefined && Number.isFinite(Number(ctxVal))) {
      result.contextWindow = Number(ctxVal);
    }

    if (Array.isArray(entry.fallback) && entry.fallback.length > 0) {
      const fbRef = String(entry.fallback[0] || '').trim();
      if (fbRef) {
        const fbResolved = lookupZeroClawModelProvider(raw.providers?.models, fbRef);
        const fbFamily = fbResolved?.family || splitZeroClawProviderRef(fbRef)?.family || 'openrouter';
        const fbModel = fbResolved?.entry?.model || fbRef;
        const fbUrl = fbResolved?.entry?.uri || fbResolved?.entry?.base_url || '';
        result.fallback = {
          enabled: true,
          provider: fbFamily,
          fallbackProvider: fbFamily,
          model: fbModel,
          fallbackModel: fbModel,
          ...(fbUrl ? { baseUrl: fbUrl } : {}),
        };
      }
    }
  } else if (runtimeProfile?.max_context_tokens !== undefined) {
    result.contextWindow = Number(runtimeProfile.max_context_tokens);
  }

  // Memory & typed [storage.<backend>.<alias>] parsing
  const rawMem = raw.memory && typeof raw.memory === 'object' && !Array.isArray(raw.memory) ? raw.memory : null;
  const rawStor = raw.storage && typeof raw.storage === 'object' && !Array.isArray(raw.storage) ? raw.storage : null;
  if (rawMem || rawStor) {
    const rawBackendRef = String(
      rawMem?.backend ||
      rawStor?.memory_backend ||
      rawStor?.memoryBackend ||
      ''
    ).trim();
    const dotSplit = rawBackendRef.includes('.') ? rawBackendRef.split('.') : [rawBackendRef, 'default'];
    const baseBackend = (dotSplit[0] || '').trim();
    const backendAlias = (dotSplit[1] || 'default').trim();

    const pluginsMap = rawMem?.plugins && typeof rawMem.plugins === 'object' ? rawMem.plugins : null;
    const pluginCfg =
      (baseBackend && pluginsMap?.[baseBackend] && typeof pluginsMap[baseBackend] === 'object'
        ? pluginsMap[baseBackend]
        : pluginsMap
        ? Object.values(pluginsMap).find((v: any) => v && typeof v === 'object')
        : null) as Record<string, any> | null;

    const typedStorMap = baseBackend && rawStor?.[baseBackend] && typeof rawStor[baseBackend] === 'object'
      ? rawStor[baseBackend]
      : null;
    const typedStorCfg =
      (typedStorMap?.[backendAlias] && typeof typedStorMap[backendAlias] === 'object'
        ? typedStorMap[backendAlias]
        : typedStorMap
        ? Object.values(typedStorMap).find((v: any) => v && typeof v === 'object')
        : null) as Record<string, any> | null;

    const rawCacheMb = rawMem?.embedding_cache_size_mb ?? rawStor?.embedding_cache_size_mb ?? rawStor?.embeddingCacheSizeMb;
    const parsedCacheMb = rawCacheMb !== undefined ? Number(rawCacheMb) : undefined;
    const vectorUrl =
      pluginCfg?.api_uri ??
      pluginCfg?.url ??
      pluginCfg?.endpoint ??
      typedStorCfg?.url ??
      typedStorCfg?.api_uri ??
      rawStor?.vector_db_url ??
      rawStor?.vectorDbUrl;
    const dbPath =
      pluginCfg?.db_path ??
      pluginCfg?.path ??
      typedStorCfg?.db_path ??
      typedStorCfg?.path ??
      rawStor?.db_path ??
      rawStor?.dbPath;
    const autoSummarize =
      pluginCfg?.auto_summarize_interval ??
      typedStorCfg?.auto_summarize_interval ??
      rawStor?.auto_summarize_interval ??
      rawStor?.autoSummarizeInterval;
    const maxTurns =
      pluginCfg?.max_history_turns ??
      typedStorCfg?.max_history_turns ??
      rawStor?.max_history_turns ??
      rawStor?.maxHistoryTurns ??
      runtimeProfile?.max_history_messages;
    const embModel =
      rawMem?.embedding_model ??
      rawStor?.embedding_model ??
      rawStor?.embeddingModel;

    result.storage = {
      ...(baseBackend ? { memoryBackend: baseBackend } : {}),
      ...(typeof dbPath === 'string' && dbPath.trim() ? { dbPath: dbPath.trim() } : {}),
      ...(typeof vectorUrl === 'string' && vectorUrl.trim() ? { vectorDbUrl: vectorUrl.trim() } : {}),
      ...(typeof embModel === 'string' && embModel.trim() ? { embeddingModel: embModel.trim() } : {}),
      ...(autoSummarize !== undefined && Number.isFinite(Number(autoSummarize))
        ? { autoSummarizeInterval: Number(autoSummarize) }
        : {}),
      ...(maxTurns !== undefined && Number.isFinite(Number(maxTurns))
        ? { maxHistoryTurns: Number(maxTurns) }
        : {}),
      ...(parsedCacheMb !== undefined && Number.isFinite(parsedCacheMb)
        ? { embeddingCacheSizeMb: Math.max(16, Math.min(4096, Math.round(parsedCacheMb))) }
        : {}),
    };
  }

  return result;
}

function normalizeParsedSchema(raw: any, agentId: string): Partial<AgentFullConfig> & Record<string, any> {
  if (!raw || typeof raw !== 'object') {
    return { agentId: agentId as AgentId };
  }

  const normalized: Record<string, any> = { ...raw };
  const v4 = extractZeroClawV4Fields(raw);

  // System normalization
  if (raw.system && typeof raw.system === 'object') {
    normalized.system = {
      ...raw.system,
      agentName: raw.system.agentName || raw.system.agent_name || raw.agent_name || raw.name,
      systemPrompt: raw.system.systemPrompt || raw.system.system_prompt || raw.system_prompt,
    };
  } else if (raw.agent_name || raw.agentName || raw.agent?.name) {
    normalized.system = {
      agentName: raw.agent_name || raw.agentName || raw.agent?.name,
      systemPrompt: raw.system_prompt || '',
    };
  } else if (v4.isV4 && v4.agentName) {
    normalized.system = {
      agentName: v4.agentName,
      systemPrompt: v4.systemPrompt || '',
    };
  }

  // Model normalization
  const rawModel = raw.model;
  if (rawModel && typeof rawModel === 'object') {
    normalized.model = {
      ...rawModel,
      model: rawModel.model || rawModel.default || rawModel.name || '',
      provider: rawModel.provider || raw.provider || '',
      baseUrl: rawModel.baseUrl || rawModel.base_url || undefined,
      apiKey: rawModel.apiKey ?? rawModel.api_key ?? undefined,
      temperature: rawModel.temperature !== undefined ? Number(rawModel.temperature) : undefined,
      maxTokens: rawModel.maxTokens ?? rawModel.max_tokens,
      contextWindow: rawModel.contextWindow ?? rawModel.context_window ?? rawModel.context_length,
      topP: rawModel.topP ?? rawModel.top_p,
      reasoningEffort: rawModel.reasoningEffort ?? rawModel.reasoning_effort,
    };
  } else if (typeof rawModel === 'string' || raw.provider) {
    normalized.model = {
      model: typeof rawModel === 'string' ? rawModel : '',
      provider: raw.provider || '',
      baseUrl: raw.baseUrl || raw.base_url || undefined,
      temperature: raw.temperature !== undefined ? Number(raw.temperature) : undefined,
      maxTokens: raw.maxTokens ?? raw.max_tokens,
      contextWindow: raw.contextWindow ?? raw.context_window ?? raw.context_length,
    };
  }

  // ZeroClaw v4 [agents.<alias>] + [providers.models.<family>.<alias>] support
  if (v4.isV4 && !normalized.model?.model && (v4.model || v4.provider)) {
    normalized.model = {
      ...(normalized.model || {}),
      provider: v4.provider || '',
      model: v4.model || '',
      ...(v4.baseUrl ? { baseUrl: v4.baseUrl } : {}),
      ...(v4.apiKey !== undefined ? { apiKey: v4.apiKey } : {}),
      ...(v4.temperature !== undefined ? { temperature: v4.temperature } : {}),
      ...(v4.maxTokens !== undefined ? { maxTokens: v4.maxTokens } : {}),
      ...(v4.contextWindow !== undefined ? { contextWindow: v4.contextWindow } : {}),
    };
  }
  if (v4.isV4 && v4.fallback && !normalized.fallback) {
    normalized.fallback = v4.fallback;
  }
  if (v4.isV4 && v4.security && !normalized.security) {
    normalized.security = v4.security;
  }

  // OpenClaw v2 schema support (agents.defaults.model, agents.entries.openclaw, gateway)
  if (raw.agents?.defaults?.model && !normalized.model?.model) {
    const rawPrimary = typeof raw.agents.defaults.model === 'string'
      ? raw.agents.defaults.model
      : (raw.agents.defaults.model.primary || '');
    const slashIdx = rawPrimary.indexOf('/');
    const prov = slashIdx > 0 ? rawPrimary.slice(0, slashIdx) : 'custom';
    const mod = slashIdx > 0 ? rawPrimary.slice(slashIdx + 1) : rawPrimary;
    normalized.model = {
      ...(normalized.model || {}),
      provider: prov,
      model: mod,
    };
  }
  // PicoClaw native schema support (agents.defaults.model_name + model_list[])
  if (!normalized.model?.model && (raw.agents?.defaults?.model_name || Array.isArray(raw.model_list))) {
    const defaultModelName = raw.agents?.defaults?.model_name;
    const matchedEntry = Array.isArray(raw.model_list)
      ? (raw.model_list.find((m: any) => m && m.model_name === defaultModelName) || raw.model_list[0])
      : undefined;
    const rawModelId = matchedEntry?.model || defaultModelName || '';
    const rawProvider = matchedEntry?.provider || (rawModelId.includes('/') ? rawModelId.split('/')[0] : 'ollama');
    normalized.model = {
      ...(normalized.model || {}),
      provider: rawProvider,
      model: rawModelId,
      baseUrl: matchedEntry?.api_base || normalized.model?.baseUrl,
      temperature: raw.agents?.defaults?.temperature ?? normalized.model?.temperature,
      maxTokens: raw.agents?.defaults?.max_tokens ?? normalized.model?.maxTokens,
      contextWindow: raw.agents?.defaults?.context_window ?? normalized.model?.contextWindow,
    };
  }
  if (raw.gateway && typeof raw.gateway === 'object') {
    normalized.gateway = { ...raw.gateway };
  }
  if (raw.discord && typeof raw.discord === 'object' && !normalized.channels?.discord) {
    const d = raw.discord;
    const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
    normalized.channels = {
      ...(normalized.channels || {}),
      discord: {
        enabled: Boolean(d.enabled),
        botToken: typeof d.bot_token === 'string' ? d.bot_token : (typeof d.token === 'string' ? d.token : ''),
        clientId: typeof d.client_id === 'string' ? d.client_id : '',
        guildIds: toCsv(d.guild_ids),
        allowedUsers: toCsv(d.allowed_users),
        allowAllUsers: Boolean(d.allow_all_users),
        allowedRoles: toCsv(d.allowed_roles),
        allowedChannels: toCsv(d.allowed_channels),
        freeResponseChannels: toCsv(d.free_response_channels),
        homeChannel: typeof d.home_channel === 'string' ? d.home_channel : '',
        requireMention: d.require_mention !== undefined ? Boolean(d.require_mention) : true,
        autoThread: d.auto_thread !== undefined ? Boolean(d.auto_thread) : true,
        ignoreNoMention: d.ignore_no_mention !== undefined ? Boolean(d.ignore_no_mention) : true,
        proxy: typeof d.proxy === 'string' ? d.proxy : '',
        commandSyncPolicy: typeof d.command_sync_policy === 'string' ? d.command_sync_policy : '',
        webhookUrl:
          typeof d.webhook_url === 'string'
            ? d.webhook_url
            : typeof d.webhookUrl === 'string'
            ? d.webhookUrl
            : '',
      },
    };
  }
  if (raw.channels?.discord && typeof raw.channels.discord === 'object' && !Array.isArray(raw.channels.discord)) {
    const rawDc = raw.channels.discord;
    const isDirectConfig =
      'enabled' in rawDc || 'bot_token' in rawDc || 'botToken' in rawDc || 'token' in rawDc || 'guild_ids' in rawDc;
    const aliasEntry = isDirectConfig
      ? rawDc
      : (v4.boundDiscordAlias && rawDc[v4.boundDiscordAlias] && typeof rawDc[v4.boundDiscordAlias] === 'object'
          ? rawDc[v4.boundDiscordAlias]
          : rawDc.main && typeof rawDc.main === 'object'
          ? rawDc.main
          : rawDc.discord && typeof rawDc.discord === 'object'
          ? rawDc.discord
          : Object.values(rawDc).find((v: any) => v && typeof v === 'object' && !Array.isArray(v)));
    if (aliasEntry && typeof aliasEntry === 'object') {
      const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
      const d = aliasEntry as Record<string, any>;
      normalized.channels = {
        ...(normalized.channels || {}),
        discord: {
          ...(normalized.channels?.discord || {}),
          enabled: Boolean(d.enabled),
          botToken:
            typeof d.bot_token === 'string'
              ? d.bot_token
              : typeof d.botToken === 'string'
              ? d.botToken
              : typeof d.token === 'string'
              ? d.token
              : '',
          clientId: typeof d.client_id === 'string' ? d.client_id : String(normalized.channels?.discord?.clientId || ''),
          guildIds: toCsv(d.guild_ids ?? d.guildIds),
          allowedChannels: toCsv(d.channel_ids ?? d.allowed_channels),
          allowedUsers: toCsv(d.allowed_users ?? d.allowedUsers),
          requireMention:
            d.mention_only !== undefined
              ? Boolean(d.mention_only)
              : d.require_mention !== undefined
              ? Boolean(d.require_mention)
              : true,
        },
      };
    }
  }
  if (raw.channels?.telegram && typeof raw.channels.telegram === 'object' && !Array.isArray(raw.channels.telegram)) {
    const rawTg = raw.channels.telegram;
    const isDirectTg = 'enabled' in rawTg || 'bot_token' in rawTg || 'botToken' in rawTg || 'token' in rawTg;
    const tgEntry = isDirectTg
      ? rawTg
      : (v4.boundTelegramAlias && rawTg[v4.boundTelegramAlias] && typeof rawTg[v4.boundTelegramAlias] === 'object'
          ? rawTg[v4.boundTelegramAlias]
          : rawTg.main && typeof rawTg.main === 'object'
          ? rawTg.main
          : Object.values(rawTg).find((v: any) => v && typeof v === 'object' && !Array.isArray(v)));
    if (tgEntry && typeof tgEntry === 'object') {
      const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
      const t = tgEntry as Record<string, any>;
      normalized.channels = {
        ...(normalized.channels || {}),
        telegram: {
          ...(normalized.channels?.telegram || {}),
          enabled: t.enabled !== undefined ? Boolean(t.enabled) : true,
          botToken: typeof t.bot_token === 'string' ? t.bot_token : (typeof t.token === 'string' ? t.token : ''),
          allowedUsers: toCsv(t.allowed_users ?? t.allowedUsers),
          mode: typeof t.mode === 'string' ? t.mode : 'polling',
        },
      };
    }
  }
  if (raw.channel_list && typeof raw.channel_list === 'object' && !Array.isArray(raw.channel_list)) {
    const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
    const dc = raw.channel_list.discord;
    const tg = raw.channel_list.telegram;
    if (dc && typeof dc === 'object' && !normalized.channels?.discord) {
      normalized.channels = {
        ...(normalized.channels || {}),
        discord: {
          enabled: Boolean(dc.enabled),
          botToken: typeof dc.settings?.token === 'string' ? dc.settings.token : '',
          clientId: '',
          guildIds: '',
          allowedUsers: toCsv(dc.allow_from),
          requireMention: dc.settings?.mention_only !== undefined ? Boolean(dc.settings.mention_only) : false,
        },
      };
    }
    if (tg && typeof tg === 'object' && !normalized.channels?.telegram) {
      normalized.channels = {
        ...(normalized.channels || {}),
        telegram: {
          enabled: Boolean(tg.enabled),
          botToken: typeof tg.settings?.token === 'string' ? tg.settings.token : '',
          allowedUsers: toCsv(tg.allow_from),
          mode: 'polling',
        },
      };
    }
  }
  if (raw.agents?.entries?.openclaw && !normalized.system) {
    normalized.system = {
      agentName: raw.agents.entries.openclaw.name || 'OpenClaw Gateway',
      systemPrompt: raw.agents.entries.openclaw.description || '',
    };
  }
  if (v4.isV4 && v4.storage) {
    normalized.storage = {
      ...(raw.storage && typeof raw.storage === 'object' ? raw.storage : {}),
      memoryBackend: v4.storage.memoryBackend || 'everos',
      ...v4.storage,
    };
  } else if (raw.storage && typeof raw.storage === 'object') {
    const rawCacheMb = raw.storage.embeddingCacheSizeMb ?? raw.storage.embedding_cache_size_mb;
    const parsedCacheMb = rawCacheMb !== undefined ? Number(rawCacheMb) : undefined;
    normalized.storage = {
      ...raw.storage,
      memoryBackend: raw.storage.memoryBackend || raw.storage.memory_backend || 'everos',
      dbPath: raw.storage.dbPath || raw.storage.db_path,
      autoSummarizeInterval: raw.storage.autoSummarizeInterval ?? raw.storage.auto_summarize_interval,
      maxHistoryTurns: raw.storage.maxHistoryTurns ?? raw.storage.max_history_turns,
      vectorDbUrl: raw.storage.vectorDbUrl ?? raw.storage.vector_db_url,
      ...(parsedCacheMb !== undefined && Number.isFinite(parsedCacheMb)
        ? { embeddingCacheSizeMb: Math.max(16, Math.min(4096, Math.round(parsedCacheMb))) }
        : {}),
    };
  }

  return normalized;
}

export function parseNativeConfigToSchema(
  agentId: string,
  content: string,
  format: 'json' | 'yaml' | 'toml'
): Partial<AgentFullConfig> & Record<string, any> {
  let result: any;

  if (format === 'json') {
    result = parseSimpleJSON(content);
  } else if (format === 'yaml') {
    result = parseSimpleYAML(content);
  } else if (format === 'toml') {
    result = parseSimpleTOML(content);
  }

  return normalizeParsedSchema(result, agentId);
}

export function enhanceConfigWithNative(
  baseConfig: Partial<AgentFullConfig>,
  nativeContent: string,
  format: 'yaml' | 'toml' | 'json' = 'yaml',
  agentId: string = 'hermes-agent',
  _openclawFormatVersion?: 'v1' | 'v2'
): any {
  const enhanced: any = JSON.parse(JSON.stringify(baseConfig || {}));
  const parsedNative = parseNativeConfigToSchema(agentId, nativeContent, format);

  const newModel: Record<string, any> = {};
  if (parsedNative?.model) {
    for (const [k, v] of Object.entries(parsedNative.model)) {
      if (v !== undefined && v !== '') {
        newModel[k] = v;
      }
    }
  }

  // Handle combined "provider:model" shorthand if provider wasn't explicitly set
  if (
    typeof newModel.model === 'string' &&
    !newModel.provider &&
    newModel.model.includes(':') &&
    !newModel.model.endsWith(':latest') &&
    !newModel.model.endsWith(':16b') &&
    !newModel.model.endsWith(':7b') &&
    !newModel.model.endsWith(':8b')
  ) {
    const idx = newModel.model.indexOf(':');
    const prefix = newModel.model.slice(0, idx);
    if (['openai', 'anthropic', 'gemini', 'deepseek', 'groq', 'mistral', 'ollama', 'openrouter', 'custom'].includes(prefix)) {
      newModel.provider = prefix;
      newModel.model = newModel.model.slice(idx + 1);
    }
  }

  enhanced.model = {
    ...(baseConfig.model || {}),
    ...newModel,
  };

  if (parsedNative?.system) {
    enhanced.system = {
      ...(baseConfig.system || {}),
      ...Object.fromEntries(Object.entries(parsedNative.system).filter(([, v]) => v !== undefined && v !== '')),
    };
  }

  return enhanced;
}

export function generateHermesYaml(cfg: Partial<AgentFullConfig> | any, existingYaml?: string): string {
  const m = cfg?.model || {};
  const sys = cfg?.system || {};
  const moa = cfg?.moa || {};
  const sec = cfg?.security || {};
  const sto = cfg?.storage || {};
  const env = cfg?.customEnv || {};
  const fb = cfg?.fallback || {};

  const rawModel = m.default || m.model || 'gemma4-soul:latest';
  const model = rawModel === 'default' || rawModel === 'latest' ? 'gemma4-soul:latest' : rawModel;
  const rawProvider = m.provider || 'custom';
  const isOllamaLocal =
    rawProvider === 'ollama' ||
    (rawProvider === 'custom' && (m.baseUrl?.includes('192.168.1.49') || m.baseUrl === 'http://192.168.1.49:11434'));
  const finalProvider = isOllamaLocal ? 'custom' : rawProvider;
  const finalApiKey = m.apiKey || '';
  const finalBaseUrl = m.baseUrl || (isOllamaLocal ? 'http://192.168.1.49:11434' : '');
  const finalBaseUrlV1 = finalBaseUrl
    ? (finalBaseUrl.endsWith('/v1') ? finalBaseUrl : `${finalBaseUrl}/v1`)
    : '';

  const proposers: string[] = Array.isArray(moa.proposerModels) && moa.proposerModels.length > 0
    ? moa.proposerModels
    : ['gemma4-soul:latest', 'deepseek-coder-v2:16b', 'qwen2-5-coder-7b-32k:latest'];

  const refModelsYaml = proposers
    .map(p => `      - provider: ${finalProvider}\n        model: ${p}\n        enabled: true`)
    .join('\n');

  const aggModel = moa.aggregatorModel || model;
  const fbProvider = fb.provider || fb.fallbackProvider || 'openrouter';
  const fbModel = fb.model || fb.fallbackModel || 'anthropic/claude-3.7-sonnet';
  const fbBaseUrl = fb.baseUrl || 'https://openrouter.ai/api/v1';

  let existingDoc: Record<string, any> | null = null;
  if (existingYaml && existingYaml.trim()) {
    try {
      const parsedDoc = YAML.load(existingYaml);
      if (parsedDoc && typeof parsedDoc === 'object' && !Array.isArray(parsedDoc)) {
        existingDoc = parsedDoc as Record<string, any>;
      }
    } catch {
      // Ignore unparseable existing YAML when regenerating from structured state
    }
  }
  const existingEnv =
    existingDoc?.env && typeof existingDoc.env === 'object' && !Array.isArray(existingDoc.env)
      ? (existingDoc.env as Record<string, unknown>)
      : {};
  const existingMcpServers =
    existingDoc?.mcp_servers && typeof existingDoc.mcp_servers === 'object' && !Array.isArray(existingDoc.mcp_servers)
      ? { ...(existingDoc.mcp_servers as Record<string, any>) }
      : {};

  const everosActive = (sto.memoryBackend ?? 'everos') === 'everos' || Boolean(sto.syncWithEverOS);
  const rawStorageUrl = typeof sto.vectorDbUrl === 'string' ? sto.vectorDbUrl.trim().replace(/\/+$/, '') : '';
  const rawCustomUrl = typeof env.EVEROS_BASE_URL === 'string' ? String(env.EVEROS_BASE_URL).trim().replace(/\/+$/, '') : '';
  const rawExistingUrl =
    typeof existingEnv.EVEROS_BASE_URL === 'string' ? existingEnv.EVEROS_BASE_URL.trim().replace(/\/+$/, '') : '';
  const everosUrl =
    (rawStorageUrl && rawStorageUrl !== 'http://everos:8888'
      ? rawStorageUrl
      : rawCustomUrl || rawStorageUrl || rawExistingUrl || 'http://everos:8888') || 'http://everos:8888';
  const everosUserId = String(env.EVEROS_USER_ID || existingEnv.EVEROS_USER_ID || 'hermes').trim() || 'hermes';
  const everosTransport =
    String(env.EVEROS_MCP_TRANSPORT || existingEnv.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';

  const mergedEnv: Record<string, unknown> = {
    ...existingEnv,
    ...env,
    ...(everosActive
      ? {
          EVEROS_BASE_URL: everosUrl,
          EVEROS_USER_ID: everosUserId,
          EVEROS_MCP_TRANSPORT: everosTransport,
        }
      : {}),
  };

  const envLines = Object.entries(mergedEnv)
    .map(([k, v]) => `  ${k}: "${String(v ?? '').replace(/"/g, '\\"')}"`)
    .join('\n');

  const discord = cfg?.channels?.discord || {};
  const splitIds = (raw: unknown): string[] =>
    String(raw || '')
      .split(/[,\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
  const formatYamlList = (key: string, items: string[]): string =>
    items.length > 0
      ? `  ${key}:\n${items.map(id => `    - "${id.replace(/"/g, '\\"')}"`).join('\n')}\n`
      : '';

  const discordBlock = `discord:
  enabled: ${Boolean(discord.enabled)}
  require_mention: ${discord.requireMention !== false}
  auto_thread: ${discord.autoThread !== false}
  ignore_no_mention: ${discord.ignoreNoMention !== false}${discord.allowAllUsers ? `\n  allow_all_users: true` : ''}${discord.homeChannel ? `\n  home_channel: "${String(discord.homeChannel).trim().replace(/"/g, '\\"')}"` : ''}${discord.commandSyncPolicy ? `\n  command_sync_policy: "${String(discord.commandSyncPolicy).trim().replace(/"/g, '\\"')}"` : ''}${discord.webhookUrl ? `\n  webhook_url: "${String(discord.webhookUrl).trim().replace(/"/g, '\\"')}"` : ''}
${formatYamlList('allowed_users', splitIds(discord.allowedUsers))}${formatYamlList('allowed_channels', splitIds(discord.allowedChannels))}${formatYamlList('allowed_roles', splitIds(discord.allowedRoles))}${formatYamlList('free_response_channels', splitIds(discord.freeResponseChannels))}`.trimEnd();

  if (everosActive) {
    const prevEveros =
      existingMcpServers.everos &&
      typeof existingMcpServers.everos === 'object' &&
      !Array.isArray(existingMcpServers.everos)
        ? existingMcpServers.everos
        : null;
    const isHttpEveros = prevEveros?.transport === 'http' || (Boolean(prevEveros?.url) && !prevEveros?.command);
    if (isHttpEveros && prevEveros) {
      existingMcpServers.everos = {
        ...prevEveros,
        enabled: prevEveros.enabled !== false,
        env: {
          ...(prevEveros.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
          EVEROS_BASE_URL: everosUrl,
          EVEROS_USER_ID: everosUserId,
        },
      };
    } else {
      existingMcpServers.everos = {
        ...(prevEveros || {}),
        enabled: prevEveros?.enabled !== false,
        transport: 'stdio',
        command: prevEveros?.command || 'everos-mcp',
        args: Array.isArray(prevEveros?.args) ? prevEveros.args : [],
        env: {
          ...(prevEveros?.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
          EVEROS_BASE_URL: everosUrl,
          EVEROS_USER_ID: everosUserId,
          EVEROS_MCP_TRANSPORT: everosTransport,
        },
      };
    }
  }

  let preservedMcpBlock = '';
  if (Object.keys(existingMcpServers).length > 0) {
    preservedMcpBlock = `\n${YAML.dump({ mcp_servers: existingMcpServers }, { lineWidth: -1, noRefs: true }).trimEnd()}\n`;
  }

  return `version: "${cfg?.version || '1.0.0'}"
agent_id: "${cfg?.agentId || 'hermes-agent'}"
agent_name: "${sys.agentName || 'Hermes Code Assistant'}"
persona: "${sys.personaName || 'Hermes Prime'}"
system_preset: "${sys.preset || 'engineer'}"
system_prompt: "${String(sys.systemPrompt || '').replace(/"/g, '\\"')}"

model:
  provider: ${finalProvider}
  model: "${model}"
  default: "${model}"
  apiKey: "${String(finalApiKey).replace(/"/g, '\\"')}"
  temperature: ${m.temperature ?? 0.3}
  reasoningEffort: "${m.reasoningEffort || 'high'}"
  maxTokens: ${m.maxTokens ?? 8192}
  contextWindow: ${m.contextWindow ?? 200000}
  baseUrl: "${finalBaseUrl}"
  base_url: "${finalBaseUrlV1}"
  topP: ${m.topP ?? 0.95}

fallback:
  enabled: ${fb.enabled ?? true}
  strategy: "${fb.strategy || 'on_offline'}"
  target_agent_id: "${fb.targetAgentId || 'zeroclaw'}"
  latency_threshold_ms: ${fb.latencyThresholdMs ?? 3000}
  provider: "${fbProvider}"
  model: "${fbModel}"
  base_url: "${fbBaseUrl}"
  use_proxy: ${fb.useProxy !== false}

${discordBlock}

security:
  sandbox_mode: "${sec.sandboxMode || 'docker_isolated'}"
  max_execution_time_sec: ${sec.maxExecutionTimeSec ?? 120}
  block_network_access: ${sec.blockNetworkAccess ?? false}
  require_approval_for_commands: ${sec.requireApprovalForCommands ?? false}

storage:
  memory_backend: "${sto.memoryBackend || 'everos'}"
  db_path: "${sto.dbPath || '/data/everos/memories'}"
  auto_summarize_interval: ${sto.autoSummarizeInterval ?? 25}
  max_history_turns: ${sto.maxHistoryTurns ?? 100}
  vector_db_url: "${everosUrl}"
  embedding_cache_size_mb: ${sto.embeddingCacheSizeMb ?? 256}

moa:
  enabled: ${moa.enabled ?? true}
  rounds: ${moa.rounds ?? 2}
  temperature_spread: ${moa.temperatureSpread ?? 0.3}
  consensus_threshold: ${moa.consensusThreshold ?? 0.85}
  aggregator:
    provider: ${finalProvider}
    model: "${aggModel}"
  reference_models:
${refModelsYaml}
${preservedMcpBlock}
env:
${envLines || '  HERMES_LOG_LEVEL: "INFO"'}
`;
}

export function resolveZeroClawIntVersion(cfgVersion: unknown): number {
  if (typeof cfgVersion === 'number' && Number.isInteger(cfgVersion) && cfgVersion > 0) {
    return cfgVersion;
  }
  if (typeof cfgVersion === 'string') {
    const trimmed = cfgVersion.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = parseInt(trimmed, 10);
      if (parsed > 0) return parsed;
    }
  }
  return 4;
}

function formatTomlLiteral(val: unknown): string {
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '0';
  if (Array.isArray(val)) {
    return `[${val.map((item) => JSON.stringify(String(item))).join(', ')}]`;
  }
  return JSON.stringify(String(val ?? ''));
}

function upsertTomlSectionKeys(
  rawLines: string[],
  sectionName: string,
  entries: Array<[string, unknown]>
): string[] {
  if (entries.length === 0) return rawLines;
  const lines = [...rawLines];
  const headerRe = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/;
  const keyRe = /^\s*([A-Za-z0-9_-]+)\s*=/;

  let secStart = -1;
  let secEnd = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const m = headerRe.exec(lines[i]);
    if (m) {
      const name = m[1].trim();
      if (secStart === -1 && name === sectionName) {
        secStart = i;
      } else if (secStart !== -1) {
        secEnd = i;
        break;
      }
    }
  }

  if (secStart === -1) {
    if (lines.length > 0 && lines[lines.length - 1].trim() !== '') {
      lines.push('');
    }
    lines.push(`[${sectionName}]`);
    for (const [k, v] of entries) {
      lines.push(`${k} = ${formatTomlLiteral(v)}`);
    }
    return lines;
  }

  const updateMap = new Map<string, string>(
    entries.map(([k, v]) => [k, `${k} = ${formatTomlLiteral(v)}`])
  );
  const replaced = new Set<string>();

  for (let i = secStart + 1; i < secEnd; i += 1) {
    const km = keyRe.exec(lines[i]);
    if (km && updateMap.has(km[1])) {
      lines[i] = updateMap.get(km[1])!;
      replaced.add(km[1]);
    }
  }

  const missingLines: string[] = [];
  for (const [k] of entries) {
    if (!replaced.has(k)) {
      missingLines.push(updateMap.get(k)!);
    }
  }
  if (missingLines.length > 0) {
    let insertAt = secEnd;
    while (insertAt > secStart + 1 && lines[insertAt - 1].trim() === '') {
      insertAt -= 1;
    }
    lines.splice(insertAt, 0, ...missingLines);
  }
  return lines;
}

function formatTomlInlineTable(obj: Record<string, string>): string {
  const inner = Object.entries(obj)
    .map(([k, v]) => `${k} = ${JSON.stringify(String(v ?? ''))}`)
    .join(', ');
  return `{ ${inner} }`;
}

function upsertZeroClawEverosMcpServer(
  rawLines: string[],
  parsed: any,
  everosUrl: string,
  everosUserId = 'zeroclaw',
  everosTransport = 'stdio'
): string[] {
  const lines = [...rawLines];
  const anyHeaderRe = /^\s*\[+[^\]]+\]+\s*(?:#.*)?$/;
  const mcpServerHeaderRe = /^\s*\[\[mcp\.servers\]\]\s*(?:#.*)?$/;
  const nameRe = /^\s*name\s*=\s*["']([^"']+)["']/;

  const existingServers: any[] = Array.isArray(parsed?.mcp?.servers) ? parsed.mcp.servers : [];
  const parsedEveros = existingServers.find((s) => s && typeof s === 'object' && String(s.name || '') === 'everos') || null;
  const parsedEnv: Record<string, string> = {};
  if (parsedEveros?.env && typeof parsedEveros.env === 'object' && !Array.isArray(parsedEveros.env)) {
    for (const [k, v] of Object.entries(parsedEveros.env)) {
      parsedEnv[k] = String(v ?? '');
    }
  }

  let matchStart = -1;
  let matchEnd = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    if (!mcpServerHeaderRe.test(lines[i])) continue;
    let blockEnd = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (anyHeaderRe.test(lines[j])) {
        blockEnd = j;
        break;
      }
    }
    const isEveros = lines.slice(i + 1, blockEnd).some((ln) => {
      const m = nameRe.exec(ln);
      return Boolean(m && m[1] === 'everos');
    });
    if (isEveros) {
      matchStart = i;
      matchEnd = blockEnd;
      break;
    }
  }

  const isHttp =
    parsedEveros?.transport === 'http' ||
    (Boolean(parsedEveros?.url) && !parsedEveros?.command) ||
    (matchStart !== -1 &&
      lines.slice(matchStart + 1, matchEnd).some((ln) => /^\s*transport\s*=\s*["']http["']/.test(ln)));

  const nextEnv: Record<string, string> = {
    ...parsedEnv,
    EVEROS_BASE_URL: everosUrl,
    EVEROS_USER_ID: everosUserId,
    ...(isHttp ? {} : { EVEROS_MCP_TRANSPORT: String(parsedEnv.EVEROS_MCP_TRANSPORT || everosTransport || 'stdio') }),
  };

  if (matchStart !== -1) {
    if (!isHttp) {
      const hasTransport = lines.slice(matchStart + 1, matchEnd).some((ln) => /^\s*transport\s*=/.test(ln));
      const hasCommand = lines.slice(matchStart + 1, matchEnd).some((ln) => /^\s*command\s*=/.test(ln));
      const extraHead: string[] = [];
      if (!hasTransport) extraHead.push('transport = "stdio"');
      if (!hasCommand) extraHead.push('command = "everos-mcp"', 'args = []');
      if (extraHead.length > 0) {
        let headInsert = matchEnd;
        while (headInsert > matchStart + 1 && lines[headInsert - 1].trim() === '') headInsert -= 1;
        lines.splice(headInsert, 0, ...extraHead);
        matchEnd += extraHead.length;
      }
    }

    const envLineIdx = lines.findIndex((ln, idx) => idx > matchStart && idx < matchEnd && /^\s*env\s*=/.test(ln));
    if (envLineIdx !== -1) {
      lines[envLineIdx] = `env = ${formatTomlInlineTable(nextEnv)}`;
      return lines;
    }

    // Check if `[mcp.servers.env]` directly follows this block
    if (matchEnd < lines.length && /^\s*\[mcp\.servers\.env\]\s*(?:#.*)?$/.test(lines[matchEnd])) {
      let subEnd = lines.length;
      for (let k = matchEnd + 1; k < lines.length; k += 1) {
        if (anyHeaderRe.test(lines[k])) {
          subEnd = k;
          break;
        }
      }
      const keyRe = /^\s*([A-Za-z0-9_-]+)\s*=/;
      const needed = new Map<string, string>(
        Object.entries(nextEnv).map(([k, v]) => [k, `${k} = ${JSON.stringify(v)}`])
      );
      for (let k = matchEnd + 1; k < subEnd; k += 1) {
        const km = keyRe.exec(lines[k]);
        if (km && needed.has(km[1])) {
          lines[k] = needed.get(km[1])!;
          needed.delete(km[1]);
        }
      }
      if (needed.size > 0) {
        let subInsert = subEnd;
        while (subInsert > matchEnd + 1 && lines[subInsert - 1].trim() === '') subInsert -= 1;
        lines.splice(subInsert, 0, ...Array.from(needed.values()));
      }
      return lines;
    }

    let insertAt = matchEnd;
    while (insertAt > matchStart + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;
    lines.splice(insertAt, 0, `env = ${formatTomlInlineTable(nextEnv)}`);
    return lines;
  }

  const newBlock = [
    '[[mcp.servers]]',
    'name = "everos"',
    'transport = "stdio"',
    'command = "everos-mcp"',
    'args = []',
    `env = ${formatTomlInlineTable(nextEnv)}`,
  ];
  const onboardIdx = lines.findIndex((ln) => /^\s*\[onboard_state\]\s*(?:#.*)?$/.test(ln));
  if (onboardIdx !== -1) {
    const prefixBlank = onboardIdx > 0 && lines[onboardIdx - 1].trim() === '' ? [] : [''];
    lines.splice(onboardIdx, 0, ...prefixBlank, ...newBlock, '');
    return lines;
  }
  if (lines.length > 0 && lines[lines.length - 1].trim() !== '') {
    lines.push('');
  }
  lines.push(...newBlock);
  return lines;
}

export function mergeZeroClawTomlConfig(
  existingToml: string,
  cfg: Partial<AgentFullConfig> | any,
  options: { preserveSecrets?: boolean } = {}
): string {
  let parsed: any;
  try {
    parsed = TOML.parse(existingToml);
  } catch {
    return generateZeroClawToml(cfg);
  }
  const v4 = extractZeroClawV4Fields(parsed);
  if (!v4.isV4) {
    return generateZeroClawToml(cfg);
  }

  const preserveSecrets = options.preserveSecrets ?? true;
  let lines = existingToml.split(/\r?\n/);

  const agentAlias = v4.agentAlias || 'main';
  const curRefSplit = splitZeroClawProviderRef(v4.modelProviderRef);
  const curFamily = curRefSplit?.family || v4.provider || 'ollama';
  const curAlias = curRefSplit?.alias || 'default';

  const m = cfg?.model;
  if (m && typeof m === 'object') {
    const targetFamily = String(m.provider || curFamily || 'ollama').trim();
    let targetAlias = curAlias;
    if (targetFamily !== curFamily) {
      const existingFam = parsed?.providers?.models?.[targetFamily];
      if (existingFam && typeof existingFam === 'object' && !Array.isArray(existingFam)) {
        const firstSub = Object.entries(existingFam).find(
          ([, v]) => v && typeof v === 'object' && !Array.isArray(v)
        );
        targetAlias = firstSub ? firstSub[0] : 'default';
      } else {
        targetAlias = 'default';
      }
      lines = upsertTomlSectionKeys(lines, `agents.${agentAlias}`, [
        ['model_provider', `${targetFamily}.${targetAlias}`],
      ]);
    }

    const modelEntries: Array<[string, unknown]> = [];
    if (typeof m.model === 'string' && m.model.trim()) {
      modelEntries.push(['model', m.model.trim()]);
    }
    if (typeof m.baseUrl === 'string' && m.baseUrl.trim()) {
      modelEntries.push(['uri', m.baseUrl.trim()]);
    }
    const rawKey = typeof m.apiKey === 'string' ? m.apiKey.trim() : '';
    const existingModelKey = String(parsed?.providers?.models?.[targetFamily]?.[targetAlias]?.api_key || '').trim();
    if (rawKey) {
      if (!preserveSecrets && !rawKey.startsWith('env:')) {
        modelEntries.push(['api_key', rawKey]);
      } else if (rawKey.startsWith('env:') && (!existingModelKey || existingModelKey.startsWith('env:'))) {
        modelEntries.push(['api_key', rawKey]);
      }
    }
    if (m.temperature !== undefined && Number.isFinite(Number(m.temperature))) {
      modelEntries.push(['temperature', Number(m.temperature)]);
    }
    if (m.maxTokens !== undefined && Number.isFinite(Number(m.maxTokens))) {
      modelEntries.push(['max_tokens', Math.round(Number(m.maxTokens))]);
    }
    if (m.contextWindow !== undefined && Number.isFinite(Number(m.contextWindow))) {
      const ctxVal = Math.round(Number(m.contextWindow));
      modelEntries.push(['context_window', ctxVal]);
      if (targetFamily.toLowerCase() === 'ollama') {
        modelEntries.push(['num_ctx', ctxVal]);
      }
    }

    const fb = cfg?.fallback;
    if (fb && typeof fb === 'object') {
      if (fb.enabled && (fb.provider || fb.fallbackProvider) && (fb.model || fb.fallbackModel)) {
        const fbFamily = String(fb.provider || fb.fallbackProvider).trim();
        const fbResolved = lookupZeroClawModelProvider(parsed?.providers?.models, `${fbFamily}.default`);
        const fbAlias = fbResolved && fbResolved.family === fbFamily ? fbResolved.alias : 'default';
        const fbRef = `${fbFamily}.${fbAlias}`;
        modelEntries.push(['fallback', [fbRef]]);
        const fbEntries: Array<[string, unknown]> = [
          ['model', String(fb.model || fb.fallbackModel).trim()],
        ];
        if (typeof fb.baseUrl === 'string' && fb.baseUrl.trim()) {
          fbEntries.push(['uri', fb.baseUrl.trim()]);
        }
        lines = upsertTomlSectionKeys(lines, `providers.models.${fbFamily}.${fbAlias}`, fbEntries);
      } else if (fb.enabled === false && parsed?.providers?.models?.[targetFamily]?.[targetAlias]?.fallback) {
        modelEntries.push(['fallback', []]);
      }
    }

    lines = upsertTomlSectionKeys(lines, `providers.models.${targetFamily}.${targetAlias}`, modelEntries);
  }

  const sto = cfg?.storage;
  if (sto && typeof sto === 'object') {
    const rawBackend = String(sto.memoryBackend || '').trim();
    const existingMemBackend = String(parsed?.memory?.backend || '').trim();
    const existingDotAlias = existingMemBackend.includes('.') ? existingMemBackend.split('.')[1] : '';
    const existingBase = existingMemBackend.includes('.') ? existingMemBackend.split('.')[0] : existingMemBackend;

    const memEntries: Array<[string, unknown]> = [];
    if (rawBackend) {
      const nextBackendVal =
        rawBackend === existingBase && existingMemBackend
          ? existingMemBackend
          : rawBackend === 'sqlite' || rawBackend === 'markdown'
          ? `${rawBackend}.default`
          : rawBackend;
      memEntries.push(['backend', nextBackendVal]);
    }
    if (typeof sto.embeddingModel === 'string' && sto.embeddingModel.trim()) {
      memEntries.push(['embedding_model', sto.embeddingModel.trim()]);
    }
    if (sto.embeddingCacheSizeMb !== undefined && Number.isFinite(Number(sto.embeddingCacheSizeMb))) {
      memEntries.push(['embedding_cache_size_mb', Math.max(16, Math.min(4096, Math.round(Number(sto.embeddingCacheSizeMb))))]);
    }
    if (memEntries.length > 0) {
      lines = upsertTomlSectionKeys(lines, 'memory', memEntries);
    }

    const activeBackend = rawBackend || existingBase;
    if (activeBackend) {
      const hasPluginTable = Boolean(parsed?.memory?.plugins?.[activeBackend]);
      const usesPluginTable = hasPluginTable || ['mem0', 'everos', 'chroma', 'redis'].includes(activeBackend);
      if (usesPluginTable) {
        const pluginEntries: Array<[string, unknown]> = [['enabled', true]];
        if (typeof sto.vectorDbUrl === 'string' && sto.vectorDbUrl.trim()) {
          pluginEntries.push(['api_uri', sto.vectorDbUrl.trim()]);
        }
        if (typeof sto.dbPath === 'string' && sto.dbPath.trim()) {
          pluginEntries.push(['db_path', sto.dbPath.trim()]);
        }
        if (sto.autoSummarizeInterval !== undefined && Number.isFinite(Number(sto.autoSummarizeInterval))) {
          pluginEntries.push(['auto_summarize_interval', Math.round(Number(sto.autoSummarizeInterval))]);
        }
        if (sto.maxHistoryTurns !== undefined && Number.isFinite(Number(sto.maxHistoryTurns))) {
          pluginEntries.push(['max_history_turns', Math.round(Number(sto.maxHistoryTurns))]);
        }
        lines = upsertTomlSectionKeys(lines, `memory.plugins.${activeBackend}`, pluginEntries);
      } else {
        const storAlias = existingDotAlias || 'default';
        const storEntries: Array<[string, unknown]> = [];
        if (typeof sto.dbPath === 'string' && sto.dbPath.trim()) {
          storEntries.push(['db_path', sto.dbPath.trim()]);
        }
        if (typeof sto.vectorDbUrl === 'string' && sto.vectorDbUrl.trim()) {
          storEntries.push(['url', sto.vectorDbUrl.trim()]);
        }
        if (storEntries.length > 0) {
          lines = upsertTomlSectionKeys(lines, `storage.${activeBackend}.${storAlias}`, storEntries);
        }
      }
    }

    const customEnv = cfg?.customEnv && typeof cfg.customEnv === 'object' ? cfg.customEnv : {};
    const everosActive = activeBackend === 'everos' || Boolean(sto.syncWithEverOS);
    if (everosActive) {
      const rawStorUrl = typeof sto.vectorDbUrl === 'string' ? sto.vectorDbUrl.trim().replace(/\/+$/, '') : '';
      const rawEnvUrl = typeof customEnv.EVEROS_BASE_URL === 'string' ? customEnv.EVEROS_BASE_URL.trim().replace(/\/+$/, '') : '';
      const existingPluginUrl = String(parsed?.memory?.plugins?.everos?.api_uri || '').trim().replace(/\/+$/, '');
      const everosTransport = String(customEnv.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';
      const isHttpMcpUrl = (u: string) => /\/mcp$/i.test(u) || /:\/\/everos-mcp(?::|\/|$)/i.test(u);
      const safeStorUrl = everosTransport === 'stdio' && isHttpMcpUrl(rawStorUrl) ? '' : rawStorUrl;
      const safeEnvUrl = everosTransport === 'stdio' && isHttpMcpUrl(rawEnvUrl) ? '' : rawEnvUrl;
      const safePluginUrl = everosTransport === 'stdio' && isHttpMcpUrl(existingPluginUrl) ? '' : existingPluginUrl;
      const everosUrl =
        (safeStorUrl && safeStorUrl !== 'http://everos:8888'
          ? safeStorUrl
          : safeEnvUrl || safeStorUrl || safePluginUrl || 'http://everos:8888') || 'http://everos:8888';
      const everosUserId = String(customEnv.EVEROS_USER_ID || 'zeroclaw').trim() || 'zeroclaw';
      lines = upsertZeroClawEverosMcpServer(lines, parsed, everosUrl, everosUserId, everosTransport);
    }
  } else if (cfg?.customEnv && typeof cfg.customEnv === 'object') {
    const existingBase = String(parsed?.memory?.backend || '').split('.')[0].trim();
    if (existingBase === 'everos' || cfg.customEnv.EVEROS_BASE_URL || cfg.customEnv.EVEROS_USER_ID) {
      const everosUrl =
        String(cfg.customEnv.EVEROS_BASE_URL || parsed?.memory?.plugins?.everos?.api_uri || 'http://everos:8888')
          .trim()
          .replace(/\/+$/, '') || 'http://everos:8888';
      const everosUserId = String(cfg.customEnv.EVEROS_USER_ID || 'zeroclaw').trim() || 'zeroclaw';
      const everosTransport = String(cfg.customEnv.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';
      lines = upsertZeroClawEverosMcpServer(lines, parsed, everosUrl, everosUserId, everosTransport);
    }
  }

  const ch = cfg?.channels;
  if (ch?.discord && typeof ch.discord === 'object') {
    const dc = ch.discord;
    const hasExistingDc = Boolean(parsed?.channels?.discord);
    if (dc.enabled || hasExistingDc || dc.botToken || dc.guildIds || dc.allowedChannels) {
      const dcAlias =
        v4.boundDiscordAlias ||
        (parsed?.channels?.discord && typeof parsed.channels.discord === 'object'
          ? Object.keys(parsed.channels.discord).find(
              (k) => parsed.channels.discord[k] && typeof parsed.channels.discord[k] === 'object'
            )
          : undefined) ||
        'main';
      const existingDcObj = parsed?.channels?.discord?.[dcAlias] || {};
      const dcEntries: Array<[string, unknown]> = [['enabled', Boolean(dc.enabled)]];
      const rawTok = String(dc.botToken || '').trim();
      const existingDcTok = String(existingDcObj.bot_token || '').trim();
      if (rawTok) {
        if (!preserveSecrets && !rawTok.startsWith('env:')) {
          dcEntries.push(['bot_token', rawTok]);
        } else if (rawTok.startsWith('env:') && (!existingDcTok || existingDcTok.startsWith('env:'))) {
          dcEntries.push(['bot_token', rawTok]);
        }
      } else if (!existingDcTok) {
        dcEntries.push(['bot_token', 'env:ZEROCLAW_DISCORD_TOKEN']);
      }
      const guildIds = (Array.isArray(dc.guildIds)
        ? dc.guildIds
        : String(dc.guildIds || '').split(',')
      )
        .map((s: any) => String(s || '').trim())
        .filter((s: string) => Boolean(s) && s !== 'env:DISCORD_GUILD_ID');
      if (guildIds.length > 0 || Array.isArray(existingDcObj.guild_ids)) {
        dcEntries.push(['guild_ids', guildIds]);
      }
      const channelIds = (Array.isArray(dc.allowedChannels)
        ? dc.allowedChannels
        : String(dc.allowedChannels || '').split(',')
      )
        .map((s: any) => String(s || '').trim())
        .filter(Boolean);
      if (channelIds.length > 0) {
        dcEntries.push(['channel_ids', channelIds]);
      }
      const mentionKey = 'require_mention' in existingDcObj && !('mention_only' in existingDcObj)
        ? 'require_mention'
        : 'mention_only';
      if (dc.requireMention !== undefined) {
        dcEntries.push([mentionKey, Boolean(dc.requireMention)]);
      }
      lines = upsertTomlSectionKeys(lines, `channels.discord.${dcAlias}`, dcEntries);

      // Ensure active agent lists discord.<dcAlias> if enabled and channels array exists
      const existingAgentChannels: string[] = Array.isArray(parsed?.agents?.[agentAlias]?.channels)
        ? parsed.agents[agentAlias].channels.map(String)
        : [];
      const ref = `discord.${dcAlias}`;
      if (dc.enabled && existingAgentChannels.length > 0 && !existingAgentChannels.includes(ref)) {
        lines = upsertTomlSectionKeys(lines, `agents.${agentAlias}`, [
          ['channels', [...existingAgentChannels, ref]],
        ]);
      }
    }
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

export function generateZeroClawToml(
  cfg: Partial<AgentFullConfig> | any,
  existingNativeContent?: string
): string {
  if (typeof existingNativeContent === 'string' && existingNativeContent.trim()) {
    try {
      const parsedExisting = TOML.parse(existingNativeContent);
      if (extractZeroClawV4Fields(parsedExisting).isV4) {
        return mergeZeroClawTomlConfig(existingNativeContent, cfg, { preserveSecrets: true });
      }
    } catch {
      // Fall through to fresh v4 generation
    }
  }

  const m = cfg?.model || {};
  const sys = cfg?.system || {};
  const sec = cfg?.security || {};
  const sto = cfg?.storage || {};
  const ch = cfg?.channels || {};
  const fb = cfg?.fallback || {};

  const model = m.model || 'deepseek-r1';
  const provider = m.provider || 'deepseek';
  const apiKey = m.apiKey || '';
  const baseUrl = m.baseUrl || '';
  const temperature = m.temperature ?? 0.2;
  const maxTokens = m.maxTokens ?? 4096;
  const contextWindow = m.contextWindow ?? 64000;
  const rawIntVersion = resolveZeroClawIntVersion(cfg?.schema_version ?? cfg?.version);
  const intVersion = rawIntVersion >= 2 ? rawIntVersion : 4;

  const dc = ch.discord;
  const hasDiscord = Boolean(
    dc && (dc.enabled || dc.botToken || dc.guildIds || dc.allowedUsers || dc.allowedChannels || dc.webhookUrl)
  );
  const tgEnabled = ch.telegram?.enabled ?? true;
  const agentChannels: string[] = [];
  if (tgEnabled) agentChannels.push('telegram.main');
  if (hasDiscord) agentChannels.push('discord.main');
  if (agentChannels.length === 0) agentChannels.push('telegram.main');

  const fbProvider = String(fb.provider || fb.fallbackProvider || '').trim();
  const fbModel = String(fb.model || fb.fallbackModel || '').trim();
  const hasFallback = Boolean(fb.enabled && fbProvider && fbModel);

  const rawBackend = String(sto.memoryBackend || 'everos').trim();
  const memoryBackendRef =
    rawBackend === 'sqlite' || rawBackend === 'markdown' ? `${rawBackend}.default` : rawBackend;
  const cacheSizeMb = sto.embeddingCacheSizeMb ?? 64;
  const embeddingCacheEntries = Math.max(1000, Math.round(Number(cacheSizeMb) * 150));

  let tomlStr = `schema_version = ${intVersion}

[tools]
optional = ["*"]

[agents.main]
channels = ${JSON.stringify(agentChannels)}
model_provider = "${provider}.default"
risk_profile = "default"
runtime_profile = "default"

[risk_profiles.default]
level = "${sec.sandboxMode === 'unrestricted' ? 'full' : 'standard'}"
sandbox_enabled = ${sec.sandboxMode !== 'unrestricted'}
workspace_only = ${sec.sandboxMode === 'host_restricted'}
allowed_directories = ${JSON.stringify(sec.allowedDirectories || ['/var/zeroclaw/workspace'])}

[risk_profiles.default.delegation_policy]
mode = "allow"

[runtime_profiles.default]
agentic = true
max_context_tokens = ${contextWindow}
max_history_messages = ${sto.maxHistoryTurns ?? 40}
max_tool_iterations = 50
parallel_tools = true

[providers.models.${provider}.default]
model = ${JSON.stringify(model)}
temperature = ${temperature}
max_tokens = ${maxTokens}
context_window = ${contextWindow}
`;

  if (provider.toLowerCase() === 'ollama') {
    tomlStr += `num_ctx = ${contextWindow}\n`;
  }
  if (apiKey) {
    tomlStr += `api_key = ${JSON.stringify(apiKey)}\n`;
  }
  if (baseUrl) {
    tomlStr += `uri = ${JSON.stringify(baseUrl)}\n`;
  }
  if (hasFallback) {
    tomlStr += `fallback = ["${fbProvider}.default"]\n`;
    tomlStr += `\n[providers.models.${fbProvider}.default]\nmodel = ${JSON.stringify(fbModel)}\n`;
    if (fb.baseUrl) {
      tomlStr += `uri = ${JSON.stringify(fb.baseUrl)}\n`;
    }
  }

  tomlStr += `
[memory]
backend = ${JSON.stringify(memoryBackendRef)}
embedding_provider = ${JSON.stringify(sto.embeddingProvider || 'openai')}
embedding_model = ${JSON.stringify(sto.embeddingModel || 'text-embedding-3-small')}
embedding_cache_size = ${embeddingCacheEntries}
embedding_cache_size_mb = ${cacheSizeMb}
`;

  if (['mem0', 'everos', 'chroma', 'redis'].includes(rawBackend)) {
    tomlStr += `
[memory.plugins.${rawBackend}]
enabled = true
api_uri = ${JSON.stringify(sto.vectorDbUrl || 'http://everos:8888')}
db_path = ${JSON.stringify(sto.dbPath || `/data/${rawBackend}/memories/zeroclaw`)}
auto_summarize_interval = ${sto.autoSummarizeInterval ?? 50}
max_history_turns = ${sto.maxHistoryTurns ?? 40}
`;
  } else {
    tomlStr += `
[storage.${rawBackend}.default]
db_path = ${JSON.stringify(sto.dbPath || `/data/${rawBackend}/zeroclaw`)}
`;
  }

  const rawTgUsers = ch.telegram?.allowedUsers;
  const tgUsersList = (Array.isArray(rawTgUsers)
    ? rawTgUsers
    : String(rawTgUsers || '').split(',')
  )
    .map((s: any) => String(s || '').trim())
    .filter(Boolean);
  const safeTgUsers = tgUsersList.length > 0 ? tgUsersList : ['@edge_admin'];

  tomlStr += `
[channels.telegram.main]
enabled = ${tgEnabled}
bot_token = ${JSON.stringify(ch.telegram?.botToken || 'env:ZEROCLAW_TELEGRAM_TOKEN')}
allowed_users = ${JSON.stringify(safeTgUsers)}
`;

  if (hasDiscord && dc) {
    const rawTok = String(dc.botToken || '').trim();
    const safeTok = rawTok.startsWith('env:') ? rawTok : 'env:ZEROCLAW_DISCORD_TOKEN';
    const guildIds = (Array.isArray(dc.guildIds)
      ? dc.guildIds
      : String(dc.guildIds || '')
          .split(',')
          .map((s: string) => s.trim())
    ).filter((s: string) => Boolean(s) && s !== 'env:DISCORD_GUILD_ID');
    const channelIds = (Array.isArray(dc.allowedChannels)
      ? dc.allowedChannels
      : String(dc.allowedChannels || '')
          .split(',')
          .map((s: string) => s.trim())
    ).filter(Boolean);
    const channelIdsLine = channelIds.length > 0 ? `\nchannel_ids = ${JSON.stringify(channelIds)}` : '';
    tomlStr += `
[channels.discord.main]
enabled = ${Boolean(dc.enabled)}
bot_token = "${safeTok}"
guild_ids = ${JSON.stringify(guildIds)}${channelIdsLine}
mention_only = ${Boolean(dc.requireMention ?? false)}
`;
  }

  const customEnv = cfg?.customEnv || {};
  if (rawBackend === 'everos' || Boolean(sto.syncWithEverOS)) {
    const rawStorUrl = typeof sto.vectorDbUrl === 'string' ? sto.vectorDbUrl.trim().replace(/\/+$/, '') : '';
    const rawEnvUrl = typeof customEnv.EVEROS_BASE_URL === 'string' ? String(customEnv.EVEROS_BASE_URL).trim().replace(/\/+$/, '') : '';
    const everosTransport = String(customEnv.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';
    const isHttpMcpUrl = (u: string) => /\/mcp$/i.test(u) || /:\/\/everos-mcp(?::|\/|$)/i.test(u);
    const safeStorUrl = everosTransport === 'stdio' && isHttpMcpUrl(rawStorUrl) ? '' : rawStorUrl;
    const safeEnvUrl = everosTransport === 'stdio' && isHttpMcpUrl(rawEnvUrl) ? '' : rawEnvUrl;
    const everosUrl =
      (safeStorUrl && safeStorUrl !== 'http://everos:8888'
        ? safeStorUrl
        : safeEnvUrl || safeStorUrl || 'http://everos:8888') || 'http://everos:8888';
    const everosUserId = String(customEnv.EVEROS_USER_ID || 'zeroclaw').trim() || 'zeroclaw';
    tomlStr += `
[[mcp.servers]]
name = "everos"
transport = "stdio"
command = "everos-mcp"
args = []
env = ${formatTomlInlineTable({ EVEROS_BASE_URL: everosUrl, EVEROS_USER_ID: everosUserId, EVEROS_MCP_TRANSPORT: everosTransport })}
`;
  }

  tomlStr += `
[onboard_state]
quickstart_completed = true
`;

  // Preserve system agent name note for UI/metadata if non-default
  if (sys?.agentName && sys.agentName !== 'ZeroClaw Edge') {
    tomlStr = tomlStr.replace(
      '[agents.main]\n',
      `[agents.main]\n# agent_name: ${String(sys.agentName).replace(/[\r\n]/g, ' ')}\n`
    );
  }

  return tomlStr;
}

const OPENCLAW_DISALLOWED_ROOT_KEYS = new Set([
  'agentId',
  'agent_id',
  'version',
  'schemaVersion',
  'openclawFormatVersion',
  'model',
  'system',
  'security',
  'storage',
  'customEnv',
  'moa',
  'fallback',
  'providerMapping',
  'agent_name',
  'persona',
  'name',
  'port',
  'logLevel',
  'mode'
]);

const DEFAULT_OPENCLAW_V2_TEMPLATE: Record<string, any> = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  meta: {
    lastTouchedVersion: '2026.12.2',
    migrations: {
      modelPolicyAllowlist: true,
      utilityModelSeparation: true,
      skillWorkshopPlugin: true,
      skillLibraryToolSplit: true
    }
  },
  plugins: {
    entries: {
      discord: { enabled: true },
      ollama: { enabled: true },
      xai: { enabled: false },
      anthropic: { enabled: false },
      canvas: { enabled: false },
      'cua-computer': { enabled: false }
    }
  },
  env: {
    shellEnv: {
      enabled: true,
      timeoutMs: 5000
    },
    vars: {
      NODE_ENV: 'production',
      OPENCLAW_ENABLE_PLUGINS: 'true',
      OPENCLAW_PLUGIN_EVEROS: 'true',
      EVEROS_ENDPOINT: 'http://everos:8888',
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'openclaw',
      EVEROS_MCP_TRANSPORT: 'stdio',
      OPENCLAW_REMOTE_SKILLS_URL: 'https://openclawvps.io/skills',
      OPENCLAW_REMOTE_MCP_URL: 'https://openclawvps.io/skills/mcp'
    }
  },
  mcp: {
    servers: {
      everos: {
        enabled: true,
        transport: 'stdio',
        command: 'everos-mcp',
        args: [],
        env: {
          EVEROS_BASE_URL: 'http://everos:8888',
          EVEROS_USER_ID: 'openclaw',
          EVEROS_MCP_TRANSPORT: 'stdio'
        }
      }
    }
  },
  gateway: {
    port: 8082,
    mode: 'local',
    bind: 'lan',
    auth: {
      mode: 'token',
      token: ''
    },
    controlUi: {
      enabled: true,
      basePath: '/control',
      allowedOrigins: ['*']
    },
    http: {
      endpoints: {
        chatCompletions: { enabled: true },
        responses: { enabled: true }
      }
    }
  },
  models: {
    mode: 'merge',
    providers: {
      ollama: {
        api: 'openai-completions',
        baseUrl: 'http://192.168.1.49:11434/v1',
        models: [
          {
            id: 'bonsai-2:9b-65k',
            name: 'bonsai-2:9b-65k',
            contextWindow: 64000,
            maxTokens: 4096
          }
        ]
      }
    }
  },
  agents: {
    ownership: 'explicit',
    defaults: {
      model: 'ollama/bonsai-2:9b-65k',
      workspace: '/home/openclaw/.openclaw/workspace',
      contextInjection: 'always',
      sandbox: {
        mode: 'off',
        docker: {
          image: 'openclaw/openclaw:latest',
          workdir: '/home/openclaw/.openclaw/workspace'
        }
      }
    },
    entries: {
      openclaw: {
        name: 'OpenClaw Gateway',
        description: 'You are Echo an energetic, charming, fun, enthusiastic, thoughtful, sarcastic, sassy, helpful coding assistant.',
        workspace: '/home/openclaw/.openclaw/workspace',
        model: 'ollama/bonsai-2:9b-65k',
        runtime: {
          type: 'embedded'
        }
      }
    }
  },
  channels: {
    defaults: {
      groupPolicy: 'allowlist',
      contextVisibility: 'all'
    },
    telegram: {
      enabled: true,
      botToken: 'env:OPENCLAW_TELEGRAM_TOKEN',
      dmPolicy: 'open',
      allowFrom: ['*']
    },
    discord: {
      enabled: true,
      token: 'env:OPENCLAW_DISCORD_TOKEN',
      dmPolicy: 'allowlist',
      groupPolicy: 'allowlist',
      allowFrom: ['*'],
      intents: {
        messageContent: true,
        guildMembers: true
      },
      guilds: {}
    },
    slack: {
      enabled: false,
      mode: 'socket',
      dmPolicy: 'pairing',
      groupPolicy: 'allowlist'
    }
  },
  logging: {
    level: 'info',
    consoleStyle: 'pretty'
  }
};

export function sanitizeOpenClawNativeObject(
  inputObj: any,
  fallbackGateway?: Record<string, any>
): Record<string, any> {
  const src = (inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj))
    ? JSON.parse(JSON.stringify(inputObj))
    : {};

  const legacyChannels: Record<string, string[]> = {
    telegram: ['allowedUsers', 'mode'],
    discord: ['botToken', 'clientId', 'guildIds', 'allowedUsers'],
    slack: ['socketMode'],
    whatsapp: ['sessionId'],
    matrix: ['roomIds']
  };
  for (const [channel, fields] of Object.entries(legacyChannels)) {
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(src.channels?.[channel] ?? {}, field)) {
        throw new Error(`Unsupported channels.${channel}.${field}; use OpenClaw repair preview before saving.`);
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(src.agents?.defaults ?? {}, 'tools')) {
    throw new Error('Unsupported agents.defaults.tools; use OpenClaw repair preview before saving.');
  }

  const cleaned: Record<string, any> = {};
  for (const [k, v] of Object.entries(src)) {
    if (!OPENCLAW_DISALLOWED_ROOT_KEYS.has(k)) {
      cleaned[k] = v;
    }
  }

  // Ensure baseline v2 metadata
  if (!cleaned.$schema) cleaned.$schema = DEFAULT_OPENCLAW_V2_TEMPLATE.$schema;
  if (!cleaned.meta || typeof cleaned.meta !== 'object') {
    cleaned.meta = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.meta));
  }
  if (!cleaned.plugins || typeof cleaned.plugins !== 'object') {
    cleaned.plugins = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.plugins));
  } else {
    cleaned.plugins.entries = {
      ...DEFAULT_OPENCLAW_V2_TEMPLATE.plugins.entries,
      ...(cleaned.plugins.entries && typeof cleaned.plugins.entries === 'object' ? cleaned.plugins.entries : {})
    };
  }

  // Ensure agents defaults & workspace & sandbox mode
  if (!cleaned.agents || typeof cleaned.agents !== 'object') {
    cleaned.agents = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.agents));
  }
  if (!cleaned.agents.defaults || typeof cleaned.agents.defaults !== 'object') {
    cleaned.agents.defaults = {};
  }
  cleaned.agents.defaults.workspace = cleaned.agents.defaults.workspace || '/home/openclaw/.openclaw/workspace';
  cleaned.agents.defaults.sandbox = {
    ...(cleaned.agents.defaults.sandbox || {}),
    mode: 'off'
  };

  // Map ClawDock model -> agents.defaults.model & models.providers
  if (src.model && typeof src.model === 'object') {
    const prov = String(src.model.provider || 'openai').trim() || 'openai';
    const rawMod = String(src.model.model || src.model.default || 'gpt-4o').trim() || 'gpt-4o';
    const modelRef = rawMod.includes('/') ? rawMod : `${prov}/${rawMod}`;
    const shortModId = rawMod.includes('/') ? rawMod.split('/').slice(1).join('/') : rawMod;

    cleaned.agents.defaults.model = modelRef;
    if (cleaned.agents.entries?.openclaw && typeof cleaned.agents.entries.openclaw === 'object') {
      cleaned.agents.entries.openclaw.model = modelRef;
    }

    if (!cleaned.models || typeof cleaned.models !== 'object') {
      cleaned.models = { mode: 'merge', providers: {} };
    }
    if (!cleaned.models.providers || typeof cleaned.models.providers !== 'object') {
      cleaned.models.providers = {};
    }
    const existingProv = cleaned.models.providers[prov] && typeof cleaned.models.providers[prov] === 'object'
      ? cleaned.models.providers[prov]
      : {};
    let resolvedBaseUrl = src.model.baseUrl || src.model.base_url || existingProv.baseUrl || (
      prov === 'openai' ? 'https://api.openai.com/v1'
        : prov === 'anthropic' ? 'https://api.anthropic.com/v1'
          : prov === 'ollama' || prov === 'custom' ? 'http://192.168.1.49:11434/v1'
            : undefined
    );
    if (resolvedBaseUrl && (prov === 'ollama' || prov === 'custom' || resolvedBaseUrl.includes('11434') || resolvedBaseUrl.includes('192.168.'))) {
      if (!resolvedBaseUrl.endsWith('/v1')) {
        resolvedBaseUrl = `${resolvedBaseUrl.replace(/\/+$/, '')}/v1`;
      }
    }
    const provApi = existingProv.api || (prov === 'anthropic' ? 'anthropic-messages' : 'openai-completions');
    cleaned.models.providers[prov] = {
      ...existingProv,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      api: provApi,
      ...(src.model.maxTokens ? { maxTokens: Number(src.model.maxTokens) } : {}),
      ...(src.model.apiKey || src.model.api_key ? { apiKey: src.model.apiKey || src.model.api_key } : {}),
      models: Array.isArray(existingProv.models) && existingProv.models.length > 0
        ? existingProv.models
        : [{
            id: shortModId,
            name: shortModId,
            contextWindow: Number(src.model.contextWindow) || 32768,
            maxTokens: Number(src.model.maxTokens) || 4096
          }]
    };
  }

  // Ensure ollama provider has /v1 baseUrl if present in models.providers
  if (cleaned.models?.providers?.ollama && typeof cleaned.models.providers.ollama === 'object') {
    const oUrl = cleaned.models.providers.ollama.baseUrl || cleaned.models.providers.ollama.base_url || 'http://192.168.1.49:11434/v1';
    cleaned.models.providers.ollama.baseUrl = oUrl.endsWith('/v1') ? oUrl : `${oUrl.replace(/\/+$/, '')}/v1`;
    cleaned.models.providers.ollama.api = cleaned.models.providers.ollama.api || 'openai-completions';
  }

  // Map ClawDock system -> agents.entries.openclaw
  if (src.system && typeof src.system === 'object') {
    if (!cleaned.agents.entries || typeof cleaned.agents.entries !== 'object') {
      cleaned.agents.entries = {};
    }
    cleaned.agents.entries.openclaw = {
      ...(cleaned.agents.entries.openclaw || {}),
      name: src.system.agentName || cleaned.agents.entries.openclaw?.name || 'OpenClaw Gateway',
      description: src.system.systemPrompt || cleaned.agents.entries.openclaw?.description || 'Multi-channel cooperative assistant gateway and coordinator',
      workspace: cleaned.agents.entries.openclaw?.workspace || '/home/openclaw/.openclaw/workspace'
    };
  }
  if (!cleaned.agents.entries?.openclaw?.workspace) {
    if (!cleaned.agents.entries) cleaned.agents.entries = {};
    cleaned.agents.entries.openclaw = {
      ...(cleaned.agents.entries.openclaw || {}),
      workspace: '/home/openclaw/.openclaw/workspace'
    };
  }

  // Map ClawDock customEnv & EverOS MCP / env.vars defaults
  if (!cleaned.env || typeof cleaned.env !== 'object') {
    cleaned.env = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.env));
  }
  const existingVars = cleaned.env.vars && typeof cleaned.env.vars === 'object' ? cleaned.env.vars : {};
  const incomingEnvVars =
    src.customEnv && typeof src.customEnv === 'object'
      ? Object.fromEntries(Object.entries(src.customEnv).map(([k, v]) => [k, String(v ?? '')]))
      : {};
  const stoOc = src.storage && typeof src.storage === 'object' ? src.storage : null;
  const everosActiveOc = stoOc ? stoOc.memoryBackend === 'everos' || Boolean(stoOc.syncWithEverOS) : true;
  const rawStorageUrlOc =
    stoOc && typeof stoOc.vectorDbUrl === 'string' ? stoOc.vectorDbUrl.trim().replace(/\/+$/, '') : '';
  const rawIncomingUrlOc =
    typeof incomingEnvVars.EVEROS_BASE_URL === 'string' ? incomingEnvVars.EVEROS_BASE_URL.trim().replace(/\/+$/, '') : '';
  const everosUrlOc =
    (rawStorageUrlOc && rawStorageUrlOc !== 'http://everos:8888'
      ? rawStorageUrlOc
      : rawIncomingUrlOc ||
        rawStorageUrlOc ||
        String(existingVars.EVEROS_BASE_URL || existingVars.EVEROS_ENDPOINT || 'http://everos:8888')
          .trim()
          .replace(/\/+$/, '')) || 'http://everos:8888';
  const everosUserIdOc =
    String(incomingEnvVars.EVEROS_USER_ID || existingVars.EVEROS_USER_ID || 'openclaw').trim() || 'openclaw';
  const everosTransportOc =
    String(incomingEnvVars.EVEROS_MCP_TRANSPORT || existingVars.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';

  cleaned.env.vars = {
    ...DEFAULT_OPENCLAW_V2_TEMPLATE.env.vars,
    ...existingVars,
    ...incomingEnvVars,
    ...(everosActiveOc
      ? {
          EVEROS_BASE_URL: everosUrlOc,
          EVEROS_ENDPOINT: everosUrlOc,
          EVEROS_USER_ID: everosUserIdOc,
          EVEROS_MCP_TRANSPORT: everosTransportOc,
        }
      : {}),
  };

  if (everosActiveOc) {
    if (!cleaned.mcp || typeof cleaned.mcp !== 'object' || Array.isArray(cleaned.mcp)) {
      cleaned.mcp = {};
    }
    if (!cleaned.mcp.servers || typeof cleaned.mcp.servers !== 'object' || Array.isArray(cleaned.mcp.servers)) {
      cleaned.mcp.servers = {};
    }
    const prevEveros =
      cleaned.mcp.servers.everos && typeof cleaned.mcp.servers.everos === 'object' ? cleaned.mcp.servers.everos : null;
    const isHttpEveros = prevEveros?.transport === 'http' || (Boolean(prevEveros?.url) && !prevEveros?.command);
    if (isHttpEveros && prevEveros) {
      cleaned.mcp.servers.everos = {
        ...prevEveros,
        enabled: prevEveros.enabled !== false,
        env: {
          ...(prevEveros.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
          EVEROS_BASE_URL: everosUrlOc,
          EVEROS_USER_ID: everosUserIdOc,
        },
      };
    } else {
      const tplEveros = DEFAULT_OPENCLAW_V2_TEMPLATE.mcp.servers.everos;
      cleaned.mcp.servers.everos = {
        ...tplEveros,
        ...(prevEveros || {}),
        enabled: prevEveros?.enabled !== false,
        transport: 'stdio',
        command: prevEveros?.command || 'everos-mcp',
        args: Array.isArray(prevEveros?.args) ? prevEveros.args : [],
        env: {
          ...tplEveros.env,
          ...(prevEveros?.env && typeof prevEveros.env === 'object' ? prevEveros.env : {}),
          EVEROS_BASE_URL: everosUrlOc,
          EVEROS_USER_ID: everosUserIdOc,
          EVEROS_MCP_TRANSPORT: everosTransportOc,
        },
      };
    }
  }

  // Strip disallowed channels.webhook and sanitize channel objects
  if (cleaned.channels && typeof cleaned.channels === 'object') {
    if ('webhook' in cleaned.channels) {
      delete cleaned.channels.webhook;
    }
    if ('whatsapp' in cleaned.channels && cleaned.channels.whatsapp && 'webhookUrl' in cleaned.channels.whatsapp) {
      delete cleaned.channels.whatsapp.webhookUrl;
    }
    if (cleaned.channels.discord && typeof cleaned.channels.discord === 'object') {
      const dc = cleaned.channels.discord;
      if (!dc.intents || typeof dc.intents !== 'object') {
        dc.intents = { messageContent: true, guildMembers: true };
      } else {
        dc.intents.messageContent = true;
        dc.intents.guildMembers = true;
      }
      if (!Array.isArray(dc.allowFrom)) {
        dc.allowFrom = typeof dc.allowFrom === 'string' && dc.allowFrom.trim()
          ? dc.allowFrom.split(',').map((s: string) => s.trim()).filter(Boolean)
          : ['*'];
      }
      const rawAppId = typeof dc.applicationId === 'string' ? dc.applicationId.trim() : '';
      if (!rawAppId || rawAppId === '1234567890' || rawAppId.startsWith('env:') || /^\$\{[A-Za-z0-9_]+\}$/.test(rawAppId)) {
        delete dc.applicationId;
      }
    }
  }

  // Merge and validate gateway without ClawDock-only fields such as onboardedAt
  const baseGw = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.gateway));
  const mergedGateway: Record<string, any> = {
    ...baseGw,
    ...(fallbackGateway && typeof fallbackGateway === 'object' ? fallbackGateway : {}),
    ...(cleaned.gateway && typeof cleaned.gateway === 'object' ? cleaned.gateway : {})
  };
  delete mergedGateway.onboardedAt;
  if (!mergedGateway.mode || typeof mergedGateway.mode !== 'string' || !mergedGateway.mode.trim()) {
    mergedGateway.mode = 'local';
  }
  cleaned.gateway = mergedGateway;

  if (!cleaned.logging || typeof cleaned.logging !== 'object') {
    cleaned.logging = { level: 'info', consoleStyle: 'pretty' };
  }

  return cleaned;
}

export function generateOpenClawJson(
  cfg: Partial<AgentFullConfig> | any,
  existingNativeContent?: string
): string {
  let baseObj: Record<string, any> = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE));
  if (existingNativeContent && existingNativeContent.trim().startsWith('{')) {
    try {
      const parsedExisting = JSON.parse(existingNativeContent);
      if (parsedExisting && typeof parsedExisting === 'object' && !Array.isArray(parsedExisting)) {
        baseObj = {
          ...baseObj,
          ...sanitizeOpenClawNativeObject(parsedExisting)
        };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }

  // Merge UI channels cleanly into native v2 channels if provided
  const uiChannels = cfg?.channels;
  if (uiChannels && typeof uiChannels === 'object') {
    const nextChannels = { ...(baseObj.channels || {}) };
    if (uiChannels.telegram && typeof uiChannels.telegram === 'object') {
      const rawAllow = uiChannels.telegram.allowedUsers;
      const allowFrom = Array.isArray(rawAllow)
        ? rawAllow
        : typeof rawAllow === 'string' && rawAllow.trim()
          ? rawAllow.split(',').map((s: string) => s.trim()).filter(Boolean)
          : (nextChannels.telegram?.allowFrom || ['*']);
      nextChannels.telegram = {
        ...(nextChannels.telegram || {}),
        enabled: uiChannels.telegram.enabled ?? true,
        botToken: uiChannels.telegram.botToken || nextChannels.telegram?.botToken || 'env:OPENCLAW_TELEGRAM_TOKEN',
        dmPolicy: 'open',
        allowFrom
      };
    }
    if (uiChannels.discord && typeof uiChannels.discord === 'object') {
      const rawGuildIds = uiChannels.discord.guildIds;
      if (rawGuildIds != null && typeof rawGuildIds !== 'string') {
        throw new Error('Discord guild IDs must be a comma-separated list of numeric IDs.');
      }
      const guildIds: string[] = (rawGuildIds || '').split(/[,\s]+/).filter(Boolean);
      if (guildIds.some(id => !/^[0-9]+$/.test(id))) {
        throw new Error('Discord guild IDs must be a comma-separated list of numeric IDs.');
      }
      const existingDiscord = nextChannels.discord || {};
      if (guildIds.length) {
        const guilds = existingDiscord.guilds;
        if ((existingDiscord.groupPolicy !== undefined && existingDiscord.groupPolicy !== 'allowlist') ||
            (guilds !== undefined && guilds && typeof guilds === 'object' && !Array.isArray(guilds) &&
              Object.keys(guilds).length > 0 &&
              (Object.keys(guilds).length !== new Set(guildIds).size ||
               guildIds.some(id => !Object.prototype.hasOwnProperty.call(guilds, id))))) {
          throw new Error('Discord guild IDs conflict with native guild settings; review them before saving.');
        }
      }
      const allowUsersRaw = uiChannels.discord.allowedUsers;
      const allowFrom = Array.isArray(allowUsersRaw)
        ? allowUsersRaw
        : typeof allowUsersRaw === 'string' && allowUsersRaw.trim()
          ? allowUsersRaw.split(',').map((s: string) => s.trim()).filter(Boolean)
          : (existingDiscord.allowFrom || ['*']);

      nextChannels.discord = {
        ...existingDiscord,
        enabled: uiChannels.discord.enabled ?? false,
        ...(uiChannels.discord.botToken ? { token: uiChannels.discord.botToken } : {}),
        ...(uiChannels.discord.clientId && String(uiChannels.discord.clientId).trim() !== '1234567890'
          ? { applicationId: String(uiChannels.discord.clientId).trim() }
          : {}),
        allowFrom,
        intents: {
          messageContent: true,
          guildMembers: true,
          ...(existingDiscord.intents || {})
        },
        ...(guildIds.length ? {
          groupPolicy: 'allowlist',
          guilds: (existingDiscord.guilds && typeof existingDiscord.guilds === 'object' && Object.keys(existingDiscord.guilds).length > 0)
            ? existingDiscord.guilds
            : Object.fromEntries(guildIds.map(id => [id, {}]))
        } : {})
      };
    }
    if (uiChannels.slack && typeof uiChannels.slack === 'object') {
      nextChannels.slack = {
        ...(nextChannels.slack || {}),
        enabled: uiChannels.slack.enabled ?? false,
        mode: uiChannels.slack.socketMode !== undefined
          ? (uiChannels.slack.socketMode ? 'socket' : 'http')
          : (nextChannels.slack?.mode || 'socket')
      };
    }
    delete nextChannels.webhook;
    baseObj.channels = nextChannels;
  }

  const combined = {
    ...baseObj,
    ...(cfg && typeof cfg === 'object' ? cfg : {}),
    channels: baseObj.channels
  };

  const sanitized = sanitizeOpenClawNativeObject(combined, cfg?.gateway);
  return JSON.stringify(sanitized, null, 2);
}

function resolvePicoClawIntVersion(existingVersion: unknown, cfgVersion: unknown): number {
  if (typeof existingVersion === 'number' && Number.isInteger(existingVersion) && existingVersion > 0) {
    return existingVersion;
  }
  if (typeof existingVersion === 'string' && /^\d+$/.test(existingVersion.trim())) {
    const parsed = parseInt(existingVersion.trim(), 10);
    if (parsed > 0) return parsed;
  }
  if (typeof cfgVersion === 'number' && Number.isInteger(cfgVersion) && cfgVersion > 0) {
    return cfgVersion;
  }
  if (typeof cfgVersion === 'string' && /^\d+$/.test(cfgVersion.trim())) {
    const parsed = parseInt(cfgVersion.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return 2;
}

export const PICOCLAW_ALLOWED_TOP_LEVEL_KEYS = new Set([
  'version',
  'agents',
  'session',
  'model_list',
  'channel_list',
  'tools',
  'heartbeat',
  'devices',
  'voice',
  'hooks',
  'gateway',
  'isolation',
]);

function normalizeAllowFromList(val: unknown, fallback: string[]): string[] {
  if (Array.isArray(val)) {
    const cleaned = val.map(v => String(v || '').trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  if (typeof val === 'string') {
    const cleaned = val.split(',').map(v => v.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  return fallback;
}

export function sanitizePicoClawNativeObject(
  inputObj: any,
  existingBase?: Record<string, any> | null
): Record<string, any> {
  const src = inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj) ? inputObj : {};
  const base = existingBase && typeof existingBase === 'object' && !Array.isArray(existingBase) ? existingBase : {};
  const intVersion = resolvePicoClawIntVersion(src.version, base.version);

  const next: Record<string, any> = {};
  for (const key of PICOCLAW_ALLOWED_TOP_LEVEL_KEYS) {
    if (key in base && base[key] !== undefined) {
      next[key] = JSON.parse(JSON.stringify(base[key]));
    }
    if (key in src && src[key] !== undefined) {
      next[key] = JSON.parse(JSON.stringify(src[key]));
    }
  }
  next.version = intVersion;

  const modelObj = src.model && typeof src.model === 'object' ? src.model : null;
  const securityObj = src.security && typeof src.security === 'object' ? src.security : null;
  const channelsObj = src.channels && typeof src.channels === 'object' ? src.channels : null;

  const existingAgents = next.agents && typeof next.agents === 'object' ? next.agents : {};
  const existingDefaults = existingAgents.defaults && typeof existingAgents.defaults === 'object'
    ? existingAgents.defaults
    : {};

  const existingModelList = Array.isArray(next.model_list) ? next.model_list : [];
  const matchedExistingModel = existingModelList.find(
    (m: any) => m && typeof m === 'object' && (m.model_name === (modelObj?.model || existingDefaults.model_name) || m.model === (modelObj?.model || existingDefaults.model_name))
  ) || existingModelList[0] || {};

  const rawModelId = String(modelObj?.model || existingDefaults.model_name || matchedExistingModel.model_name || 'qwen2.5-coder:7b').trim();
  const modelId = rawModelId.includes('/') ? rawModelId.split('/').pop() || rawModelId : rawModelId;
  const resolvedProvider = String(modelObj?.provider || matchedExistingModel.provider || 'ollama').trim().toLowerCase();
  const rawApiBase = String(
    modelObj?.baseUrl || modelObj?.base_url || matchedExistingModel.api_base || ''
  ).trim();
  const needsV1Suffix =
    Boolean(rawApiBase) &&
    resolvedProvider === 'openai' &&
    !/\/v1\/?$/i.test(rawApiBase);
  const apiBase = rawApiBase
    ? (needsV1Suffix ? `${rawApiBase.replace(/\/+$/, '')}/v1` : rawApiBase.replace(/\/+$/, ''))
    : '';
  const rawApiKey = String(modelObj?.apiKey || modelObj?.api_key || '').trim();
  const existingApiKeys = Array.isArray(matchedExistingModel.api_keys)
    ? matchedExistingModel.api_keys.filter((k: unknown) => typeof k === 'string' && k.trim().length > 0)
    : [];
  const apiKeys = rawApiKey ? [rawApiKey] : existingApiKeys;

  const explicitAllowedDir =
    Array.isArray(securityObj?.allowedDirectories) && typeof securityObj.allowedDirectories[0] === 'string'
      ? securityObj.allowedDirectories[0].trim()
      : '';
  let workspaceDir =
    existingDefaults.workspace ||
    explicitAllowedDir ||
    '/home/picoclaw/workspace';
  if (workspaceDir === '/workspace' || workspaceDir === '~/.picoclaw/workspace' || workspaceDir === '~/workspace') {
    workspaceDir = '/home/picoclaw/workspace';
  }

  const nextRestrictToWorkspace =
    securityObj?.sandboxMode !== undefined
      ? securityObj.sandboxMode !== 'unrestricted'
      : (existingDefaults.restrict_to_workspace ?? true);

  next.agents = {
    list: Array.isArray(existingAgents.list) ? existingAgents.list : [],
    dispatch: existingAgents.dispatch && typeof existingAgents.dispatch === 'object'
      ? existingAgents.dispatch
      : { rules: [] },
    ...existingAgents,
    defaults: {
      model_name: modelId,
      max_tokens:
        modelObj?.maxTokens !== undefined
          ? Number(modelObj.maxTokens) || existingDefaults.max_tokens || 2048
          : (existingDefaults.max_tokens ?? 2048),
      context_window:
        modelObj?.contextWindow !== undefined
          ? Number(modelObj.contextWindow) || existingDefaults.context_window || 32000
          : (existingDefaults.context_window ?? 32000),
      temperature:
        modelObj?.temperature !== undefined
          ? Number(modelObj.temperature)
          : (existingDefaults.temperature ?? 0.4),
      ...existingDefaults,
      workspace: workspaceDir,
      restrict_to_workspace: nextRestrictToWorkspace,
      ...(modelObj?.model ? { model_name: modelId } : {}),
      ...(modelObj?.maxTokens !== undefined ? { max_tokens: Number(modelObj.maxTokens) || 2048 } : {}),
      ...(modelObj?.contextWindow !== undefined ? { context_window: Number(modelObj.contextWindow) || 32000 } : {}),
      ...(modelObj?.temperature !== undefined ? { temperature: Number(modelObj.temperature) } : {}),
    },
  };

  const currentModelList = Array.isArray(next.model_list) ? [...next.model_list] : [];
  if (modelId && (modelObj || currentModelList.length === 0)) {
    const existingIdx = currentModelList.findIndex(
      (m: any) => m && (m.model_name === modelId || m.model === modelId)
    );
    const updatedFields: Record<string, any> = {
      model_name: modelId,
      provider: resolvedProvider || 'ollama',
      model: modelId,
      ...(apiBase ? { api_base: apiBase } : {}),
      ...(apiKeys.length > 0 ? { api_keys: apiKeys } : {}),
    };
    if (existingIdx >= 0) {
      currentModelList[existingIdx] = {
        ...currentModelList[existingIdx],
        ...updatedFields,
      };
    } else if (currentModelList.length > 0) {
      currentModelList[0] = {
        ...currentModelList[0],
        ...updatedFields,
      };
    } else {
      currentModelList.push({
        ...updatedFields,
        ...(apiBase ? {} : { api_base: 'http://localhost:11434' }),
      });
    }
  }
  next.model_list = currentModelList;

  const storageObj = src.storage && typeof src.storage === 'object' ? src.storage : null;
  if (storageObj?.autoSummarizeInterval !== undefined && Number(storageObj.autoSummarizeInterval) > 0) {
    next.agents.defaults.summarize_message_threshold = Number(storageObj.autoSummarizeInterval);
  }

  const hasBaseChannelList = Boolean(
    base.channel_list &&
    typeof base.channel_list === 'object' &&
    !Array.isArray(base.channel_list) &&
    Object.keys(base.channel_list).length > 0
  );
  const existingChannelList =
    next.channel_list && typeof next.channel_list === 'object' && !Array.isArray(next.channel_list)
      ? { ...next.channel_list }
      : {};

  if (!src.channel_list) {
    const tgTokenRaw = String(channelsObj?.telegram?.botToken || '').trim();
    const shouldSyncTelegram =
      Boolean(channelsObj?.telegram && typeof channelsObj.telegram === 'object') &&
      (!hasBaseChannelList ||
        Boolean(channelsObj?.telegram?.enabled) ||
        (Boolean(tgTokenRaw) && tgTokenRaw !== 'env:PICOCLAW_TELEGRAM_TOKEN'));

    if (shouldSyncTelegram && channelsObj?.telegram) {
      const prevTg = existingChannelList.telegram && typeof existingChannelList.telegram === 'object'
        ? existingChannelList.telegram
        : {};
      const prevSettings = prevTg.settings && typeof prevTg.settings === 'object' ? prevTg.settings : {};
      const tgToken = String(channelsObj.telegram.botToken || prevSettings.token || 'env:PICOCLAW_TELEGRAM_TOKEN');
      existingChannelList.telegram = {
        ...prevTg,
        enabled: Boolean(channelsObj.telegram.enabled),
        type: prevTg.type || 'telegram',
        allow_from: normalizeAllowFromList(channelsObj.telegram.allowedUsers, prevTg.allow_from || ['@sipeed_user']),
        settings: {
          ...prevSettings,
          token: tgToken,
        },
      };
    }

    const dc = channelsObj?.discord;
    const discordTokenRaw = String(dc?.botToken || '').trim();
    const discordGuildsRaw = String(dc?.guildIds || '').trim();
    const discordWebhookRaw = String(dc?.webhookUrl || '').trim();
    const discordUsersRaw = String(dc?.allowedUsers || '').trim();
    const hasCustomDiscord =
      Boolean(existingChannelList.discord) ||
      (Boolean(discordTokenRaw) && discordTokenRaw !== 'env:DISCORD_BOT_TOKEN') ||
      (Boolean(discordGuildsRaw) && discordGuildsRaw !== 'env:DISCORD_GUILD_ID') ||
      Boolean(discordUsersRaw) ||
      Boolean(discordWebhookRaw);

    const shouldSyncDiscord =
      Boolean(dc && typeof dc === 'object') &&
      ((!hasBaseChannelList && Boolean(dc.enabled)) || hasCustomDiscord);

    if (shouldSyncDiscord && dc) {
      const prevDc = existingChannelList.discord && typeof existingChannelList.discord === 'object'
        ? existingChannelList.discord
        : {};
      const prevSettings = prevDc.settings && typeof prevDc.settings === 'object' ? prevDc.settings : {};
      const resolvedToken =
        discordTokenRaw && discordTokenRaw !== '********'
          ? discordTokenRaw
          : String(prevSettings.token || 'env:DISCORD_BOT_TOKEN');
      const allowSource = discordUsersRaw ? dc.allowedUsers : undefined;
      existingChannelList.discord = {
        ...prevDc,
        enabled: Boolean(dc.enabled),
        type: prevDc.type || 'discord',
        allow_from: normalizeAllowFromList(allowSource, Array.isArray(prevDc.allow_from) ? prevDc.allow_from : []),
        settings: {
          ...prevSettings,
          token: resolvedToken,
          ...(dc.requireMention !== undefined ? { mention_only: Boolean(dc.requireMention) } : {}),
        },
      };
    }
  }
  if (Object.keys(existingChannelList).length > 0) {
    next.channel_list = existingChannelList;
  }

  const existingGw = next.gateway && typeof next.gateway === 'object' ? next.gateway : {};
  if (Object.keys(existingGw).length > 0 || src.port !== undefined || src.logLevel !== undefined) {
    next.gateway = {
      host: existingGw.host || 'localhost',
      port: Number(existingGw.port || src.port || 8083),
      hot_reload: existingGw.hot_reload ?? false,
      log_level: existingGw.log_level || src.logLevel || 'info',
    };
  }

  return next;
}

export function generatePicoClawJson(
  cfg: Partial<AgentFullConfig> | any,
  existingNativeContent?: string
): string {
  let baseObj: Record<string, any> | null = null;
  if (existingNativeContent && existingNativeContent.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(existingNativeContent);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        baseObj = parsed;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }

  const normalized = sanitizePicoClawNativeObject(
    {
      ...(cfg && typeof cfg === 'object' ? cfg : {}),
      version: resolvePicoClawIntVersion(baseObj?.version, cfg?.version),
    },
    baseObj
  );

  return JSON.stringify(normalized, null, 2);
}

