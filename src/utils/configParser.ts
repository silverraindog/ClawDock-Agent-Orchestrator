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

function normalizeParsedSchema(raw: any, agentId: string): Partial<AgentFullConfig> & Record<string, any> {
  if (!raw || typeof raw !== 'object') {
    return { agentId: agentId as AgentId };
  }

  const normalized: Record<string, any> = { ...raw };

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
      : Object.values(rawDc).find((v: any) => v && typeof v === 'object' && !Array.isArray(v));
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
  if (raw.storage && typeof raw.storage === 'object') {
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

export function generateHermesYaml(cfg: Partial<AgentFullConfig> | any): string {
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

  const envLines = Object.entries(env)
    .map(([k, v]) => `  ${k}: "${String(v).replace(/"/g, '\\"')}"`)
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
  vector_db_url: "${sto.vectorDbUrl || 'http://everos:8888'}"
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
    const semver = trimmed.match(/^v?(\d+)\.\d+/i);
    if (semver) {
      const major = parseInt(semver[1], 10);
      if (major > 0) return major;
    }
  }
  return 1;
}

export function generateZeroClawToml(cfg: Partial<AgentFullConfig> | any): string {
  const m = cfg?.model || {};
  const sys = cfg?.system || {};
  const sec = cfg?.security || {};
  const sto = cfg?.storage || {};
  const env = cfg?.customEnv || {};
  const ch = cfg?.channels || {};

  const model = m.model || 'deepseek-r1';
  const provider = m.provider || 'deepseek';
  const apiKey = m.apiKey || '';
  const baseUrl = m.baseUrl || '';
  const temperature = m.temperature ?? 0.2;
  const maxTokens = m.maxTokens ?? 4096;
  const contextWindow = m.contextWindow ?? 64000;
  const intVersion = resolveZeroClawIntVersion(cfg?.schema_version ?? cfg?.version);

  let tomlStr = `schema_version = ${intVersion}

[agent]
id = "${cfg?.agentId || 'zeroclaw'}"
version = ${intVersion}
name = "${sys.agentName || 'ZeroClaw Edge'}"
persona = "${sys.personaName || 'Zero'}"

[daemon]
port = ${cfg?.port || 8081}
rust_log = "${env.RUST_LOG || 'info'}"
max_ram_mb = ${env.ZEROCLAW_MAX_RAM_MB || 16}
unix_socket = "/var/run/zeroclaw.sock"

[model]
provider = "${provider}"
model = "${model}"
temperature = ${temperature}
max_tokens = ${maxTokens}
context_window = ${contextWindow}
`;

  if (apiKey) {
    tomlStr += `api_key = "${apiKey}"\n`;
  }
  if (baseUrl) {
    tomlStr += `base_url = "${baseUrl}"\n`;
  }

  tomlStr += `
[system]
preset = "${sys.preset || 'edge_assistant'}"
system_prompt = ${JSON.stringify(sys.systemPrompt || 'You are ZeroClaw, an ultra-fast, minimal AI assistant running natively in Rust.')}

[channels.telegram]
enabled = ${ch.telegram?.enabled ?? true}
bot_token = "${ch.telegram?.botToken || 'env:ZEROCLAW_TELEGRAM_TOKEN'}"
allowed_users = ${JSON.stringify(ch.telegram?.allowedUsers || ['@edge_admin'])}
mode = "${ch.telegram?.mode || 'polling'}"
${(() => {
  const dc = ch.discord;
  if (
    !dc ||
    (!dc.enabled && !dc.botToken && !dc.guildIds && !dc.allowedUsers && !dc.webhookUrl)
  ) {
    return '';
  }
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
  return `
[channels.discord.main]
enabled = ${Boolean(dc.enabled)}
bot_token = "${safeTok}"
guild_ids = ${JSON.stringify(guildIds)}${channelIdsLine}
mention_only = ${Boolean(dc.requireMention ?? false)}
`;
})()}
[channels.webhook]
enabled = ${ch.webhook?.enabled ?? true}
port = ${ch.webhook?.port ?? 8081}
auth_token = "${ch.webhook?.authToken || ''}"

[security]
sandbox_mode = "${sec.sandboxMode || 'docker_isolated'}"
allowed_directories = ${JSON.stringify(sec.allowedDirectories || ['/var/zeroclaw/workspace'])}
max_execution_time_sec = ${sec.maxExecutionTimeSec ?? 60}
require_approval_for_commands = ${sec.requireApprovalForCommands ?? true}

[storage]
memory_backend = "${sto.memoryBackend || 'everos'}"
db_path = "${sto.dbPath || '/data/everos/memories/zeroclaw'}"
auto_summarize_interval = ${sto.autoSummarizeInterval ?? 50}
max_history_turns = ${sto.maxHistoryTurns ?? 40}
vector_db_url = "${sto.vectorDbUrl || 'http://everos:8888'}"
embedding_cache_size_mb = ${sto.embeddingCacheSizeMb ?? 64}
`;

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
    lastTouchedVersion: '2.0.0',
    migrations: {
      modelPolicyAllowlist: true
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
      OPENCLAW_REMOTE_SKILLS_URL: 'https://openclawvps.io/skills',
      OPENCLAW_REMOTE_MCP_URL: 'https://openclawvps.io/skills/mcp'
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
    providers: {}
  },
  agents: {
    ownership: 'explicit',
    defaults: {
      model: 'openai/gpt-4o',
      workspace: '/workspace',
      contextInjection: 'always',
      sandbox: {
        mode: 'non-main',
        docker: {
          image: 'openclaw/openclaw:latest',
          workdir: '/workspace'
        }
      }
    },
    entries: {
      openclaw: {
        name: 'OpenClaw Gateway',
        description: 'Multi-channel cooperative assistant gateway and coordinator',
        workspace: '/workspace',
        model: 'openai/gpt-4o',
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
      applicationId: '1234567890',
      dmPolicy: 'allowlist',
      groupPolicy: 'allowlist'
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
    discord: ['botToken', 'clientId', 'guildIds'],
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

  // Map ClawDock model -> agents.defaults.model & models.providers
  if (src.model && typeof src.model === 'object') {
    const prov = String(src.model.provider || 'openai').trim() || 'openai';
    const rawMod = String(src.model.model || src.model.default || 'gpt-4o').trim() || 'gpt-4o';
    const modelRef = rawMod.includes('/') ? rawMod : `${prov}/${rawMod}`;
    const shortModId = rawMod.includes('/') ? rawMod.split('/').slice(1).join('/') : rawMod;

    if (!cleaned.agents || typeof cleaned.agents !== 'object') {
      cleaned.agents = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.agents));
    }
    if (!cleaned.agents.defaults || typeof cleaned.agents.defaults !== 'object') {
      cleaned.agents.defaults = {};
    }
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
    const resolvedBaseUrl = src.model.baseUrl || src.model.base_url || existingProv.baseUrl || (
      prov === 'openai' ? 'https://api.openai.com/v1'
        : prov === 'anthropic' ? 'https://api.anthropic.com/v1'
          : prov === 'ollama' || prov === 'custom' ? 'http://192.168.1.49:11434/v1'
            : undefined
    );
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
            contextWindow: Number(src.model.contextWindow) || 128000,
            maxTokens: Number(src.model.maxTokens) || 4096
          }]
    };
  }

  // Map ClawDock system -> agents.entries.openclaw
  if (src.system && typeof src.system === 'object') {
    if (!cleaned.agents || typeof cleaned.agents !== 'object') {
      cleaned.agents = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.agents));
    }
    if (!cleaned.agents.entries || typeof cleaned.agents.entries !== 'object') {
      cleaned.agents.entries = {};
    }
    cleaned.agents.entries.openclaw = {
      ...(cleaned.agents.entries.openclaw || {}),
      name: src.system.agentName || cleaned.agents.entries.openclaw?.name || 'OpenClaw Gateway',
      description: src.system.systemPrompt || cleaned.agents.entries.openclaw?.description || 'Multi-channel cooperative assistant gateway and coordinator',
      workspace: cleaned.agents.entries.openclaw?.workspace || '/workspace'
    };
  }

  // Map ClawDock customEnv -> env.vars
  if (src.customEnv && typeof src.customEnv === 'object') {
    if (!cleaned.env || typeof cleaned.env !== 'object') {
      cleaned.env = JSON.parse(JSON.stringify(DEFAULT_OPENCLAW_V2_TEMPLATE.env));
    }
    cleaned.env.vars = {
      ...(cleaned.env.vars || {}),
      ...Object.fromEntries(
        Object.entries(src.customEnv).map(([k, v]) => [k, String(v ?? '')])
      )
    };
  }

  // Strip disallowed channels.webhook and sanitize channel objects
  if (cleaned.channels && typeof cleaned.channels === 'object') {
    if ('webhook' in cleaned.channels) {
      delete cleaned.channels.webhook;
    }
    if ('whatsapp' in cleaned.channels && cleaned.channels.whatsapp && 'webhookUrl' in cleaned.channels.whatsapp) {
      delete cleaned.channels.whatsapp.webhookUrl;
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
            (guilds !== undefined && (!guilds || typeof guilds !== 'object' || Array.isArray(guilds) ||
              Object.keys(guilds).length !== new Set(guildIds).size ||
              guildIds.some(id => !Object.prototype.hasOwnProperty.call(guilds, id))))) {
          throw new Error('Discord guild IDs conflict with native guild settings; review them before saving.');
        }
      }
      nextChannels.discord = {
        ...existingDiscord,
        enabled: uiChannels.discord.enabled ?? false,
        ...(uiChannels.discord.botToken ? { token: uiChannels.discord.botToken } : {}),
        ...(uiChannels.discord.clientId ? { applicationId: uiChannels.discord.clientId } : {}),
        ...(guildIds.length ? {
          groupPolicy: 'allowlist',
          guilds: existingDiscord.guilds ?? Object.fromEntries(guildIds.map(id => [id, {}]))
        } : {})
      };
    }
    if (uiChannels.slack && typeof uiChannels.slack === 'object') {
      nextChannels.slack = {
        ...(nextChannels.slack || {}),
        enabled: uiChannels.slack.enabled ?? false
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
  'evolution',
  'model_list',
  'channel_list',
  'tools',
  'heartbeat',
  'devices',
  'voice',
  'hooks',
  'events',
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

  const modelId = String(modelObj?.model || existingDefaults.model_name || 'qwen2.5-coder:7b').trim();
  const provider = String(modelObj?.provider || '').trim();
  const apiBase = String(modelObj?.baseUrl || modelObj?.base_url || '').trim();
  const apiKey = String(modelObj?.apiKey || modelObj?.api_key || '').trim();

  const workspaceDir =
    existingDefaults.workspace ||
    (Array.isArray(securityObj?.allowedDirectories) && securityObj.allowedDirectories[0]) ||
    '~/.picoclaw/workspace';

  next.agents = {
    list: Array.isArray(existingAgents.list) ? existingAgents.list : [],
    dispatch: existingAgents.dispatch && typeof existingAgents.dispatch === 'object'
      ? existingAgents.dispatch
      : { rules: [] },
    ...existingAgents,
    defaults: {
      workspace: workspaceDir,
      restrict_to_workspace:
        existingDefaults.restrict_to_workspace ?? (securityObj?.sandboxMode !== 'unrestricted'),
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
      ...(modelObj?.model ? { model_name: modelId } : {}),
      ...(modelObj?.maxTokens !== undefined ? { max_tokens: Number(modelObj.maxTokens) || 2048 } : {}),
      ...(modelObj?.contextWindow !== undefined ? { context_window: Number(modelObj.contextWindow) || 32000 } : {}),
      ...(modelObj?.temperature !== undefined ? { temperature: Number(modelObj.temperature) } : {}),
    },
  };

  const currentModelList = Array.isArray(next.model_list) ? [...next.model_list] : [];
  if (modelId) {
    const existingIdx = currentModelList.findIndex(
      (m: any) => m && (m.model_name === modelId || m.model === modelId)
    );
    if (existingIdx >= 0) {
      currentModelList[existingIdx] = {
        ...currentModelList[existingIdx],
        ...(provider ? { provider } : {}),
        model: modelId,
        ...(apiBase ? { api_base: apiBase } : {}),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
      };
    } else if (currentModelList.length > 0 && modelObj) {
      currentModelList[0] = {
        ...currentModelList[0],
        model_name: modelId,
        model: modelId,
        ...(provider ? { provider } : {}),
        ...(apiBase ? { api_base: apiBase } : {}),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
      };
    } else if (currentModelList.length === 0) {
      currentModelList.push({
        model_name: modelId,
        provider: provider || 'ollama',
        model: modelId,
        ...(apiBase ? { api_base: apiBase } : { api_base: 'http://localhost:11434' }),
        ...(apiKey ? { api_keys: [apiKey] } : {}),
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

