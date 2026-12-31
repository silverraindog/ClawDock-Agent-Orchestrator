import fs from 'fs';
import path from 'path';
import YAML from 'yaml';

export interface ConfigGeneratorDeps {
  resolveDefaultEverosUrl: () => string;
  generateZeroClawV4Toml: (cfg: any, existingNativeContent?: string) => string;
  sanitizePicoClawNativeObjectServer: (cfg: any, baseObj: Record<string, any> | null) => { sanitized: Record<string, any> };
  resolveAgentDiscordBotToken: (agentId: string, provided?: string) => { token: string };
}

export function parseModelAndProvider(
  rawInput: string,
  providerMapping: Record<string, string> = {},
  defaultFallbackModel = 'gemma4-soul:latest'
): { provider: string; model: string } {
  const KNOWN_PROVIDERS = new Set([
    'custom', 'ollama', 'openrouter', 'openai', 'anthropic',
    'gemini', 'google', 'groq', 'mistral', 'together', 'deepseek',
  ]);
  let raw = (!rawInput || rawInput === 'default') ? defaultFallbackModel : rawInput.trim();

  // Repair known corrupted single-token model names
  if (raw === 'latest') raw = 'gemma4-soul:latest';
  if (raw === '16b') raw = 'deepseek-coder-v2:16b';

  if (raw.startsWith('custom:ollama:')) {
    return { provider: 'custom', model: raw.slice('custom:ollama:'.length) };
  }
  if (raw.startsWith('ollama:') || raw.startsWith('custom:')) {
    const modelPart = raw.slice(raw.indexOf(':') + 1);
    return { provider: 'custom', model: modelPart };
  }

  // Check if it starts with a recognized provider prefix (e.g. openrouter:anthropic/claude-3-7-sonnet)
  const firstColonIndex = raw.indexOf(':');
  if (firstColonIndex !== -1 && !raw.includes('://')) {
    const candidatePrefix = raw.slice(0, firstColonIndex).toLowerCase();
    if (KNOWN_PROVIDERS.has(candidatePrefix)) {
      const modelPart = raw.slice(firstColonIndex + 1);
      return { provider: candidatePrefix === 'ollama' ? 'custom' : candidatePrefix, model: modelPart };
    }
  }

  // No known provider prefix; whole string is model name (e.g. gemma4-soul:latest, deepseek-coder-v2:16b)
  const alias = providerMapping[raw];
  if (alias) {
    if (alias === 'local-ollama' || alias === 'ollama' || alias === 'custom:ollama' || alias === 'custom') {
      return { provider: 'custom', model: raw };
    }
    if (alias === 'remote-openrouter' || alias === 'openrouter') {
      return { provider: 'openrouter', model: raw };
    }
    if (alias === 'remote-openai' || alias === 'openai') {
      return { provider: 'openai', model: raw };
    }
    if (alias === 'remote-anthropic' || alias === 'anthropic') {
      return { provider: 'anthropic', model: raw };
    }
    return { provider: alias, model: raw };
  }

  // Default to custom provider for local cluster models
  return { provider: 'custom', model: raw };
}

export function readExistingZeroClawTomlServer(extraPaths: string[] = []): string {
  const candidates = [
    '/home/zeroclaw/config.toml',
    '/opt/bots/home/zeroclaw/config.toml',
    '/data/clawdock/zeroclaw.toml',
    path.join(process.cwd(), 'data', 'clawdock', 'zeroclaw.toml'),
    ...extraPaths,
  ];
  for (const cand of candidates) {
    try {
      if (cand && fs.existsSync(cand)) {
        const content = fs.readFileSync(cand, 'utf8');
        if (content.trim().length > 0) return content;
      }
    } catch {}
  }
  return '';
}

