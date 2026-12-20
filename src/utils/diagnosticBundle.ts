import type { AgentFullConfig, AgentId, AgentInfo, DockerSystemInfo } from '../types';
import { fetchServerDiagnosticBundle, type ServerDiagnosticBundle } from './api/diagnostics';
import { exportConfigBundle, type ClawDockConfigBundle } from './configBundle';
import { computeConfigDiff } from './configDiff';
import { runConfigPreflight, SUPPORTED_AGENT_IDS, type PreflightCheck } from './configPreflight';
import { getInterceptedLogs } from './requestInterceptorStore';

export const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 1 as const;
const REDACTED = '[REDACTED]';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /(token|secret|apikey|api_key|api-key|password|passwd|authorization|auth_token|cookie|set-cookie|private_key|privatekey|access_key|client_secret|x-api-key|session_id|webhook_?url)/i;

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const BEARER_OR_BASIC_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const KNOWN_TOKEN_RE =
  /\b(?:sk-(?:proj-|ant-|or-|live-|test-)?[A-Za-z0-9\-_]{16,}|gsk_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9\-]{10,}|xapp-\d-[A-Za-z0-9\-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z\-_]{20,}|glpat-[A-Za-z0-9\-_]{16,})\b/g;
const DISCORD_TOKEN_RE = /\b[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}\b/g;
const TELEGRAM_TOKEN_RE = /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g;
const WEBHOOK_URL_RE = /(https?:\/\/[^\s"'`]+\/api\/webhooks\/)[^\s"'`]+/gi;
const URL_BASIC_AUTH_RE = /(https?:\/\/[^/\s:@"'`]+):([^/\s@"'`]+)@/gi;
const QUERY_SECRET_RE =
  /([?&](?:api[_-]?key|token|secret|password|auth|access_token|refresh_token|key)=)([^&\s"'`]+)/gi;
const ASSIGNMENT_SECRET_RE =
  /(["']?(?:api[_-]?key|bot[_-]?token|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|webhook[_-]?secret|secret|password|passwd|private[_-]?key|authorization)["']?\s*[:=]\s*["']?)(?!\[REDACTED\]|env:|\$\{)([^\s"',}\]]{4,})/gi;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('env:') || (trimmed.startsWith('${') && trimmed.endsWith('}'));
}

export function redactTextSecrets(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(PRIVATE_KEY_BLOCK_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(BEARER_OR_BASIC_RE, '$1 ' + REDACTED)
    .replace(WEBHOOK_URL_RE, '$1' + REDACTED)
    .replace(URL_BASIC_AUTH_RE, '$1:' + REDACTED + '@')
    .replace(QUERY_SECRET_RE, '$1' + REDACTED)
    .replace(DISCORD_TOKEN_RE, REDACTED)
    .replace(TELEGRAM_TOKEN_RE, REDACTED)
    .replace(KNOWN_TOKEN_RE, REDACTED)
    .replace(ASSIGNMENT_SECRET_RE, '$1' + REDACTED);
}

export function redactObjectSecrets<T>(value: T, depth = 0): T {
  if (depth > 20 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactTextSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObjectSecrets(item, depth + 1)) as unknown as T;
  }
  if (!isPlainObject(value)) return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (SENSITIVE_KEY_RE.test(key)) {
      if (typeof entry === 'string') {
        out[key] = !entry.trim() || isEnvReference(entry) ? entry : REDACTED;
      } else if (Array.isArray(entry)) {
        out[key] = entry.length > 0 ? [REDACTED] : [];
      } else if (isPlainObject(entry)) {
        out[key] = redactObjectSecrets(entry, depth + 1);
      } else if (entry === null || entry === undefined) {
        out[key] = entry;
      } else {
        out[key] = REDACTED;
      }
      continue;
    }
    out[key] = redactObjectSecrets(entry, depth + 1);
  }
  return out as T;
}

export interface DiagnosticAgentSummary {
  id: AgentId;
  name: string;
  status: string;
  version: string;
  dockerImage: string;
  defaultPort: number;
  uptimeSeconds?: number;
  provider?: string;
  model?: string;
  hasUnsavedChanges: boolean;
  unsavedFieldCount: number;
}

export interface DiagnosticPreflightSummary {
  ok: boolean;
  canProceed: boolean;
  blockerCount: number;
  warningCount: number;
  checks: PreflightCheck[];
}

export interface DiagnosticDriftSummary {
  count: number;
  fields: Array<{
    path: string;
    kind: 'added' | 'removed' | 'changed';
    sensitive: boolean;
  }>;
}

export interface DiagnosticSupportBundle {
  schemaVersion: typeof DIAGNOSTIC_BUNDLE_SCHEMA_VERSION;
  redacted: true;
  generatedAt: string;
  appVersion?: string;
  client: {
    userAgent?: string;
    language?: string;
    timezone?: string;
    viewport?: { width: number; height: number };
  };
  docker: {
    connected: boolean;
    simulated: boolean;
    daemonVersion?: string;
    socketPath?: string;
    runningContainers: number;
    totalContainers: number;
  };
  agents: DiagnosticAgentSummary[];
  configs: ClawDockConfigBundle;
  preflight: Partial<Record<AgentId, DiagnosticPreflightSummary>>;
  unsavedDrift: Partial<Record<AgentId, DiagnosticDriftSummary>>;
  recentContainerLogs: string[];
  interceptedRequests: unknown[];
  serverBundle: ServerDiagnosticBundle | null;
}

export interface BuildDiagnosticBundleInput {
  agents: AgentInfo[];
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  savedConfigs?: Partial<Record<AgentId, AgentFullConfig>>;
  dockerInfo?: Partial<DockerSystemInfo> | null;
  containerLogs?: string[];
  appVersion?: string;
  includeServerBundle?: boolean;
  serverBundleOverride?: ServerDiagnosticBundle | null;
}

export interface BuildDiagnosticBundleResult {
  bundle: DiagnosticSupportBundle;
  json: string;
  fileName: string;
  redactedConfigFields: number;
  serverIncluded: boolean;
}

function formatBundleTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

export async function buildDiagnosticSupportBundle(
  input: BuildDiagnosticBundleInput
): Promise<BuildDiagnosticBundleResult> {
  const now = new Date();
  const includeServer = input.includeServerBundle !== false;
  let serverBundle: ServerDiagnosticBundle | null = input.serverBundleOverride ?? null;

  if (includeServer && input.serverBundleOverride === undefined) {
    serverBundle = await fetchServerDiagnosticBundle();
  }

  const exported = exportConfigBundle({
    configs: input.configs || {},
    appVersion: input.appVersion,
  });

  const redactedConfigs = redactObjectSecrets(exported.bundle);
  const preflight: Partial<Record<AgentId, DiagnosticPreflightSummary>> = {};
  const unsavedDrift: Partial<Record<AgentId, DiagnosticDriftSummary>> = {};
  const agentSummaries: DiagnosticAgentSummary[] = [];

  for (const agentId of SUPPORTED_AGENT_IDS) {
    const info = input.agents.find((a) => a.id === agentId);
    const currentCfg = input.configs?.[agentId];
    const savedCfg = input.savedConfigs?.[agentId] ?? currentCfg;

    const diffEntries = currentCfg && savedCfg ? computeConfigDiff(savedCfg, currentCfg) : [];
    unsavedDrift[agentId] = {
      count: diffEntries.length,
      fields: diffEntries.slice(0, 200).map((entry) => ({
        path: entry.path,
        kind: entry.kind,
        sensitive: entry.sensitive,
      })),
    };

    const report = runConfigPreflight(agentId, currentCfg || {}, { source: 'client' });
    preflight[agentId] = {
      ok: report.ok,
      canProceed: report.canProceed,
      blockerCount: report.blockers.length,
      warningCount: report.warnings.length,
      checks: report.checks.map((check) => ({
        ...check,
        message: redactTextSecrets(check.message),
        ...(check.remediation ? { remediation: redactTextSecrets(check.remediation) } : {}),
      })),
    };

    agentSummaries.push({
      id: agentId,
      name: info?.name || agentId,
      status: info?.status || 'unknown',
      version: info?.version || 'unknown',
      dockerImage: info?.dockerImage || '',
      defaultPort: info?.defaultPort ?? 0,
      ...(typeof info?.uptimeSeconds === 'number' ? { uptimeSeconds: info.uptimeSeconds } : {}),
      ...(currentCfg?.model?.provider ? { provider: currentCfg.model.provider } : {}),
      ...(currentCfg?.model?.model ? { model: currentCfg.model.model } : {}),
      hasUnsavedChanges: diffEntries.length > 0,
      unsavedFieldCount: diffEntries.length,
    });
  }

  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timezone = undefined;
  }

  const dockerConnected = Boolean(input.dockerInfo?.dockerAvailable ?? serverBundle?.docker?.connected);
  const dockerSimulated = Boolean(
    input.dockerInfo?.simulated ?? serverBundle?.docker?.simulated ?? !dockerConnected
  );

  const recentContainerLogs = (input.containerLogs || [])
    .slice(-150)
    .map((line) => redactTextSecrets(String(line ?? '')));

  const interceptedRequests = getInterceptedLogs()
    .slice(0, 50)
    .map((entry) => redactObjectSecrets(entry));

  const bundle: DiagnosticSupportBundle = {
    schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    redacted: true,
    generatedAt: now.toISOString(),
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
    client: {
      ...(typeof navigator !== 'undefined' ? { userAgent: navigator.userAgent, language: navigator.language } : {}),
      ...(timezone ? { timezone } : {}),
      ...(typeof window !== 'undefined'
        ? { viewport: { width: window.innerWidth, height: window.innerHeight } }
        : {}),
    },
    docker: {
      connected: dockerConnected,
      simulated: dockerSimulated,
      ...(input.dockerInfo?.daemonVersion ? { daemonVersion: input.dockerInfo.daemonVersion } : {}),
      ...(input.dockerInfo?.socketPath
        ? { socketPath: input.dockerInfo.socketPath }
        : serverBundle?.docker?.socketPath
          ? { socketPath: serverBundle.docker.socketPath }
          : {}),
      runningContainers: input.dockerInfo?.runningContainers ?? 0,
      totalContainers: input.dockerInfo?.totalContainers ?? 0,
    },
    agents: agentSummaries,
    configs: redactedConfigs,
    preflight,
    unsavedDrift,
    recentContainerLogs,
    interceptedRequests,
    serverBundle: serverBundle ? redactObjectSecrets(serverBundle) : null,
  };

  return {
    bundle,
    json: JSON.stringify(bundle, null, 2),
    fileName: `clawdock-support-bundle-${formatBundleTimestamp(now)}.json`,
    redactedConfigFields: exported.redactedCount,
    serverIncluded: Boolean(serverBundle),
  };
}

export function downloadDiagnosticBundle(json: string, fileName: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !document.body) {
    return false;
  }
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
    return true;
  } finally {
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
