/**
 * Agent configuration retrieval, native file/volume synchronization, pre-save sanitization,
 * and default runtime state descriptors extracted from server.ts.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import YAML from 'yaml';
import * as TOML from 'smol-toml';

import {
  SqliteSchemaMigrator,
  convertLegacyVersionToInt,
  sanitizeConfigPreSave,
  sanitizePicoClawNativeObjectServer,
  sanitizeRawConfigContentPreSave,
} from '../src/utils/backendConfigMigration';
import {
  extractZeroClawV4Fields,
  mergeZeroClawTomlConfig,
} from '../src/utils/configParser';
import { DEFAULT_NATIVE_FILES } from './defaultNativeFiles';
import {
  AGENT_CONTAINER_MAPPING,
  getDockerExecEnv,
  hasDockerControlChannel,
} from './dockerControl';
import { isSafeContainerPath, isSafeContainerRef, runDockerFileSync } from './dockerExec';
import { isEnvPlaceholderOrMaskServer, resolveRuntimeConfigSecrets } from './discordHelpers';
import { normalizeEverosUrlServer, syncAgentEverosEnvVarsServer } from './everosHelpers';
import { loadClawdockPersistence, mergePersistenceSafelyServer } from './persistence';

export interface ServerAgentRuntimeState {
  status: string;
  containerId: string;
  containerName?: string;
  logs: string[];
  version?: string;
  dockerImage?: string;
  startedAt?: string;
  uptimeSeconds?: number;
  uptimeHistory?: number[];
  latencyHistory?: number[];
  uptimePct?: number;
  avgLatencyMs?: number;
}

export function createDefaultInitialAgentStates(): Record<string, ServerAgentRuntimeState> {
  return {
    'hermes-agent': {
      status: 'running',
      containerId: 'c108a94fd32b',
      version: 'v0.9.4',
      dockerImage: 'nousresearch/hermes-agent:latest',
      startedAt: new Date(Date.now() - 14230 * 1000).toISOString(),
      uptimeSeconds: 14230,
      uptimePct: 99.4,
      avgLatencyMs: 142,
      logs: [
        '[Hermes Core] Initializing Nous Hermes 3.11 Runtime in Docker...',
        '[Hermes Core] Mounting workspace volume at /workspace',
        '[Hermes Core] SKILL.md specification engine loaded (9 skills active)',
        '[Hermes Core] Channel listener: Telegram polling active [@developer, @admin]',
        '[Hermes Core] Ready for autonomous tasks on port 8080',
      ],
    },
    zeroclaw: {
      status: 'stopped',
      containerId: 'c2049b1a59ef',
      version: 'v0.4.2',
      dockerImage: 'zeroclaw/zeroclaw:latest',
      uptimeSeconds: 0,
      uptimePct: 98.1,
      avgLatencyMs: 58,
      logs: [
        '[ZeroClaw Daemon] Tokio runtime initialized (<15MB footprint)',
        '[ZeroClaw Daemon] Local state loaded at /var/zeroclaw/config.toml',
        '[ZeroClaw Daemon] Ready on port 8081',
      ],
    },
    openclaw: {
      status: 'running',
      containerId: 'c3098e72ba1c',
      version: 'v2.1.0',
      dockerImage: 'openclaw/openclaw:latest',
      startedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
      uptimeSeconds: 3600,
      uptimePct: 97.8,
      avgLatencyMs: 94,
      logs: [
        '[OpenClaw Hub] Gateway server listening on 0.0.0.0:8082',
        '[OpenClaw Hub] SQLite database connected at /home/openclaw/state/openclaw.sqlite',
      ],
    },
    picoclaw: {
      status: 'running',
      containerId: 'c4021d98bc43',
      version: 'v1.0.0',
      dockerImage: 'sipeed/picoclaw:latest',
      startedAt: new Date(Date.now() - 28400 * 1000).toISOString(),
      uptimeSeconds: 28400,
      uptimePct: 99.9,
      avgLatencyMs: 41,
      logs: [
        '[PicoClaw Edge] Sipeed Go engine initialized (Memory: 9.4MB)',
        '[PicoClaw Edge] WebUI Gateway listening on 0.0.0.0:8083',
      ],
    },
  };
}

export const DISCOVERED_HOST_CONTAINER_PRESETS = [
  {
    id: 'c108a94fd32b',
    name: 'hermes-agent-core',
    image: 'ghcr.io/nousresearch/hermes-agent:latest',
    status: 'running',
    state: 'Up 4 hours',
    created: '4 hours ago',
    ports: '0.0.0.0:8080->8080/tcp',
    suggestedAgentId: 'hermes-agent',
    matchReason: 'Container name & image match Nous Research Hermes Agent',
    confidence: 'high',
  },
  {
    id: 'b94101e4aa22',
    name: 'zeroclaw',
    image: 'zeroclaw/zeroclaw:latest',
    status: 'stopped',
    state: 'Exited (0) 18 mins ago',
    created: '2 days ago',
    ports: '8081/tcp',
    suggestedAgentId: 'zeroclaw',
    matchReason: 'Container name & image match ZeroClaw Rust runtime',
    confidence: 'high',
  },
  {
    id: 'f77012bc091e',
    name: 'openclaw-gateway',
    image: 'openclaw/openclaw:latest',
    status: 'running',
    state: 'Up 1 hour',
    created: '1 day ago',
    ports: '0.0.0.0:8082->8082/tcp',
    suggestedAgentId: 'openclaw',
    matchReason: 'Image matches OpenClaw Foundation container',
    confidence: 'high',
  },
  {
    id: 'e4991ac89b10',
    name: 'picoclaw-launcher',
    image: 'sipeed/picoclaw:latest',
    status: 'running',
    state: 'Up 6 hours',
    created: '6 hours ago',
    ports: '0.0.0.0:8083->8083/tcp',
    suggestedAgentId: 'picoclaw',
    matchReason: 'Container name & image match Sipeed PicoClaw Edge',
    confidence: 'high',
  },
  {
    id: 'a88390bbf12c',
    name: 'hermes-agent',
    image: 'nousresearch/hermes:v0.9.3',
    status: 'stopped',
    state: 'Exited (137) 3 hours ago',
    created: '3 hours ago',
    ports: '8080/tcp',
    suggestedAgentId: 'hermes-agent',
    matchReason: 'Name matches wildcard *hermes*',
    confidence: 'medium',
  },
  {
    id: 'd9124401bb7a',
    name: 'openclaw-gateway-legacy',
    image: 'ghcr.io/openclaw/gateway:edge',
    status: 'running',
    state: 'Up 30 mins',
    created: '30 mins ago',
    ports: '0.0.0.0:18082->8082/tcp',
    suggestedAgentId: 'openclaw',
    matchReason: 'Name matches wildcard *openclaw*',
    confidence: 'medium',
  },
];

export interface AgentConfigRuntimeDeps {
  getAgentStates: () => Record<string, ServerAgentRuntimeState>;
  configMigrator: SqliteSchemaMigrator;
  saveClawdockPersistence: (data: Record<string, any>, contextLabel?: string, forceGatewayAudit?: boolean) => void;
  savePersistentState: () => void;
  sanitizeOpenClawNativeObjectServer: (obj: any, persistGw?: any) => Record<string, any>;
  resolveOpenClawRuntimeContentServer: (raw: string, overrides?: Record<string, string>, discordInput?: any) => string;
  ensurePicoclawDiscordChannelJsonServer: (raw: string, discordInput?: any, overrides?: Record<string, string>) => string;
  resolveZeroClawRuntimeTomlSecretsServer: (raw: string, discordInput: any, overrides?: Record<string, string>, opts?: { preserveExistingIfEmpty?: boolean }) => string;
  syncAgentDiscordEnvVarsServer: (agentId: string, discordInput: any, opts?: { ensureTemplateKeys?: boolean }) => { runtimeOverrides: Record<string, string> };
  generateHermesYaml: (cfg: any) => string;
  generateZeroClawToml: (cfg: any) => string;
  generatePicoClawJsonServer: (cfg: any, paths: string[]) => string;
}

export function ensureNativeConfigFiles(): void {
  const baseDir = path.join(process.cwd(), 'data', 'clawdock');
  try {
    fs.mkdirSync(baseDir, { recursive: true });
  } catch {}
  try {
    fs.mkdirSync('/data/clawdock', { recursive: true });
  } catch {}

  for (const [, def] of Object.entries(DEFAULT_NATIVE_FILES)) {
    const relFile = path.join(baseDir, def.fileName);
    const absFile = `/data/clawdock/${def.fileName}`;

    let shouldWriteRel = true;
    try {
      if (fs.existsSync(relFile)) {
        const stats = fs.statSync(relFile);
        if (stats.size > 10) shouldWriteRel = false;
      }
    } catch {}

    if (shouldWriteRel) {
      try {
        fs.writeFileSync(relFile, def.content, 'utf8');
      } catch (e) {
        console.error('Write relFile error:', e);
      }
    }

    try {
      if (!fs.existsSync(absFile) || fs.statSync(absFile).size <= 10) {
        fs.writeFileSync(absFile, def.content, 'utf8');
      }
    } catch {}
  }
}

export function createAgentConfigRuntime(deps: AgentConfigRuntimeDeps): {
  getAgentConfigData: (agentId: string, requestedFormatVersion?: string) => any;
  handleSaveAgentConfig: express.RequestHandler;
  sanitizePicoClawRuntimeFilesBeforeStartServer: () => void;
} {
  const getAgentConfigData = (agentId: string, requestedFormatVersion?: string) => {
    ensureNativeConfigFiles();
    const agentStates = deps.getAgentStates();

    const isExplicitV1 = requestedFormatVersion === 'v1' || (agentId === 'openclaw' && requestedFormatVersion === 'v1');
    const agentStateVer = agentStates[agentId]?.version || '';
    const isAgentV1 = agentId === 'openclaw' && agentStateVer.startsWith('v1.');

    let def = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
    if (agentId === 'openclaw' && (isExplicitV1 || (isAgentV1 && requestedFormatVersion !== 'v2'))) {
      def = DEFAULT_NATIVE_FILES['openclaw-v1'] || def;
    }

    const nativeFileName = def.fileName;
    const nativeFormat = def.format;
    const defaultContent = def.content;

    const absPath = `/data/clawdock/${nativeFileName}`;
    const relPath = path.join(process.cwd(), 'data', 'clawdock', nativeFileName);
    let filePath = relPath;
    let nativeContent = defaultContent;
    let source = 'clawdock_mount_file';

    const hasDockerSocket = hasDockerControlChannel();

    let foundLocalOrRuntime = false;
    const zeroClawRuntimeCandidates =
      agentId === 'zeroclaw' ? ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml'] : [];
    for (const rtPath of zeroClawRuntimeCandidates) {
      try {
        if (fs.existsSync(rtPath) && fs.statSync(rtPath).size > 10) {
          nativeContent = fs.readFileSync(rtPath, 'utf8');
          filePath = rtPath;
          source = `runtime_home_file:${rtPath}`;
          foundLocalOrRuntime = true;
          break;
        }
      } catch {}
    }

    if (!foundLocalOrRuntime && fs.existsSync(absPath) && fs.statSync(absPath).size > 10) {
      nativeContent = fs.readFileSync(absPath, 'utf8');
      filePath = absPath;
      source = 'clawdock_mount_file';
      foundLocalOrRuntime = true;
    } else if (!foundLocalOrRuntime && fs.existsSync(relPath) && fs.statSync(relPath).size > 10) {
      nativeContent = fs.readFileSync(relPath, 'utf8');
      filePath = relPath;
      source = 'clawdock_mount_file';
      foundLocalOrRuntime = true;
    }

    if (!foundLocalOrRuntime && hasDockerSocket) {
      let containerNames = [agentId];
      if (agentId === 'openclaw') containerNames = ['openclaw-hub', 'openclaw'];
      else if (agentId === 'zeroclaw') containerNames = ['zeroclaw-daemon', 'zeroclaw'];
      else if (agentId === 'picoclaw') containerNames = ['picoclaw-edge', 'picoclaw'];
      else containerNames = ['hermes-agent-core', 'hermes-agent', agentId];

      for (const cName of containerNames) {
        if (!isSafeContainerRef(cName)) continue;
        try {
          const binName = agentId.replace('-agent', '');
          const output = runDockerFileSync(['exec', cName, binName, 'config', 'show'], {
            timeout: 500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          });
          if (output && output.trim().length > 10) {
            nativeContent = output.trim();
            source = `docker_exec_${cName}_config_show`;
            try {
              const toCache =
                agentId === 'zeroclaw'
                  ? sanitizeRawConfigContentPreSave(nativeContent, 'toml', 'zeroclaw').content
                  : nativeContent;
              fs.writeFileSync(relPath, toCache, 'utf8');
              fs.writeFileSync(absPath, toCache, 'utf8');
            } catch {}
            break;
          }
        } catch {}
      }
    }

    if (!nativeContent || nativeContent.length < 10) {
      nativeContent = defaultContent;
      source = 'default_template';
      try {
        fs.writeFileSync(relPath, defaultContent, 'utf8');
      } catch {}
    }

    let parsedModelProvider =
      agentId === 'zeroclaw'
        ? 'deepseek'
        : agentId === 'openclaw'
          ? 'openai'
          : agentId === 'picoclaw'
            ? 'ollama'
            : 'anthropic';
    let parsedModelName =
      agentId === 'zeroclaw'
        ? 'deepseek-r1'
        : agentId === 'openclaw'
          ? 'gpt-4o'
          : agentId === 'picoclaw'
            ? 'qwen2.5-coder:7b'
            : 'claude-3-7-sonnet';
    let parsedModelBaseUrl = '';
    let parsedTemperature = 0.2;
    let parsedMaxTokens = agentId === 'hermes-agent' ? 8192 : 4096;
    let parsedContextWindow = agentId === 'hermes-agent' ? 200000 : agentId === 'zeroclaw' ? 64000 : 128000;
    let parsedSandboxMode = 'docker_isolated';
    let parsedMemoryBackend = 'everos';
    let parsedNativeStorage: Record<string, any> | null = null;
    let parsedNativeTomlDiscord: Record<string, any> | null = null;
    let parsedNativeTomlTelegram: Record<string, any> | null = null;
    let parsedAgentName = agentId;
    let parsedSystemPrompt = `You are ${agentId}, an autonomous AI assistant.`;
    let moaEnabled = agentId === 'hermes-agent';
    let parsedMoaProposers: string[] = ['claude-3-7-sonnet', 'deepseek-r1', 'gpt-4o'];
    let parsedMoaAggregator = '';
    let parsedMoaMapping: Record<string, string> = {};
    let parsedMoaRounds = 2;
    let parsedMoaTempSpread = 0.3;
    let parsedMoaConsensus = 0.85;
    let detectedOpenClawVersion: 'v1' | 'v2' = 'v2';

    let parsedFallback: any = {
      enabled: agentId === 'hermes-agent' || agentId === 'openclaw',
      targetAgentId: agentId === 'zeroclaw' ? 'picoclaw' : agentId === 'openclaw' ? 'hermes-agent' : 'zeroclaw',
      strategy: agentId === 'picoclaw' ? 'on_latency' : agentId === 'openclaw' ? 'on_error' : 'on_offline',
      latencyThresholdMs: 3000,
      fallbackProvider: agentId === 'zeroclaw' ? 'mistral' : agentId === 'openclaw' ? 'deepseek' : 'ollama',
      fallbackModel:
        agentId === 'zeroclaw'
          ? 'mistral-7b-instruct'
          : agentId === 'openclaw'
            ? 'deepseek-chat'
            : agentId === 'picoclaw'
              ? 'picolm-1.1b'
              : 'hermes-3-llama-3.1-8b',
      provider: agentId === 'zeroclaw' ? 'mistral' : agentId === 'openclaw' ? 'deepseek' : 'ollama',
      model:
        agentId === 'zeroclaw'
          ? 'mistral-7b-instruct'
          : agentId === 'openclaw'
            ? 'deepseek-chat'
            : agentId === 'picoclaw'
              ? 'picolm-1.1b'
              : 'hermes-3-llama-3.1-8b',
      apiKey: '',
      baseUrl: '',
      useProxy: true,
    };

    try {
      const persist = loadClawdockPersistence();
      const stored = persist?.configs?.[agentId];
      if (stored?.fallback) {
        parsedFallback = { ...parsedFallback, ...stored.fallback };
      }
    } catch {}

    try {
      if (nativeFormat === 'json') {
        const parsedJson = JSON.parse(nativeContent);
        if (agentId === 'openclaw') {
          const isV2 = Boolean(
            parsedJson.meta ||
              parsedJson.gateway ||
              parsedJson.agents?.defaults ||
              parsedJson.agents?.entries ||
              parsedJson.models?.providers ||
              (parsedJson.version && String(parsedJson.version).startsWith('2.'))
          );
          detectedOpenClawVersion = isV2 ? 'v2' : 'v1';

          if (isV2) {
            const entry =
              parsedJson.agents?.entries?.openclaw ||
              parsedJson.agents?.entries?.[Object.keys(parsedJson.agents?.entries || {})[0]];
            if (entry?.name) parsedAgentName = entry.name;
            if (entry?.description) parsedSystemPrompt = entry.description;

            const modelRef = entry?.model || parsedJson.agents?.defaults?.model;
            const modelStr = typeof modelRef === 'string' ? modelRef : modelRef?.primary || '';
            if (modelStr.includes('/')) {
              const parts = modelStr.split('/');
              parsedModelProvider = parts[0];
              parsedModelName = parts.slice(1).join('/');
            } else if (modelStr) {
              parsedModelName = modelStr;
            }
          } else {
            if (parsedJson.name) parsedAgentName = parsedJson.name;
            if (parsedJson.model?.provider) parsedModelProvider = parsedJson.model.provider;
            if (parsedJson.model?.model) parsedModelName = parsedJson.model.model;
            if (parsedJson.model?.temperature !== undefined) parsedTemperature = Number(parsedJson.model.temperature);
            if (parsedJson.system?.systemPrompt) parsedSystemPrompt = parsedJson.system.systemPrompt;
          }
        } else {
          if (parsedJson.name) parsedAgentName = parsedJson.name;
          if (parsedJson.model?.provider) parsedModelProvider = parsedJson.model.provider;
          if (parsedJson.model?.model) parsedModelName = parsedJson.model.model;
          if (parsedJson.model?.temperature !== undefined) parsedTemperature = Number(parsedJson.model.temperature);
          if (agentId === 'picoclaw' && parsedJson.agents?.defaults) {
            if (parsedJson.agents.defaults.model_name) parsedModelName = parsedJson.agents.defaults.model_name;
            if (parsedJson.agents.defaults.temperature !== undefined)
              parsedTemperature = Number(parsedJson.agents.defaults.temperature);
          }
          if (agentId === 'picoclaw' && Array.isArray(parsedJson.model_list) && parsedJson.model_list[0]) {
            if (parsedJson.model_list[0].provider) parsedModelProvider = parsedJson.model_list[0].provider;
            if (parsedJson.model_list[0].api_base) parsedModelBaseUrl = parsedJson.model_list[0].api_base;
          }
          if (parsedJson.security?.sandboxMode || parsedJson.security?.sandbox_mode) {
            parsedSandboxMode = parsedJson.security.sandboxMode || parsedJson.security.sandbox_mode;
          }
          if (parsedJson.storage?.memoryBackend || parsedJson.storage?.memory_backend) {
            parsedMemoryBackend = parsedJson.storage.memoryBackend || parsedJson.storage.memory_backend;
          }
          if (parsedJson.system?.systemPrompt) parsedSystemPrompt = parsedJson.system.systemPrompt;
        }

        if (parsedJson.fallback && typeof parsedJson.fallback === 'object') {
          const fb = parsedJson.fallback;
          parsedFallback = {
            ...parsedFallback,
            ...fb,
            enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
            apiKey: fb.apiKey || fb.api_key || parsedFallback.apiKey || '',
            baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
            provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
            model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model,
          };
        }
      } else if (nativeFormat === 'toml') {
        const parsedToml: any = TOML.parse(nativeContent);
        const v4 = extractZeroClawV4Fields(parsedToml);
        if (v4.isV4) {
          if (v4.agentName) parsedAgentName = v4.agentName;
          if (v4.systemPrompt) parsedSystemPrompt = v4.systemPrompt;
          if (v4.provider) parsedModelProvider = v4.provider;
          if (v4.model) parsedModelName = v4.model;
          if (v4.baseUrl) parsedModelBaseUrl = v4.baseUrl;
          if (v4.temperature !== undefined) parsedTemperature = v4.temperature;
          if (v4.maxTokens !== undefined) parsedMaxTokens = v4.maxTokens;
          if (v4.contextWindow !== undefined) parsedContextWindow = v4.contextWindow;
          if (v4.security?.sandboxMode) parsedSandboxMode = v4.security.sandboxMode;
          if (v4.storage) {
            parsedNativeStorage = v4.storage;
            if (v4.storage.memoryBackend) parsedMemoryBackend = v4.storage.memoryBackend;
          }
          if (v4.fallback) {
            parsedFallback = { ...parsedFallback, ...v4.fallback, apiKey: '' };
          }
        }
        if (parsedToml.agent?.name) parsedAgentName = parsedToml.agent.name;
        if (parsedToml.model?.provider) parsedModelProvider = parsedToml.model.provider;
        if (parsedToml.model?.model) parsedModelName = parsedToml.model.model;
        if (parsedToml.model?.base_url || parsedToml.model?.uri)
          parsedModelBaseUrl = parsedToml.model.base_url || parsedToml.model.uri;
        if (parsedToml.model?.temperature !== undefined) parsedTemperature = Number(parsedToml.model.temperature);
        if (parsedToml.model?.max_tokens !== undefined) parsedMaxTokens = Number(parsedToml.model.max_tokens);
        if (parsedToml.model?.context_window !== undefined)
          parsedContextWindow = Number(parsedToml.model.context_window);
        if (parsedToml.system?.system_prompt || parsedToml.system?.systemPrompt || parsedToml.agent?.systemPrompt) {
          parsedSystemPrompt =
            parsedToml.system?.system_prompt || parsedToml.system?.systemPrompt || parsedToml.agent?.systemPrompt;
        }
        if (parsedToml.storage?.memory_backend || parsedToml.storage?.memoryBackend) {
          parsedMemoryBackend = parsedToml.storage.memory_backend || parsedToml.storage.memoryBackend;
          if (!parsedNativeStorage) {
            parsedNativeStorage = {
              memoryBackend: parsedMemoryBackend,
              ...(parsedToml.storage.db_path ? { dbPath: parsedToml.storage.db_path } : {}),
              ...(parsedToml.storage.vector_db_url ? { vectorDbUrl: parsedToml.storage.vector_db_url } : {}),
            };
          }
        }
        const rawDcTbl = parsedToml.channels?.discord;
        if (rawDcTbl && typeof rawDcTbl === 'object' && !Array.isArray(rawDcTbl)) {
          const isDirect = 'enabled' in rawDcTbl || 'bot_token' in rawDcTbl;
          const dcEntry = isDirect
            ? rawDcTbl
            : (v4.boundDiscordAlias && rawDcTbl[v4.boundDiscordAlias]) ||
              rawDcTbl.main ||
              rawDcTbl.discord ||
              Object.values(rawDcTbl).find((v: any) => v && typeof v === 'object');
          if (dcEntry && typeof dcEntry === 'object') {
            const toCsv = (val: any) =>
              Array.isArray(val) ? val.map(String).join(', ') : typeof val === 'string' ? val : '';
            const rawTok = typeof (dcEntry as any).bot_token === 'string' ? (dcEntry as any).bot_token.trim() : '';
            const safeTok = !rawTok
              ? ''
              : rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok)
                ? rawTok
                : 'env:ZEROCLAW_DISCORD_TOKEN';
            parsedNativeTomlDiscord = {
              enabled: Boolean((dcEntry as any).enabled),
              botToken: safeTok,
              guildIds: toCsv((dcEntry as any).guild_ids),
              allowedChannels: toCsv((dcEntry as any).channel_ids ?? (dcEntry as any).allowed_channels),
              allowedUsers: toCsv((dcEntry as any).allowed_users),
              requireMention:
                (dcEntry as any).mention_only !== undefined
                  ? Boolean((dcEntry as any).mention_only)
                  : (dcEntry as any).require_mention !== undefined
                    ? Boolean((dcEntry as any).require_mention)
                    : false,
            };
          }
        }
        const rawTgTbl = parsedToml.channels?.telegram;
        if (rawTgTbl && typeof rawTgTbl === 'object' && !Array.isArray(rawTgTbl)) {
          const isDirect = 'enabled' in rawTgTbl || 'bot_token' in rawTgTbl;
          const tgEntry = isDirect
            ? rawTgTbl
            : (v4.boundTelegramAlias && rawTgTbl[v4.boundTelegramAlias]) ||
              rawTgTbl.main ||
              Object.values(rawTgTbl).find((v: any) => v && typeof v === 'object');
          if (tgEntry && typeof tgEntry === 'object') {
            const toCsv = (val: any) =>
              Array.isArray(val) ? val.map(String).join(', ') : typeof val === 'string' ? val : '';
            const rawTok = typeof (tgEntry as any).bot_token === 'string' ? (tgEntry as any).bot_token.trim() : '';
            const safeTok = !rawTok
              ? 'env:ZEROCLAW_TELEGRAM_TOKEN'
              : rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok)
                ? rawTok
                : 'env:ZEROCLAW_TELEGRAM_TOKEN';
            parsedNativeTomlTelegram = {
              enabled: (tgEntry as any).enabled !== undefined ? Boolean((tgEntry as any).enabled) : true,
              botToken: safeTok,
              allowedUsers: toCsv((tgEntry as any).allowed_users),
              mode: typeof (tgEntry as any).mode === 'string' ? (tgEntry as any).mode : 'polling',
            };
          }
        }
        if (parsedToml.fallback && typeof parsedToml.fallback === 'object') {
          const fb = parsedToml.fallback;
          parsedFallback = {
            ...parsedFallback,
            ...fb,
            enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
            apiKey: '',
            baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
            provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
            model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model,
          };
        }
      } else {
        const parsedYaml: any = YAML.parse(nativeContent, { uniqueKeys: false });
        if (parsedYaml.agent_name) parsedAgentName = parsedYaml.agent_name;
        if (parsedYaml.model?.provider) parsedModelProvider = parsedYaml.model.provider;
        if (
          parsedYaml.model?.default ||
          parsedYaml.model?.model ||
          parsedYaml.model?.model_name ||
          parsedYaml.model?.checkpoint
        ) {
          parsedModelName =
            parsedYaml.model.default ||
            parsedYaml.model.model ||
            parsedYaml.model.model_name ||
            parsedYaml.model.checkpoint;
        }
        if (parsedYaml.model?.baseUrl || parsedYaml.model?.base_url) {
          parsedModelBaseUrl = parsedYaml.model.baseUrl || parsedYaml.model.base_url;
        }
        if (parsedYaml.model?.temperature !== undefined) parsedTemperature = Number(parsedYaml.model.temperature);

        if (parsedYaml.security?.sandbox_mode || parsedYaml.security?.sandboxMode) {
          parsedSandboxMode = parsedYaml.security.sandbox_mode || parsedYaml.security.sandboxMode;
        }
        if (parsedYaml.storage?.memory_backend || parsedYaml.storage?.memoryBackend) {
          parsedMemoryBackend = parsedYaml.storage.memory_backend || parsedYaml.storage.memoryBackend;
        }
        if (parsedYaml.system_prompt) parsedSystemPrompt = parsedYaml.system_prompt;

        if (parsedYaml.moa && typeof parsedYaml.moa === 'object') {
          if (parsedYaml.moa.enabled !== undefined) moaEnabled = Boolean(parsedYaml.moa.enabled);
          const aggObj = parsedYaml.moa.aggregator || parsedYaml.moa.presets?.default?.aggregator;
          if (aggObj && typeof aggObj === 'object') {
            if (aggObj.model) parsedMoaAggregator = aggObj.model;
            if (aggObj.provider) parsedMoaMapping[aggObj.model] = aggObj.provider;
          } else if (typeof aggObj === 'string') {
            parsedMoaAggregator = aggObj;
          } else if (parsedYaml.moa.aggregator_model || parsedYaml.moa.aggregatorModel) {
            parsedMoaAggregator = parsedYaml.moa.aggregator_model || parsedYaml.moa.aggregatorModel;
          }

          const refModels = parsedYaml.moa.reference_models || parsedYaml.moa.presets?.default?.reference_models;
          if (Array.isArray(refModels) && refModels.length > 0) {
            parsedMoaProposers = refModels
              .map((item: any) => {
                if (typeof item === 'string') return item;
                if (item && item.model) {
                  if (item.provider) parsedMoaMapping[item.model] = item.provider;
                  return item.model;
                }
                return '';
              })
              .filter(Boolean);
          } else if (parsedYaml.moa.proposer_models || parsedYaml.moa.proposerModels) {
            parsedMoaProposers = parsedYaml.moa.proposer_models || parsedYaml.moa.proposerModels;
          }

          if (parsedYaml.moa.rounds !== undefined) parsedMoaRounds = Number(parsedYaml.moa.rounds);
          if (parsedYaml.moa.temperature_spread !== undefined || parsedYaml.moa.temperatureSpread !== undefined) {
            parsedMoaTempSpread = Number(parsedYaml.moa.temperature_spread ?? parsedYaml.moa.temperatureSpread);
          }
          if (parsedYaml.moa.consensus_threshold !== undefined || parsedYaml.moa.consensusThreshold !== undefined) {
            parsedMoaConsensus = Number(parsedYaml.moa.consensus_threshold ?? parsedYaml.moa.consensusThreshold);
          }
          if (parsedYaml.moa.provider_mapping || parsedYaml.moa.providerMapping) {
            parsedMoaMapping = {
              ...parsedMoaMapping,
              ...(parsedYaml.moa.provider_mapping || parsedYaml.moa.providerMapping),
            };
          }
        }
        if (parsedYaml.provider_mapping || parsedYaml.providerMapping) {
          parsedMoaMapping = { ...parsedMoaMapping, ...(parsedYaml.provider_mapping || parsedYaml.providerMapping) };
        }

        if (parsedYaml.fallback && typeof parsedYaml.fallback === 'object') {
          const fb = parsedYaml.fallback;
          parsedFallback = {
            ...parsedFallback,
            ...fb,
            enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
            apiKey: fb.apiKey || fb.api_key || parsedFallback.apiKey || '',
            baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
            provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
            model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model,
            providerMapping: fb.providerMapping || fb.provider_mapping || parsedMoaMapping,
          };
        }
      }

      if (parsedModelName === 'provider:' || !parsedModelName) {
        parsedModelName =
          agentId === 'zeroclaw'
            ? 'deepseek-r1'
            : agentId === 'openclaw'
              ? 'gpt-4o'
              : agentId === 'picoclaw'
                ? 'qwen2.5-coder:7b'
                : agentId === 'hermes-agent'
                  ? 'gemma4-soul:latest'
                  : 'claude-3-7-sonnet';
      }

      if (
        parsedModelProvider === 'ollama' ||
        (parsedModelProvider === 'custom' && (!parsedModelBaseUrl || parsedModelBaseUrl?.includes('192.168.1.49')))
      ) {
        if (!parsedModelBaseUrl) parsedModelBaseUrl = 'http://192.168.1.49:11434';
        if (!parsedMoaAggregator || parsedMoaAggregator === 'default') {
          parsedMoaAggregator = parsedModelName || 'gemma4-soul:latest';
        }
        if (
          !parsedMoaMapping[parsedMoaAggregator] ||
          parsedMoaMapping[parsedMoaAggregator] === 'openrouter' ||
          parsedMoaMapping[parsedMoaAggregator] === 'moa://local'
        ) {
          parsedMoaMapping[parsedMoaAggregator] = 'custom:ollama';
        }
        for (const p of parsedMoaProposers) {
          if (!parsedMoaMapping[p] || parsedMoaMapping[p] === 'openrouter' || parsedMoaMapping[p] === 'moa://local') {
            parsedMoaMapping[p] = 'custom:ollama';
          }
        }
      }
    } catch (e) {
      console.warn('[Server Config] Gracefully handled config parsing fallback:', e);
    }

    if (!parsedMoaAggregator) {
      parsedMoaAggregator = parsedModelName;
    }

    const endpointOverrides = {
      'local-ollama': 'http://192.168.1.49:11434',
      ollama: 'http://192.168.1.49:11434',
      custom: 'http://192.168.1.49:11434',
      'custom:ollama': 'http://192.168.1.49:11434',
    };

    let parsedGateway: any = undefined;
    if (agentId === 'openclaw') {
      try {
        const parsedJson = JSON.parse(nativeContent);
        const persistGw = loadClawdockPersistence()?.gateway || loadClawdockPersistence()?.configs?.openclaw?.gateway;
        parsedGateway = {
          port: 8082,
          mode: 'local',
          bind: 'lan',
          auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
          ...(persistGw && typeof persistGw === 'object' ? persistGw : {}),
          ...(parsedJson?.gateway && typeof parsedJson.gateway === 'object' ? parsedJson.gateway : {}),
        };
        if (!parsedGateway.mode) parsedGateway.mode = 'local';
      } catch {}
    }

    let persistedAgentCfg: any = null;
    let parsedNativeDiscord: any = null;
    let parsedNativeTelegram: any = null;
    try {
      persistedAgentCfg = loadClawdockPersistence()?.configs?.[agentId] || null;
    } catch {}
    if (nativeFormat === 'json') {
      try {
        const parsedJson = JSON.parse(nativeContent);
        if (agentId === 'picoclaw' && parsedJson?.channel_list && typeof parsedJson.channel_list === 'object') {
          const dc = parsedJson.channel_list.discord;
          if (dc && typeof dc === 'object') {
            parsedNativeDiscord = {
              enabled: Boolean(dc.enabled),
              botToken: typeof dc.settings?.token === 'string' ? dc.settings.token : '',
              allowedUsers: Array.isArray(dc.allow_from) ? dc.allow_from.join(', ') : '',
              requireMention: dc.settings?.mention_only !== undefined ? Boolean(dc.settings.mention_only) : false,
            };
          }
          const tg = parsedJson.channel_list.telegram;
          if (tg && typeof tg === 'object') {
            parsedNativeTelegram = {
              enabled: Boolean(tg.enabled),
              botToken: typeof tg.settings?.token === 'string' ? tg.settings.token : '',
              allowedUsers: Array.isArray(tg.allow_from) ? tg.allow_from.join(', ') : '',
              mode: 'polling',
            };
          }
        } else if (agentId === 'openclaw' && parsedJson?.channels && typeof parsedJson.channels === 'object') {
          const dc = parsedJson.channels.discord;
          if (dc && typeof dc === 'object') {
            const rawAppId = String(dc.applicationId || dc.clientId || '').trim();
            const safeAppId =
              rawAppId && rawAppId !== '1234567890' && !isEnvPlaceholderOrMaskServer(rawAppId) ? rawAppId : '';
            const gidsStr =
              dc.guilds && typeof dc.guilds === 'object' && !Array.isArray(dc.guilds)
                ? Object.keys(dc.guilds).join(', ')
                : typeof dc.guildIds === 'string'
                  ? dc.guildIds
                  : '';
            const rawTok =
              typeof dc.token === 'string' ? dc.token.trim() : typeof dc.botToken === 'string' ? dc.botToken.trim() : '';
            const safeTok = !rawTok
              ? ''
              : isEnvPlaceholderOrMaskServer(rawTok)
                ? rawTok
                : 'env:OPENCLAW_DISCORD_TOKEN';
            parsedNativeDiscord = {
              enabled: Boolean(dc.enabled),
              ...(safeTok ? { botToken: safeTok } : {}),
              ...(safeAppId ? { clientId: safeAppId } : {}),
              ...(gidsStr ? { guildIds: gidsStr } : {}),
              ...(Array.isArray(dc.allowFrom) ? { allowedUsers: dc.allowFrom.map(String).join(', ') } : {}),
            };
          }
          const tg = parsedJson.channels.telegram;
          if (tg && typeof tg === 'object') {
            const rawTgTok = typeof tg.botToken === 'string' ? tg.botToken.trim() : '';
            const safeTgTok = !rawTgTok
              ? 'env:OPENCLAW_TELEGRAM_TOKEN'
              : isEnvPlaceholderOrMaskServer(rawTgTok)
                ? rawTgTok
                : 'env:OPENCLAW_TELEGRAM_TOKEN';
            parsedNativeTelegram = {
              enabled: tg.enabled !== undefined ? Boolean(tg.enabled) : true,
              botToken: safeTgTok,
              ...(Array.isArray(tg.allowFrom) ? { allowedUsers: tg.allowFrom.map(String).join(', ') } : {}),
              mode: 'polling',
            };
          }
        }
      } catch {}
    }

    const effectiveDiscord = parsedNativeDiscord || parsedNativeTomlDiscord;
    const effectiveTelegram = parsedNativeTelegram || parsedNativeTomlTelegram;
    const persistedChannels =
      persistedAgentCfg?.channels && typeof persistedAgentCfg.channels === 'object' ? persistedAgentCfg.channels : {};
    const persistedStorage =
      persistedAgentCfg?.storage && typeof persistedAgentCfg.storage === 'object' ? persistedAgentCfg.storage : {};
    const resolvedMemoryBackend =
      persistedStorage.memoryBackend || parsedNativeStorage?.memoryBackend || parsedMemoryBackend || 'everos';
    const resolvedVectorDbUrl = persistedStorage.vectorDbUrl || parsedNativeStorage?.vectorDbUrl || '';
    const responseNativeContent =
      (agentId === 'zeroclaw' || agentId === 'openclaw' || agentId === 'picoclaw') &&
      typeof nativeContent === 'string' &&
      nativeContent.trim()
        ? sanitizeRawConfigContentPreSave(
            nativeContent,
            nativeFormat === 'toml' ? 'toml' : nativeFormat === 'yaml' ? 'yaml' : 'json',
            agentId
          ).content
        : nativeContent;

    return {
      success: true,
      agentId,
      nativeFileName,
      nativeFormat,
      nativeContent: responseNativeContent,
      detectedOpenClawVersion: agentId === 'openclaw' ? detectedOpenClawVersion : undefined,
      filePath: filePath ? `data/clawdock/${nativeFileName}` : `data/clawdock/${nativeFileName}`,
      source,
      fetchedAt: new Date().toISOString(),
      configSchema: {
        agentId,
        version: '1.0.0',
        openclawFormatVersion: agentId === 'openclaw' ? detectedOpenClawVersion : undefined,
        ...(parsedGateway ? { gateway: parsedGateway } : {}),
        model: {
          provider: parsedModelProvider as any,
          model: parsedModelName,
          apiKey: '',
          baseUrl: parsedModelBaseUrl || (agentId === 'hermes-agent' ? 'http://192.168.1.49:11434' : undefined),
          temperature: parsedTemperature,
          reasoningEffort: 'high',
          maxTokens: parsedMaxTokens,
          contextWindow: parsedContextWindow,
          topP: 0.95,
        },
        channels: {
          telegram: {
            enabled: true,
            botToken: 'env:TELEGRAM_BOT_TOKEN',
            allowedUsers: '@developer',
            mode: 'polling',
            ...(persistedChannels.telegram || {}),
            ...(effectiveTelegram || {}),
          },
          discord: {
            enabled: false,
            botToken: '',
            clientId: '',
            guildIds: '',
            ...(persistedChannels.discord || {}),
            ...(effectiveDiscord || {}),
          },
          slack: {
            enabled: false,
            botToken: '',
            appToken: '',
            signingSecret: '',
            socketMode: true,
            ...(persistedChannels.slack || {}),
          },
          whatsapp: { enabled: false, sessionId: '', webhookUrl: '', ...(persistedChannels.whatsapp || {}) },
          matrix: { enabled: false, homeserver: '', accessToken: '', roomIds: '', ...(persistedChannels.matrix || {}) },
          webhook: {
            enabled: true,
            port: 8080,
            authToken: process.env.CLAWDOCK_WEBHOOK_AUTH_TOKEN || '',
            corsOrigin: '*',
            ...(persistedChannels.webhook || {}),
          },
        },
        system: {
          preset: (agentId === 'openclaw'
            ? 'researcher'
            : agentId === 'zeroclaw' || agentId === 'picoclaw'
              ? 'edge_assistant'
              : 'engineer') as any,
          systemPrompt: parsedSystemPrompt,
          agentName: parsedAgentName,
          personaName: parsedAgentName,
          language: 'en-US',
          autoFormatCode: true,
        },
        security: {
          sandboxMode: parsedSandboxMode as any,
          allowedDirectories: ['/workspace', '/data'],
          blockNetworkAccess: false,
          maxExecutionTimeSec: 120,
          requireApprovalForCommands: false,
          securityProfileFile: '.security.yml',
        },
        storage: {
          memoryBackend: resolvedMemoryBackend as any,
          dbPath: persistedStorage.dbPath || parsedNativeStorage?.dbPath || `/data/everos/memories/${agentId}`,
          autoSummarizeInterval: persistedStorage.autoSummarizeInterval ?? parsedNativeStorage?.autoSummarizeInterval ?? 25,
          maxHistoryTurns: persistedStorage.maxHistoryTurns ?? parsedNativeStorage?.maxHistoryTurns ?? 100,
          vectorDbUrl: normalizeEverosUrlServer(resolvedVectorDbUrl, resolvedMemoryBackend),
          embeddingCacheSizeMb:
            persistedStorage.embeddingCacheSizeMb !== undefined
              ? persistedStorage.embeddingCacheSizeMb
              : parsedNativeStorage?.embeddingCacheSizeMb !== undefined
                ? parsedNativeStorage.embeddingCacheSizeMb
                : agentId === 'zeroclaw'
                  ? 64
                  : agentId === 'picoclaw'
                    ? 128
                    : 256,
          ...(persistedStorage.embeddingModel || parsedNativeStorage?.embeddingModel
            ? { embeddingModel: persistedStorage.embeddingModel || parsedNativeStorage?.embeddingModel }
            : {}),
          ...(persistedStorage.hybridAlpha !== undefined ? { hybridAlpha: persistedStorage.hybridAlpha } : {}),
          ...(persistedStorage.collectionName ? { collectionName: persistedStorage.collectionName } : {}),
          ...(persistedStorage.redisPrefix ? { redisPrefix: persistedStorage.redisPrefix } : {}),
          ...(persistedStorage.ttlSeconds !== undefined ? { ttlSeconds: persistedStorage.ttlSeconds } : {}),
          ...(persistedStorage.syncWithEverOS !== undefined ? { syncWithEverOS: persistedStorage.syncWithEverOS } : {}),
          ...(persistedStorage.autoPrune !== undefined ? { autoPrune: persistedStorage.autoPrune } : {}),
        },
        moa: {
          enabled: moaEnabled,
          proposerModels: parsedMoaProposers,
          aggregatorModel: parsedMoaAggregator,
          rounds: parsedMoaRounds,
          temperatureSpread: parsedMoaTempSpread,
          consensusThreshold: parsedMoaConsensus,
          providerMapping: parsedMoaMapping,
          providerEndpoints: endpointOverrides,
        },
        providerMapping: parsedMoaMapping,
        customEnv: {
          CONTAINER_MOUNT_DIR: `/workspace/${agentId}`,
          LOG_LEVEL: 'info',
          ...(persistedAgentCfg?.customEnv && typeof persistedAgentCfg.customEnv === 'object'
            ? persistedAgentCfg.customEnv
            : {}),
        },
        fallback: parsedFallback,
      },
    };
  };

  const handleSaveAgentConfig: express.RequestHandler = (req, res) => {
    const agentStates = deps.getAgentStates();
    const agentId = req.params.id;
    const { nativeContent: rawNativeContent, restartContainer, config: incomingConfig } = req.body || {};
    const hasRawNativeContent = typeof rawNativeContent === 'string' && rawNativeContent.trim().length > 0;
    const preSaveSanitizedFields: string[] = [];
    const runtimeSecretOverrides: Record<string, string> = {};

    const discordInput = incomingConfig?.channels?.discord;
    if (discordInput && typeof discordInput === 'object') {
      const syncRes = deps.syncAgentDiscordEnvVarsServer(agentId, discordInput, {
        ensureTemplateKeys: Boolean(
          discordInput.enabled || agentId === 'picoclaw' || agentId === 'zeroclaw' || agentId === 'openclaw'
        ),
      });
      Object.assign(runtimeSecretOverrides, syncRes.runtimeOverrides);
    }
    const storageInput = incomingConfig?.storage;
    if (storageInput && typeof storageInput === 'object') {
      const normalizedStorage = {
        ...storageInput,
        vectorDbUrl: normalizeEverosUrlServer(storageInput.vectorDbUrl, storageInput.memoryBackend || 'everos'),
      };
      if (normalizedStorage.memoryBackend === 'everos' || normalizedStorage.syncWithEverOS) {
        syncAgentEverosEnvVarsServer(agentId, normalizedStorage, { onlyIfMissing: false });
      }
    }

    let config = incomingConfig;
    if (config && typeof config === 'object') {
      const configSanitization = sanitizeConfigPreSave(config, agentId);
      config = configSanitization.sanitized;
      preSaveSanitizedFields.push(...configSanitization.sanitizedFields);
      if ((agentId === 'picoclaw' || agentId === 'zeroclaw') && typeof config.version === 'string') {
        config = {
          ...config,
          version: convertLegacyVersionToInt(config.version, agentId),
        };
      }
    }

    if (agentId === 'zeroclaw' && hasRawNativeContent) {
      return res
        .status(409)
        .json({ success: false, error: 'Use ZeroClaw repair preview to review and apply native configuration changes.' });
    }
    if (agentId === 'picoclaw' && hasRawNativeContent) {
      try {
        const parsedPico = JSON.parse(rawNativeContent);
        if (!parsedPico || typeof parsedPico !== 'object' || Array.isArray(parsedPico)) {
          return res.status(400).json({ success: false, error: 'PicoClaw nativeContent must be a valid JSON object.' });
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'syntax error';
        return res.status(400).json({ success: false, error: `Invalid PicoClaw JSON: ${msg}` });
      }
    }

    if (typeof rawNativeContent !== 'string' && !config) {
      return res.status(400).json({ success: false, error: 'nativeContent string or config object is required' });
    }

    const def = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
    const nativeFileName = def.fileName;
    const absPath = `/data/clawdock/${nativeFileName}`;
    const relPath = path.join(process.cwd(), 'data', 'clawdock', nativeFileName);

    let nativeContent = rawNativeContent;
    const ensureOpenClawGateway = (obj: any) => {
      if (agentId !== 'openclaw' || !obj || typeof obj !== 'object') return obj;
      const persistData = loadClawdockPersistence();
      const persistGw = persistData?.gateway || persistData?.configs?.openclaw?.gateway;
      let fileBase: Record<string, any> = {};
      for (const cand of [
        relPath,
        absPath,
        '/home/openclaw/.openclaw/openclaw.json',
        '/opt/bots/home/openclaw/openclaw.json',
      ]) {
        try {
          if (fs.existsSync(cand)) {
            const existing = JSON.parse(fs.readFileSync(cand, 'utf8'));
            if (existing && typeof existing === 'object') {
              fileBase = existing;
              break;
            }
          }
        } catch {}
      }
      const mergedRaw = {
        ...fileBase,
        ...obj,
        gateway: {
          port: 8082,
          mode: 'local',
          bind: 'lan',
          auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
          ...(fileBase.gateway && typeof fileBase.gateway === 'object' ? fileBase.gateway : {}),
          ...(persistGw && typeof persistGw === 'object' ? persistGw : {}),
          ...(obj.gateway && typeof obj.gateway === 'object' ? obj.gateway : {}),
        },
      };
      return deps.sanitizeOpenClawNativeObjectServer(mergedRaw, persistGw);
    };

    if (agentId === 'openclaw') {
      if (hasRawNativeContent && nativeContent.trim().startsWith('{')) {
        try {
          const cleanedNative = ensureOpenClawGateway(JSON.parse(nativeContent));
          nativeContent = JSON.stringify(cleanedNative, null, 2);
        } catch {}
      } else if (config) {
        const cleanedNative = ensureOpenClawGateway(config);
        nativeContent = JSON.stringify(cleanedNative, null, 2);
      }
    } else if (config && !hasRawNativeContent) {
      const effectiveConfig = ensureOpenClawGateway(config);
      if (def.format === 'yaml') {
        if (agentId === 'hermes-agent') {
          nativeContent = deps.generateHermesYaml(effectiveConfig);
        } else {
          try {
            nativeContent = YAML.stringify(effectiveConfig);
          } catch {
            nativeContent = JSON.stringify(effectiveConfig, null, 2);
          }
        }
      } else if (def.format === 'toml') {
        if (agentId === 'zeroclaw') {
          nativeContent = deps.generateZeroClawToml(effectiveConfig);
        } else {
          try {
            nativeContent = TOML.stringify(effectiveConfig);
          } catch {
            nativeContent = deps.generateZeroClawToml(effectiveConfig);
          }
        }
      } else if (def.format === 'json') {
        if (agentId === 'picoclaw') {
          nativeContent = deps.generatePicoClawJsonServer(effectiveConfig, [
            relPath,
            absPath,
            '/home/picoclaw/.picoclaw/config.json',
            '/home/picoclaw/config.json',
          ]);
        } else {
          nativeContent = JSON.stringify(effectiveConfig, null, 2);
        }
      }
    } else if (nativeContent && nativeContent.trim().startsWith('{')) {
      try {
        const parsed = ensureOpenClawGateway(JSON.parse(nativeContent));
        if (def.format === 'yaml') {
          if (agentId === 'hermes-agent') {
            nativeContent = deps.generateHermesYaml(parsed);
          } else {
            nativeContent = YAML.stringify(parsed);
          }
        } else if (def.format === 'toml') {
          if (agentId === 'zeroclaw') {
            nativeContent = deps.generateZeroClawToml(parsed);
          } else {
            try {
              nativeContent = TOML.stringify(parsed);
            } catch {
              nativeContent = deps.generateZeroClawToml(parsed);
            }
          }
        } else if (def.format === 'json') {
          if (agentId === 'picoclaw') {
            nativeContent = deps.generatePicoClawJsonServer(parsed, [
              relPath,
              absPath,
              '/home/picoclaw/.picoclaw/config.json',
              '/home/picoclaw/config.json',
            ]);
          } else {
            nativeContent = JSON.stringify(parsed, null, 2);
          }
        }
      } catch {}
    }

    const execLogs: string[] = [];
    const hasDockerSocket = hasDockerControlChannel();

    if (typeof nativeContent === 'string' && nativeContent.trim()) {
      const rawFormat = (def.format === 'toml' || def.format === 'yaml' ? def.format : 'json') as
        | 'json'
        | 'toml'
        | 'yaml';
      const rawSanitized = sanitizeRawConfigContentPreSave(nativeContent, rawFormat, agentId);
      if (rawSanitized.modified) {
        nativeContent = rawSanitized.content;
        for (const f of rawSanitized.sanitizedFields) {
          if (!preSaveSanitizedFields.includes(f)) {
            preSaveSanitizedFields.push(f);
          }
        }
      }
    }

    if (preSaveSanitizedFields.length > 0) {
      execLogs.push(`Pre-save filter sanitized ${preSaveSanitizedFields.length} credential field(s).`);
      try {
        deps.configMigrator.recordRuntimeSanitization(agentId, `data/clawdock/${nativeFileName}`, preSaveSanitizedFields);
      } catch {}
    }

    try {
      try {
        fs.mkdirSync('/data/clawdock', { recursive: true });
      } catch {}
      try {
        fs.mkdirSync(path.dirname(relPath), { recursive: true });
      } catch {}

      try {
        fs.writeFileSync(absPath, nativeContent, 'utf8');
      } catch {}
      try {
        fs.writeFileSync(relPath, nativeContent, 'utf8');
      } catch {}

      let runtimeZeroClawContent = nativeContent;
      let runtimePicoContent = nativeContent;
      let runtimeOpenClawContent = nativeContent;
      try {
        const homeTargets: Record<string, string[]> = {
          'hermes-agent': [
            '/home/hermes-agent/.hermes/config.yaml',
            '/home/hermes-agent/config.yaml',
            '/home/sargus/.hermes/config.yaml',
            '/home/sargus/.hermes-data/config.yaml',
          ],
          zeroclaw: ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml', '/home/zeroclaw/.zeroclaw/config.toml'],
          openclaw: [
            '/home/openclaw/.openclaw/openclaw.json',
            '/home/openclaw/.openclaw/config.json',
            '/home/openclaw/openclaw.json',
            '/home/openclaw/config.json',
            '/opt/bots/home/openclaw/.openclaw/openclaw.json',
            '/opt/bots/home/openclaw/.openclaw/config.json',
            '/opt/bots/home/openclaw/openclaw.json',
            '/opt/bots/home/openclaw/config.json',
            '/data/configs/openclaw.json',
          ],
          picoclaw: [
            '/home/picoclaw/.picoclaw/config.json',
            '/home/picoclaw/config.json',
            '/opt/bots/home/picoclaw/.picoclaw/config.json',
            '/home/sipeed/.picoclaw/config.json',
          ],
        };
        const containerNativeContent =
          agentId === 'picoclaw'
            ? resolveRuntimeConfigSecrets(
                deps.ensurePicoclawDiscordChannelJsonServer(nativeContent, discordInput, runtimeSecretOverrides),
                agentId,
                runtimeSecretOverrides
              )
            : agentId === 'openclaw'
              ? deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput)
              : agentId === 'zeroclaw' && discordInput && typeof discordInput === 'object'
                ? deps.resolveZeroClawRuntimeTomlSecretsServer(nativeContent, discordInput, runtimeSecretOverrides, {
                    preserveExistingIfEmpty: true,
                  })
                : nativeContent;
        if (agentId === 'zeroclaw') runtimeZeroClawContent = containerNativeContent;
        else if (agentId === 'picoclaw') runtimePicoContent = containerNativeContent;
        else if (agentId === 'openclaw') runtimeOpenClawContent = containerNativeContent;

        const homeRoot = `/home/${agentId}`;
        for (const targetFile of homeTargets[agentId] || []) {
          if (agentId === 'zeroclaw' && targetFile.endsWith('/.zeroclaw/config.toml') && !fs.existsSync(targetFile)) {
            continue;
          }
          const isPersistStoreTarget = agentId === 'openclaw' && targetFile.startsWith('/data/configs/');
          const parentUserDir = targetFile.startsWith('/opt/bots/home/')
            ? targetFile.split('/').slice(0, 5).join('/')
            : targetFile.split('/').slice(0, 3).join('/');
          if (fs.existsSync(parentUserDir) || (parentUserDir === homeRoot && fs.existsSync(homeRoot))) {
            try {
              fs.mkdirSync(path.dirname(targetFile), { recursive: true });
              let contentToWrite = isPersistStoreTarget ? nativeContent : containerNativeContent;
              if (agentId === 'zeroclaw') {
                const existingTargetRaw = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
                const mergedTarget =
                  existingTargetRaw && config
                    ? mergeZeroClawTomlConfig(existingTargetRaw, config, { preserveSecrets: true })
                    : existingTargetRaw || containerNativeContent;
                contentToWrite =
                  discordInput && typeof discordInput === 'object'
                    ? deps.resolveZeroClawRuntimeTomlSecretsServer(mergedTarget, discordInput, runtimeSecretOverrides, {
                        preserveExistingIfEmpty: true,
                      })
                    : mergedTarget;
                runtimeZeroClawContent = contentToWrite;
              }
              fs.writeFileSync(targetFile, contentToWrite, 'utf8');
              if (agentId === 'picoclaw' || agentId === 'zeroclaw' || (agentId === 'openclaw' && !isPersistStoreTarget)) {
                fs.chmodSync(targetFile, 0o600);
              }
              execLogs.push(`Synced native config to ${targetFile}`);
            } catch {}
          }
        }
      } catch {}

      try {
        const persist = loadClawdockPersistence();
        const parsedConfig = getAgentConfigData(agentId);
        const baseSchema: any = parsedConfig && parsedConfig.configSchema ? parsedConfig.configSchema : {};
        const mergedConfig = config
          ? {
              ...baseSchema,
              ...config,
              ...(agentId === 'openclaw'
                ? {
                    gateway: {
                      port: 8082,
                      mode: 'local',
                      bind: 'lan',
                      auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
                      ...(baseSchema.gateway || {}),
                      ...(persist?.gateway || {}),
                      ...(persist?.configs?.openclaw?.gateway || {}),
                      ...(config.gateway || {}),
                    },
                  }
                : {}),
              fallback: {
                ...(baseSchema.fallback || {}),
                ...(config.fallback || {}),
              },
            }
          : baseSchema;
        const patch: Record<string, any> = {
          configs: {
            [agentId]: mergedConfig,
          },
        };
        if (agentId === 'openclaw' && mergedConfig?.gateway) {
          patch.gateway = mergedConfig.gateway;
        }
        const contextLabel = `${req.method} /api/agents/${agentId}/config`;
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(persist, patch, contextLabel);
        deps.saveClawdockPersistence(next, contextLabel, isGatewayWrite);
      } catch (e) {
        console.error('Failed to update persistence store:', e);
      }

      const targetModel = config?.model?.model || (agentId === 'hermes-agent' ? 'gemma4-soul:latest' : 'default');
      const targetProvider = config?.model?.provider || (agentId === 'hermes-agent' ? 'custom' : 'default');
      const targetApiKey = config?.model?.apiKey || '';

      let containerRestarted = false;
      let matchedContainerName = '';
      let matchedContainerId = '';
      const shouldRestart = restartContainer !== false;

      if (hasDockerSocket) {
        const boundName = agentStates[agentId]?.containerName;
        const rawBoundId = agentStates[agentId]?.containerId;
        const boundId = rawBoundId && !rawBoundId.startsWith('c_') ? rawBoundId : undefined;
        const defaultCandidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
        const candidateSet = new Set<string>(
          [boundName, boundId, ...defaultCandidates, agentId].filter((v): v is string => Boolean(v && v.trim()))
        );

        try {
          const keyword = agentId.replace('-agent', '').toLowerCase();
          const psNames = runDockerFileSync(['ps', '-a', '--format', '{{.Names}}'], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          })
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          for (const n of psNames) {
            const low = n.toLowerCase();
            if (low.includes(keyword) && !low.includes('clawdock')) {
              candidateSet.add(n);
            }
          }
        } catch {}

        const candidateContainers = Array.from(candidateSet);

        for (const cName of candidateContainers) {
          try {
            let exists = false;
            let isRunning = false;
            let resolvedId = '';
            if (!isSafeContainerRef(cName)) continue;
            try {
              const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.Id}},{{.Name}}', cName], {
                timeout: 2000,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              }).trim();
              if (inspectOut) {
                exists = true;
                const [runningStr, fullId, rawName] = inspectOut.split(',');
                isRunning = runningStr === 'true';
                resolvedId = (fullId || '').slice(0, 12);
                matchedContainerName = (rawName || cName).replace(/^\//, '') || cName;
                matchedContainerId = resolvedId || cName;
              }
            } catch {}

            if (!exists) continue;

            if (isRunning) {
              execLogs.push(`Found active running container ${matchedContainerName}`);
              if (!isSafeContainerRef(matchedContainerName)) continue;
              if (agentId === 'hermes-agent') {
                try {
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /root/.hermes /opt/hermes /etc/hermes /home/hermes-agent/.hermes /home/sargus/.hermes /home/sargus/.hermes-data && cat > /root/.hermes/config.yaml && cp /root/.hermes/config.yaml /opt/hermes/config.yaml && cp /root/.hermes/config.yaml /etc/hermes/config.yaml && cp /root/.hermes/config.yaml /home/hermes-agent/.hermes/config.yaml && cp /root/.hermes/config.yaml /home/sargus/.hermes-data/config.yaml && cp /root/.hermes/config.yaml /home/sargus/.hermes/config.yaml',
                    ],
                    {
                      input: nativeContent,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote config.yaml configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Failed to write config into container: ${e instanceof Error ? e.message : String(e)}`);
                }

                if (targetModel) {
                  try {
                    execFileSync('docker', ['exec', matchedContainerName, 'hermes', 'config', 'set', 'model', String(targetModel)], {
                      encoding: 'utf8',
                      timeout: 3000,
                      stdio: ['ignore', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    });
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set model`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set model via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
                if (targetProvider) {
                  try {
                    execFileSync(
                      'docker',
                      ['exec', matchedContainerName, 'hermes', 'config', 'set', 'provider', String(targetProvider)],
                      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() }
                    );
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set provider`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set provider via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
                if (targetApiKey) {
                  try {
                    execFileSync(
                      'docker',
                      ['exec', matchedContainerName, 'hermes', 'config', 'set', 'api_key', String(targetApiKey)],
                      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() }
                    );
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set api_key [masked]`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set API key via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
              } else if (agentId === 'zeroclaw') {
                try {
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /root/.zeroclaw /home/zeroclaw /home/zeroclaw/.zeroclaw /etc/zeroclaw /workspace && cat > /home/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /root/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /home/zeroclaw/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /etc/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /workspace/zeroclaw.toml',
                    ],
                    {
                      input: runtimeZeroClawContent,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote config.toml configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              } else if (agentId === 'openclaw') {
                try {
                  const resolvedOpenClawNative =
                    runtimeOpenClawContent ||
                    deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw /etc/openclaw /workspace 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /etc/openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /workspace/openclaw.json 2>/dev/null || true)',
                    ],
                    {
                      input: resolvedOpenClawNative,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote openclaw.json configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              } else if (agentId === 'picoclaw') {
                try {
                  const resolvedPicoNative =
                    runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /root/.picoclaw /home/picoclaw/.picoclaw /home/sipeed/.picoclaw /etc/picoclaw /workspace && cat > /root/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/picoclaw/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/sipeed/.picoclaw/config.json && cp /root/.picoclaw/config.json /etc/picoclaw/config.json && cp /root/.picoclaw/config.json /workspace/picoclaw.json',
                    ],
                    {
                      input: resolvedPicoNative,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote picoclaw.json configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              }

              if (shouldRestart) {
                try {
                  runDockerFileSync(['restart', '-t', '5', matchedContainerName], {
                    timeout: 15000,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: getDockerExecEnv(),
                  });
                  execLogs.push(`Executed: docker restart -t 5 ${matchedContainerName}`);
                  containerRestarted = true;
                } catch (e: unknown) {
                  const err = e as { stderr?: { toString?: () => string }; message?: string };
                  execLogs.push(`Failed to restart container ${matchedContainerName}: ${err.stderr?.toString?.() || err.message || String(e)}`);
                }
              }
              break;
            } else {
              execLogs.push(
                `Container ${matchedContainerName} exists on host system in stopped/offline state; configuration saved to disk (/data/clawdock/${nativeFileName}).`
              );
              if (agentId === 'openclaw') {
                const tmpOcFile = `/tmp/openclaw_cfg_${process.pid}.json`;
                try {
                  const resolvedOpenClawNative =
                    runtimeOpenClawContent ||
                    deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                  fs.writeFileSync(tmpOcFile, resolvedOpenClawNative, 'utf8');
                  for (const dest of [
                    '/home/openclaw/.openclaw/openclaw.json',
                    '/home/openclaw/.openclaw/config.json',
                    '/home/openclaw/openclaw.json',
                    '/root/.openclaw/openclaw.json',
                    '/root/.openclaw/config.json',
                  ]) {
                    try {
                      if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                      runDockerFileSync(['cp', tmpOcFile, `${matchedContainerName}:${dest}`], {
                        timeout: 2500,
                        stdio: ['ignore', 'pipe', 'ignore'],
                        env: getDockerExecEnv(),
                      });
                    } catch {}
                  }
                  execLogs.push(`Copied openclaw.json into stopped container ${matchedContainerName}`);
                } catch {
                } finally {
                  try {
                    if (fs.existsSync(tmpOcFile)) fs.unlinkSync(tmpOcFile);
                  } catch {}
                }
              } else if (agentId === 'picoclaw') {
                const tmpPicoFile = `/tmp/picoclaw_cfg_${process.pid}.json`;
                try {
                  const resolvedPicoNative =
                    runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                  fs.writeFileSync(tmpPicoFile, resolvedPicoNative, 'utf8');
                  for (const dest of [
                    '/home/picoclaw/.picoclaw/config.json',
                    '/home/picoclaw/config.json',
                    '/home/sipeed/.picoclaw/config.json',
                    '/root/.picoclaw/config.json',
                    '/etc/picoclaw/config.json',
                  ]) {
                    try {
                      if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                      runDockerFileSync(['cp', tmpPicoFile, `${matchedContainerName}:${dest}`], {
                        timeout: 2500,
                        stdio: ['ignore', 'pipe', 'ignore'],
                        env: getDockerExecEnv(),
                      });
                    } catch {}
                  }
                  execLogs.push(`Copied picoclaw config.json into stopped container ${matchedContainerName}`);
                } catch {
                } finally {
                  try {
                    if (fs.existsSync(tmpPicoFile)) fs.unlinkSync(tmpPicoFile);
                  } catch {}
                }
              }
              if (shouldRestart && isSafeContainerRef(matchedContainerName)) {
                try {
                  runDockerFileSync(['start', matchedContainerName], {
                    timeout: 15000,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: getDockerExecEnv(),
                  });
                  execLogs.push(`Executed: docker start ${matchedContainerName}`);
                  containerRestarted = true;
                } catch (e: unknown) {
                  const err = e as { stderr?: { toString?: () => string }; message?: string };
                  execLogs.push(`Container start failed for ${matchedContainerName}: ${err.stderr?.toString?.() || err.message || String(e)}`);
                }
              }
              break;
            }
          } catch (e: unknown) {
            execLogs.push(`Error evaluating container ${cName}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        if (shouldRestart && !matchedContainerName) {
          execLogs.push(
            `No matching container found on Docker socket for ${agentId} (checked: ${candidateContainers.join(', ')})`
          );
        }
      }

      if (agentStates[agentId]) {
        if (matchedContainerName) agentStates[agentId].containerName = matchedContainerName;
        if (matchedContainerId) agentStates[agentId].containerId = matchedContainerId;
        if (shouldRestart && (containerRestarted || !hasDockerSocket)) {
          agentStates[agentId].status = 'restarting';
          agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
          setTimeout(() => {
            if (agentStates[agentId]) {
              agentStates[agentId].status = 'running';
              agentStates[agentId].logs.push(
                `[Docker Engine] Container ${matchedContainerName || agentId} successfully restarted with model=${targetModel || 'default'} provider=${targetProvider || 'default'}.`
              );
              deps.savePersistentState();
            }
          }, 1500);
        } else {
          agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
        }
      }
      deps.savePersistentState();

      const effectiveRestarted = shouldRestart && (containerRestarted || !hasDockerSocket);

      return res.json({
        success: true,
        agentId,
        filePath: `data/clawdock/${nativeFileName}`,
        nativeContent,
        restarted: effectiveRestarted,
        containerRestarted,
        containerName: matchedContainerName || undefined,
        containerId: matchedContainerId || agentStates[agentId]?.containerId || undefined,
        simulated: !hasDockerSocket,
        sanitizedFields: preSaveSanitizedFields,
        execLogs,
        message: !shouldRestart
          ? `Configuration saved to ${nativeFileName} without container restart.`
          : containerRestarted
            ? `Configuration saved to ${nativeFileName}, model set to ${targetModel || 'default'}, and container ${matchedContainerName || agentId} successfully restarted.`
            : hasDockerSocket
              ? `Configuration saved to ${nativeFileName}, but container ${agentId} could not be restarted (${execLogs[execLogs.length - 1] || 'no matching container'}).`
              : `Configuration saved to ${nativeFileName} (Docker control socket not mounted; restart skipped).`,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to save configuration',
        execLogs,
      });
    }
  };

  const sanitizePicoClawRuntimeFilesBeforeStartServer = (): void => {
    const agentStates = deps.getAgentStates();
    try {
      deps.configMigrator.runMigrations([
        path.join(process.cwd(), 'data', 'clawdock'),
        '/data/clawdock',
        '/home/picoclaw/.picoclaw',
        '/home/picoclaw',
        '/opt/bots/home/picoclaw/.picoclaw',
        '/opt/bots/home/picoclaw',
        '/home/sipeed/.picoclaw',
        '/root/.picoclaw',
      ]);
    } catch {}

    if (!hasDockerControlChannel()) return;
    const candidateContainers = Array.from(
      new Set(
        [
          agentStates['picoclaw']?.containerName,
          agentStates['picoclaw']?.containerId && !String(agentStates['picoclaw']?.containerId).startsWith('c_')
            ? agentStates['picoclaw']?.containerId
            : '',
          ...(AGENT_CONTAINER_MAPPING['picoclaw'] || ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw']),
        ].filter((v): v is string => Boolean(v && v.trim()))
      )
    );

    const containerCfgPaths = [
      '/home/picoclaw/.picoclaw/config.json',
      '/home/sipeed/.picoclaw/config.json',
      '/root/.picoclaw/config.json',
    ];
    const tmpProbe = `/tmp/picoclaw_prestart_${process.pid}.json`;
    for (const cName of candidateContainers) {
      let inspectedAny = false;
      for (const cPath of containerCfgPaths) {
        if (!isSafeContainerRef(cName) || !isSafeContainerPath(cPath)) continue;
        try {
          runDockerFileSync(['cp', `${cName}:${cPath}`, tmpProbe], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          });
          inspectedAny = true;
          const raw = fs.readFileSync(tmpProbe, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const { sanitized, removedUnknownFields } = sanitizePicoClawNativeObjectServer(parsed);
            if (removedUnknownFields.length > 0 || typeof parsed.version !== 'number') {
              fs.writeFileSync(tmpProbe, JSON.stringify(sanitized, null, 2), 'utf8');
              runDockerFileSync(['cp', tmpProbe, `${cName}:${cPath}`], {
                timeout: 2500,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              });
            }
          }
        } catch {
        } finally {
          try {
            if (fs.existsSync(tmpProbe)) fs.unlinkSync(tmpProbe);
          } catch {}
        }
      }
      if (inspectedAny) break;
    }
  };

  return {
    getAgentConfigData,
    handleSaveAgentConfig,
    sanitizePicoClawRuntimeFilesBeforeStartServer,
  };
}