export function resolvePicoClawIntVersionServer(existingVersion: unknown, cfgVersion: unknown): number {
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

export function createConfigGenerators(deps: ConfigGeneratorDeps) {
  function readExistingHermesYamlServer(): string {
    const candidates = [
      '/home/hermes-agent/config.yaml',
      '/opt/bots/home/hermes-agent/config.yaml',
      '/data/clawdock/config.yaml',
      path.join(process.cwd(), 'data', 'clawdock', 'config.yaml'),
    ];
    for (const cand of candidates) {
      try {
        if (cand && fs.existsSync(cand)) {
          const content = fs.readFileSync(cand, 'utf8');
          if (content.trim().length > 0) return content;
        }
      } catch {}
    }
    return '';
  }

  function generateHermesYaml(cfg: any, existingYaml?: string): string {
    const m = cfg?.model || {};
    const sys = cfg?.system || {};
    const moa = cfg?.moa || {};
    const sec = cfg?.security || {};
    const sto = cfg?.storage || {};
    const env = cfg?.customEnv || {};
    const fb = cfg?.fallback || {};
    const web = cfg?.web || {};
    const providerMapping: Record<string, string> = { ...(moa?.providerMapping || {}), ...(cfg?.providerMapping || {}) };
    delete providerMapping['latest'];
    delete providerMapping['16b'];

    const rawModel = m?.default || m?.model || 'gemma4-soul:latest';
    const model = (rawModel === 'default' || rawModel === 'latest') ? 'gemma4-soul:latest' : rawModel;
    const rawProvider = m?.provider || 'custom';
    const isOllamaLocal = rawProvider === 'ollama' || (rawProvider === 'custom' && (m?.baseUrl?.includes('192.168.1.49') || m?.baseUrl === 'http://192.168.1.49:11434'));
    const finalProvider = isOllamaLocal ? 'custom' : (rawProvider || 'custom');
    const finalApiKey = m?.apiKey || '';
    const rawBaseUrl = m?.baseUrl || (isOllamaLocal ? 'http://192.168.1.49:11434' : '');
    const finalBaseUrl = rawBaseUrl || (isOllamaLocal ? 'http://192.168.1.49:11434' : '');
    const finalBaseUrlV1 = rawBaseUrl
      ? (rawBaseUrl.endsWith('/v1') ? rawBaseUrl : rawBaseUrl + '/v1')
      : (isOllamaLocal ? 'http://192.168.1.49:11434/v1' : '');

    const rawProposers = (moa?.proposerModels && moa.proposerModels.length > 0)
      ? moa.proposerModels
      : ['gemma4-soul:latest', 'deepseek-coder-v2:16b', 'qwen2-5-coder-7b-32k:latest'];

    const referenceModelsList = rawProposers.map((rawModelName: any) => {
      let resolved;
      if (typeof rawModelName === 'string') {
        const s = rawModelName === 'latest' ? 'gemma4-soul:latest' : rawModelName === '16b' ? 'deepseek-coder-v2:16b' : rawModelName;
        resolved = parseModelAndProvider(s, providerMapping, 'gemma4-soul:latest');
      } else {
        const p = rawModelName.provider || '';
        const mod = rawModelName.model || 'gemma4-soul:latest';
        if (p && !['custom', 'ollama', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(p)) {
          resolved = { provider: 'custom', model: `${p}:${mod}` };
        } else {
          resolved = {
            provider: (p === 'custom:ollama' || p === 'ollama' || !p) ? 'custom' : p,
            model: mod === 'latest' ? 'gemma4-soul:latest' : mod === '16b' ? 'deepseek-coder-v2:16b' : mod,
          };
        }
      }

      const itemProv = (resolved.provider === 'custom:ollama' || resolved.provider === 'ollama') ? 'custom' : resolved.provider;
      const itemBaseUrl = itemProv === 'custom'
        ? finalBaseUrlV1
        : itemProv === 'openrouter'
          ? 'https://openrouter.ai/api/v1'
          : itemProv === 'openai'
            ? 'https://api.openai.com/v1'
            : itemProv === 'anthropic'
              ? 'https://api.anthropic.com/v1'
              : '';
      const itemApiKey = itemProv === 'custom'
        ? (finalApiKey || 'ollama')
        : itemProv === 'openrouter'
          ? (moa?.apiKey || fb?.apiKey || m?.apiKey || process.env.OPENROUTER_API_KEY || '')
          : (moa?.apiKey || m?.apiKey || '');

      return `        - provider: ${itemProv}
          model: ${resolved.model}
          base_url: ${itemBaseUrl || finalBaseUrlV1}
          api_key: ${itemApiKey || finalApiKey}
          enabled: true`;
    }).join('\n');

    let rawAgg = moa?.aggregatorModel || model || 'gemma4-soul:latest';
    if (rawAgg === 'latest') rawAgg = 'gemma4-soul:latest';
    if (rawAgg === '16b') rawAgg = 'deepseek-coder-v2:16b';

    let resolvedAgg;
    if (typeof rawAgg === 'string') {
      resolvedAgg = parseModelAndProvider(rawAgg, providerMapping, model || 'gemma4-soul:latest');
    } else {
      const p = rawAgg.provider || '';
      const mod = rawAgg.model || model || 'gemma4-soul:latest';
      if (p && !['custom', 'ollama', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(p)) {
        resolvedAgg = { provider: 'custom', model: `${p}:${mod}` };
      } else {
        resolvedAgg = {
          provider: (p === 'custom:ollama' || p === 'ollama' || !p) ? 'custom' : p,
          model: mod === 'latest' ? 'gemma4-soul:latest' : mod === '16b' ? 'deepseek-coder-v2:16b' : mod,
        };
      }
    }

    let aggProv = resolvedAgg.provider;
    if (aggProv === 'custom:ollama' || aggProv === 'ollama' || !['custom', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(aggProv)) {
      aggProv = 'custom';
    }
    const aggModel = resolvedAgg.model;
    const aggBaseUrl = aggProv === 'custom'
      ? finalBaseUrlV1
      : aggProv === 'openrouter'
        ? 'https://openrouter.ai/api/v1'
        : aggProv === 'openai'
          ? 'https://api.openai.com/v1'
          : '';
    const aggApiKey = aggProv === 'custom'
      ? (finalApiKey || 'ollama')
      : aggProv === 'openrouter'
        ? (moa?.aggregatorApiKey || fb?.apiKey || m?.apiKey || process.env.OPENROUTER_API_KEY || '')
        : (moa?.apiKey || m?.apiKey || '');

    const fbProvider = fb?.provider || fb?.fallbackProvider || 'openrouter';
    const fbModel = fb?.model || fb?.fallbackModel || 'anthropic/claude-3.7-sonnet';
    const fbApiKey = fb?.apiKey || '';
    const fbBaseUrl = fb?.baseUrl || 'https://openrouter.ai/api/v1';

    const uniqueMappings = new Map<string, string>();
    if (aggModel) {
      uniqueMappings.set(aggModel, aggProv);
    }
    rawProposers.forEach((p: any) => {
      const pName = typeof p === 'string' ? (p === 'latest' ? 'gemma4-soul:latest' : p === '16b' ? 'deepseek-coder-v2:16b' : p) : p?.model || p?.name;
      if (pName) {
        const pProv = parseModelAndProvider(pName, providerMapping, 'gemma4-soul:latest').provider;
        uniqueMappings.set(pName, pProv);
      }
    });
    const providerMappingLines = Array.from(uniqueMappings.entries())
      .map(([k, v]) => `    ${k}: "${v}"`)
      .join('\n');

    const rawHermesYaml = typeof existingYaml === 'string' ? existingYaml : readExistingHermesYamlServer();
    let existingDoc: Record<string, any> | null = null;
    if (rawHermesYaml.trim()) {
      try {
        const parsedYaml = YAML.parse(rawHermesYaml);
        if (parsedYaml && typeof parsedYaml === 'object' && !Array.isArray(parsedYaml)) {
          existingDoc = parsedYaml as Record<string, any>;
        }
      } catch {}
    }
    const existingEnv = existingDoc?.env && typeof existingDoc.env === 'object' && !Array.isArray(existingDoc.env)
      ? existingDoc.env as Record<string, unknown>
      : {};
    const existingMcpServers =
      existingDoc?.mcp_servers && typeof existingDoc.mcp_servers === 'object' && !Array.isArray(existingDoc.mcp_servers)
        ? { ...(existingDoc.mcp_servers as Record<string, any>) }
        : {};

    const everosActive = (sto?.memoryBackend ?? 'everos') === 'everos' || Boolean(sto?.syncWithEverOS);
    const defaultEverosUrl = deps.resolveDefaultEverosUrl();
    const rawStorageUrl = typeof sto?.vectorDbUrl === 'string' ? sto.vectorDbUrl.trim().replace(/\/+$/, '') : '';
    const rawCustomUrl = typeof env?.EVEROS_BASE_URL === 'string' ? env.EVEROS_BASE_URL.trim().replace(/\/+$/, '') : '';
    const rawExistingUrl = typeof existingEnv?.EVEROS_BASE_URL === 'string' ? String(existingEnv.EVEROS_BASE_URL).trim().replace(/\/+$/, '') : '';
    const everosUrl = (rawStorageUrl && rawStorageUrl !== 'http://everos:8888'
      ? rawStorageUrl
      : rawCustomUrl || rawStorageUrl || rawExistingUrl || defaultEverosUrl) || 'http://everos:8888';
    const everosUserId = String(env?.EVEROS_USER_ID || existingEnv?.EVEROS_USER_ID || 'hermes').trim() || 'hermes';
    const everosTransport = String(env?.EVEROS_MCP_TRANSPORT || existingEnv?.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';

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

    if (everosActive) {
      const prevEveros =
        existingMcpServers.everos && typeof existingMcpServers.everos === 'object' && !Array.isArray(existingMcpServers.everos)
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
    const mcpServersBlock =
      Object.keys(existingMcpServers).length > 0
        ? `\n${YAML.stringify({ mcp_servers: existingMcpServers }, { lineWidth: 0 }).trimEnd()}\n`
        : '';

    return `version: "1.0.0"
agent_id: "${cfg?.agentId || 'hermes-agent'}"
agent_name: "${sys?.agentName || 'Hermes Code Assistant'}"
persona: "${sys?.personaName || 'Hermes Prime'}"
system_preset: "${sys?.preset || 'engineer'}"
system_prompt: "${(sys?.systemPrompt || '').replace(/"/g, '\\"')}"

model:
  provider: ${finalProvider}
  apiKey: "${(finalApiKey || '').replace(/"/g, '\\"')}"
  temperature: ${m?.temperature ?? 0.3}
  reasoningEffort: "${m?.reasoningEffort || 'high'}"
  maxTokens: ${m?.maxTokens ?? 8192}
  contextWindow: ${m?.contextWindow ?? 200000}
  baseUrl: "${finalBaseUrl}"
  topP: ${m?.topP ?? 0.95}
  default: "${model}"
  base_url: "${finalBaseUrlV1}"

web:
  backend: ${web?.backend || 'exa'}
  provider_tier:
    exa: ${web?.provider_tier?.exa || 'free'}

fallback:
  enabled: ${fb?.enabled ?? true}
  strategy: "${fb?.strategy || 'on_offline'}"
  target_agent_id: "${fb?.targetAgentId || 'zeroclaw'}"
  latency_threshold_ms: ${fb?.latencyThresholdMs ?? 3000}
  provider: "${fbProvider}"
  model: "${fbModel}"
  api_key: "${fbApiKey.replace(/"/g, '\\"')}"
  base_url: "${fbBaseUrl}"
  use_proxy: ${fb?.useProxy !== false}

channels:
  telegram:
    enabled: ${cfg?.channels?.telegram?.enabled ?? true}
    bot_token: "${(cfg?.channels?.telegram?.botToken || 'env:TELEGRAM_BOT_TOKEN').replace(/"/g, '\\"')}"
    allowed_users: ["@developer", "@admin"]
    mode: "polling"
  discord:
    enabled: ${Boolean(cfg?.channels?.discord?.enabled)}
  webhook:
    enabled: ${cfg?.channels?.webhook?.enabled ?? true}
    port: ${cfg?.channels?.webhook?.port ?? 8080}
    auth_token: "${(cfg?.channels?.webhook?.authToken || process.env.HERMES_WEBHOOK_AUTH_TOKEN || '').replace(/"/g, '\\"')}"

discord:
  enabled: ${Boolean(cfg?.channels?.discord?.enabled)}
  require_mention: ${cfg?.channels?.discord?.requireMention !== false}
  auto_thread: ${cfg?.channels?.discord?.autoThread !== false}
  ignore_no_mention: ${cfg?.channels?.discord?.ignoreNoMention !== false}${cfg?.channels?.discord?.allowAllUsers ? '\n  allow_all_users: true' : ''}${cfg?.channels?.discord?.homeChannel ? `\n  home_channel: "${String(cfg.channels.discord.homeChannel).trim().replace(/"/g, '\\"')}"` : ''}${cfg?.channels?.discord?.commandSyncPolicy ? `\n  command_sync_policy: "${String(cfg.channels.discord.commandSyncPolicy).trim().replace(/"/g, '\\"')}"` : ''}${cfg?.channels?.discord?.webhookUrl ? `\n  webhook_url: "${String(cfg.channels.discord.webhookUrl).trim().replace(/"/g, '\\"')}"` : ''}

security:
  sandbox_mode: "${sec?.sandboxMode || 'docker_isolated'}"
  allowed_directories:
    - "/workspace"
    - "/tmp/agent-scratch"
    - "/var/log/hermes"
  max_execution_time_sec: ${sec?.maxExecutionTimeSec ?? 120}
  block_network_access: ${sec?.blockNetworkAccess ?? false}
  require_approval_for_commands: ${sec?.requireApprovalForCommands ?? false}

storage:
  memory_backend: "${sto?.memoryBackend || 'everos'}"
  db_path: "${sto?.dbPath || '/data/everos/memories'}"
  auto_summarize_interval: ${sto?.autoSummarizeInterval ?? 25}
  max_history_turns: ${sto?.maxHistoryTurns ?? 100}
  vector_db_url: "${everosUrl}"
  embedding_cache_size_mb: ${sto?.embeddingCacheSizeMb ?? 256}

moa:
  enabled: ${moa?.enabled ?? true}
  provider_endpoints:
    custom: "${finalBaseUrl}"
    ollama: "${finalBaseUrl}"
    custom:ollama: "${finalBaseUrl}"
    local-ollama: "${finalBaseUrl}"
    openrouter: "https://openrouter.ai/api/v1"
  provider_mapping:
${providerMappingLines}
  presets:
    default:
      reference_models:
${referenceModelsList}
      aggregator:
        provider: ${aggProv}
        model: ${aggModel}
        base_url: ${aggBaseUrl || finalBaseUrlV1}
        api_key: ${aggApiKey || finalApiKey}
      degraded_reference_policy: loud
      fanout: user_turn
  reference_models:
${referenceModelsList}
  aggregator:
    provider: ${aggProv}
    model: ${aggModel}
    base_url: ${aggBaseUrl || finalBaseUrlV1}
    api_key: ${aggApiKey || finalApiKey}
  degraded_reference_policy: loud
  max_tokens: 4096
  fanout: user_turn
  rounds: ${moa?.rounds ?? 2}
  temperature_spread: ${moa?.temperatureSpread ?? 0.3}
  consensus_threshold: ${moa?.consensusThreshold ?? 0.85}
${mcpServersBlock}
env:
${envLines || '  HERMES_LOG_LEVEL: "INFO"'}
`;
  }

  function generateZeroClawToml(cfg: any, existingNativeContent?: string): string {
    return deps.generateZeroClawV4Toml(cfg, existingNativeContent ?? readExistingZeroClawTomlServer());
  }

  function generatePicoClawJsonServer(cfg: any, existingPaths: string[]): string {
    let baseObj: Record<string, any> | null = null;
    for (const cand of existingPaths) {
      try {
        if (fs.existsSync(cand)) {
          const parsed = JSON.parse(fs.readFileSync(cand, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            baseObj = parsed;
            break;
          }
        }
      } catch {}
    }

    const intVersion = resolvePicoClawIntVersionServer(baseObj?.version, cfg?.version);
    const { sanitized } = deps.sanitizePicoClawNativeObjectServer(
      {
        ...(cfg && typeof cfg === 'object' ? cfg : {}),
        version: intVersion,
      },
      baseObj
    );
    if (cfg?.channels?.discord && typeof cfg.channels.discord === 'object') {
      const { token: envTok } = deps.resolveAgentDiscordBotToken('picoclaw', String(cfg.channels.discord.botToken || ''));
      const existingDc = sanitized.channel_list && typeof sanitized.channel_list.discord === 'object'
        ? sanitized.channel_list.discord
        : null;
      if (existingDc || (cfg.channels.discord.enabled && envTok)) {
        const allowSrc = String(cfg.channels.discord.allowedUsers || '').trim();
        const allowFrom = 'allowedUsers' in cfg.channels.discord
          ? (allowSrc ? allowSrc.split(',').map((s: string) => s.trim()).filter(Boolean) : [])
          : (Array.isArray(existingDc?.allow_from) ? existingDc.allow_from : []);
        sanitized.channel_list = sanitized.channel_list && typeof sanitized.channel_list === 'object'
          ? sanitized.channel_list
          : {};
        sanitized.channel_list.discord = {
          ...(existingDc || {}),
          enabled: Boolean(cfg.channels.discord.enabled),
          type: String(existingDc?.type || 'discord'),
          allow_from: allowFrom,
          settings: {
            ...(existingDc?.settings && typeof existingDc.settings === 'object' ? existingDc.settings : {}),
            token: 'env:PICOCLAW_CHANNELS_DISCORD_TOKEN',
            ...(cfg.channels.discord.requireMention !== undefined
              ? { mention_only: Boolean(cfg.channels.discord.requireMention) }
              : {}),
          },
        };
      }
    }
    return JSON.stringify(sanitized, null, 2);
  }

  return {
    parseModelAndProvider,
    readExistingZeroClawTomlServer,
    resolvePicoClawIntVersionServer,
    generateHermesYaml,
    generateZeroClawToml,
    generatePicoClawJsonServer,
  };
}
