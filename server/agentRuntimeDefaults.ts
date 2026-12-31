/**
 * Default runtime state descriptors, discovered host container presets, and native
 * configuration bootstrap helpers extracted from server/agentConfigRuntime.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { SqliteSchemaMigrator } from '../src/utils/backendConfigMigration';
import { DEFAULT_NATIVE_FILES } from './defaultNativeFiles';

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
  resolveZeroClawRuntimeTomlSecretsServer: (
    raw: string,
    discordInput: any,
    overrides?: Record<string, string>,
    opts?: { preserveExistingIfEmpty?: boolean }
  ) => string;
  syncAgentDiscordEnvVarsServer: (
    agentId: string,
    discordInput: any,
    opts?: { ensureTemplateKeys?: boolean }
  ) => { runtimeOverrides: Record<string, string> };
  generateHermesYaml: (cfg: any) => string;
  generateZeroClawToml: (cfg: any) => string;
  generatePicoClawJsonServer: (cfg: any, paths: string[]) => string;
}

const DEFAULT_AGENT_EVEROS_USER_IDS: ReadonlyArray<readonly [string, string]> = [
  ['hermes-agent', 'hermes'],
  ['zeroclaw', 'zeroclaw'],
  ['openclaw', 'openclaw'],
  ['picoclaw', 'picoclaw'],
];

export function ensureDefaultAgentEnvFilesServer(opts?: {
  homeRoot?: string;
  defaultUrl?: string;
}): string[] {
  const homeRoot = opts?.homeRoot
    ? path.resolve(opts.homeRoot)
    : process.env.CLAWDOCK_HOME_ROOT
      ? path.resolve(process.env.CLAWDOCK_HOME_ROOT)
      : fs.existsSync('/opt/bots/home')
        ? '/opt/bots/home'
        : path.resolve(process.cwd(), 'data', 'bots-home');
  const defaultUrl = (opts?.defaultUrl || process.env.EVEROS_BASE_URL || process.env.EVEROS_URL || 'http://everos:8888')
    .trim()
    .replace(/\/+$/, '') || 'http://everos:8888';

  const created: string[] = [];
  for (const [agentDir, userId] of DEFAULT_AGENT_EVEROS_USER_IDS) {
    const envPath = path.join(homeRoot, agentDir, '.env');
    try {
      if (fs.existsSync(envPath)) continue;
      fs.mkdirSync(path.dirname(envPath), { recursive: true, mode: 0o750 });
      const lines = [
        'MEMORY_BACKEND=everos',
        `EVEROS_URL=${defaultUrl}`,
        `EVEROS_ENDPOINT=${defaultUrl}`,
        `EVEROS_BASE_URL=${defaultUrl}`,
        `EVEROS_USER_ID=${userId}`,
        `EVEROS_STORAGE_DIR=/data/everos/memories/${agentDir}`,
        'EVEROS_HYBRID_MRAG_ALPHA=0.6',
      ];
      fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      created.push(envPath);
    } catch {}
  }
  return created;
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

  ensureDefaultAgentEnvFilesServer();
}

export interface HermesConfigPaths {
  primaryPath: string;
  explicitOverride: string | null;
  readCandidates: string[];
  writeTargets: string[];
}

function isSafeYamlConfigPath(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;
  if (trimmed.includes('\0') || trimmed.split('/').includes('..')) return null;
  if (!/\.ya?ml$/i.test(trimmed)) return null;
  return path.posix.normalize(trimmed);
}

function isSafeAbsDir(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;
  if (trimmed.includes('\0') || trimmed.split('/').includes('..')) return null;
  return path.posix.normalize(trimmed).replace(/\/+$/, '') || '/';
}

/**
 * Resolves Hermes config.yaml paths honoring HERMES_CONFIG_PATH (if set and valid),
 * then HERMES_HOME/config.yaml (default: /home/hermes-agent/config.yaml), keeping
 * legacy .hermes/config.yaml entries strictly opt-in if they already exist.
 */
export function resolveHermesConfigPaths(env: NodeJS.ProcessEnv = process.env): HermesConfigPaths {
  const explicitOverride = isSafeYamlConfigPath(env.HERMES_CONFIG_PATH);
  const hermesHome = isSafeAbsDir(env.HERMES_HOME) || '/home/hermes-agent';
  const defaultPrimary = `${hermesHome}/config.yaml`;
  const primaryPath = explicitOverride || defaultPrimary;

  const dedupe = (paths: string[]) => Array.from(new Set(paths.filter(Boolean)));
  const legacyPaths = [
    '/home/hermes-agent/.hermes/config.yaml',
    '/opt/bots/home/hermes-agent/.hermes/config.yaml',
  ];

  const readCandidates = dedupe([
    ...(explicitOverride ? [explicitOverride] : []),
    defaultPrimary,
    '/opt/bots/home/hermes-agent/config.yaml',
    ...legacyPaths,
  ]);

  const writeTargets = dedupe([
    primaryPath,
    ...(explicitOverride ? [] : ['/opt/bots/home/hermes-agent/config.yaml']),
    ...legacyPaths,
    '/home/sargus/.hermes/config.yaml',
    '/home/sargus/.hermes-data/config.yaml',
  ]);

  return { primaryPath, explicitOverride, readCandidates, writeTargets };
}

export type { express };
