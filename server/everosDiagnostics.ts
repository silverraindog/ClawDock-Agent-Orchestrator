/**
 * EverOS Authentication / Token Verification & Container Stdio Pipe / Stream Diagnostics.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  AGENT_CONTAINER_MAPPING,
  SAFE_CONTAINER_REF_RE,
  getDockerExecEnv,
  hasDockerControlChannel,
  resolveDockerSocketPath,
} from './dockerControl';
import { getAgentEnvFileIds, upsertAgentEnvVarsServer } from './discordHelpers';
import { computeUnifiedLineDiff, type UnifiedDiffLine } from './lineDiff';
import {
  callEverosHttp,
  getEverosGatewayStreamSubscriberCount,
  probeEverosDaemonHealth,
  resolveEverosApiTargets,
} from './everosClient';
import { EVEROS_AGENT_IDS, resolveDefaultEverosUrl, resolveEverosUserId } from './everosHelpers';
import { probeMcpStdioInContainer, type McpStdioProbeAgentResult } from './routesMcp';
import { getEnvCatalog, parseEnvLine, readEnvBufferSafe, splitEnvLines } from './routesEnvFiles';

const SAFE_USER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const TOKEN_ENV_KEYS = ['EVEROS_API_KEY', 'EVEROS_TOKEN', 'EVEROS_AUTH_TOKEN', 'EVEROS_BEARER_TOKEN', 'MCP_AUTH_TOKEN'] as const;

export interface EverosAgentAuthCheck {
  agentId: string;
  expectedUserId: string;
  configuredUserId: string | null;
  userIdValid: boolean;
  userIdAligned: boolean;
  configuredBaseUrl: string | null;
  baseUrlValid: boolean;
  baseUrlMatchesTarget: boolean;
  transport: string;
  tokenConfigured: boolean;
  tokenMasked: string | null;
  tokenSource: 'agent-env' | 'server-env' | 'missing';
  envFilesFound: string[];
  status: 'verified' | 'warning' | 'error';
  issues: string[];
}

export interface EverosAuthVerificationReport {
  success: true;
  checkedAt: string;
  overallStatus: 'verified' | 'warning' | 'failed';
  baseUrl: {
    value: string;
    valid: boolean;
    source: string;
    apiBase: string;
    error: string | null;
  };
  userId: {
    value: string;
    valid: boolean;
    source: string;
    alignedCount: number;
    totalAgents: number;
  };
  token: {
    configured: boolean;
    masked: string | null;
    source: string;
    authMode: 'bearer-token' | 'open-local-daemon' | 'token-rejected' | 'daemon-offline';
    authAccepted: boolean;
    httpStatus: number | null;
    error: string | null;
  };
  daemon: {
    reachable: boolean;
    probedUrl: string;
    apiBase: string;
    httpStatus: number | null;
    latencyMs: number | null;
    error: string | null;
  };
  agents: EverosAgentAuthCheck[];
  summary: string;
}

export interface EverosContainerStreamItem {
  id: string;
  kind: 'mcp-stdio' | 'sse-gateway' | 'container-stdout' | 'health-stream';
  direction: 'bidirectional' | 'outbound' | 'inbound';
  status: 'active' | 'idle' | 'offline';
  detail: string;
}

export interface EverosContainerStdioStatus {
  agentId: string;
  containerName: string | null;
  running: boolean;
  containerState: string;
  pid: number | null;
  pipeHealth: 'healthy' | 'degraded' | 'offline';
  transportConfigured: string;
  everosBaseUrl: string;
  everosUserId: string;
  pipeFlags: {
    openStdin: boolean;
    stdinOnce: boolean;
    tty: boolean;
    attachStdin: boolean;
    attachStdout: boolean;
    attachStderr: boolean;
  };
  activeProcesses: Array<{ pid: string; command: string }>;
  activeStreams: EverosContainerStreamItem[];
  lastProbe: {
    checkedAt: string;
    reachable: boolean;
    latencyMs: number;
    protocolVersion: string | null;
    serverInfo: { name: string; version: string | null } | null;
    toolsCount: number;
    message: string;
    error: string | null;
  } | null;
}

export interface EverosStdioStreamsSnapshot {
  success: true;
  checkedAt: string;
  dockerChannelAvailable: boolean;
  dockerSocketPath: string;
  runningContainersCount: number;
  healthyPipesCount: number;
  activeStreamsCount: number;
  gatewaySseSubscribers: number;
  everosDaemon: {
    containerName: string;
    running: boolean;
    state: string;
  };
  containers: EverosContainerStdioStatus[];
}

const lastProbeByAgent = new Map<string, EverosContainerStdioStatus['lastProbe']>();

export function maskSecretToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return null;
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}*** (len ${trimmed.length})`;
  }
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

function readAgentEnvVarsMap(agentId: string): { vars: Record<string, string>; filesFound: string[] } {
  const catalog = getEnvCatalog();
  const fileIds = getAgentEnvFileIds(agentId);
  const vars: Record<string, string> = {};
  const filesFound: string[] = [];

  for (const fileId of fileIds) {
    const entry = catalog[fileId];
    if (!entry) continue;
    const read = readEnvBufferSafe(entry.filePath);
    if (read.error || !read.exists || !read.data) continue;
    filesFound.push(fileId);
    for (const line of splitEnvLines(read.data.toString('utf8'))) {
      const parsed = parseEnvLine(line);
      if (!parsed || !parsed.enabled) continue;
      const cleanedVal = parsed.value.trim().replace(/^["']|["']$/g, '');
      if (cleanedVal) {
        vars[parsed.key] = cleanedVal;
      }
    }
  }
  return { vars, filesFound };
}

function resolveServerTokenInfo(): { raw: string | null; masked: string | null; source: string } {
  for (const key of TOKEN_ENV_KEYS) {
    const val = (process.env[key] || '').trim();
    if (val) {
      return { raw: val, masked: maskSecretToken(val), source: `env:${key}` };
    }
  }
  return { raw: null, masked: null, source: 'none' };
}

function resolveAgentTokenInfo(vars: Record<string, string>): { raw: string | null; masked: string | null; sourceKey: string | null } {
  for (const key of TOKEN_ENV_KEYS) {
    const val = (vars[key] || '').trim();
    if (val) {
      return { raw: val, masked: maskSecretToken(val), sourceKey: key };
    }
  }
  return { raw: null, masked: null, sourceKey: null };
}

export async function verifyEverosAuthAndTokens(options: {
  configServerUrl: string;
  overrideServerUrl?: string;
  overrideUserId?: string;
  timeoutMs?: number;
}): Promise<EverosAuthVerificationReport> {
  const checkedAt = new Date().toISOString();
  const rawOverrideUrl = typeof options.overrideServerUrl === 'string' ? options.overrideServerUrl.trim() : '';
  const envUrl = (process.env.EVEROS_BASE_URL || process.env.EVEROS_URL || process.env.EVEROS_ENDPOINT || '').trim();
  const baseUrlValue = rawOverrideUrl || envUrl || options.configServerUrl || resolveDefaultEverosUrl();
  const baseUrlSource = rawOverrideUrl
    ? 'request'
    : process.env.EVEROS_BASE_URL
      ? 'env:EVEROS_BASE_URL'
      : envUrl
        ? 'env:EVEROS_URL'
        : 'configStore.serverUrl';

  const targets = resolveEverosApiTargets(baseUrlValue);
  const baseUrlValid = targets.valid;
  const apiBase = 'apiBase' in targets ? targets.apiBase : '';
  const baseUrlError = 'error' in targets ? targets.error : null;

  const rawOverrideUser = typeof options.overrideUserId === 'string' ? options.overrideUserId.trim() : '';
  const envUser = (process.env.EVEROS_USER_ID || '').trim();
  const userIdValue = rawOverrideUser || envUser || 'clawdock';
  const userIdSource = rawOverrideUser ? 'request' : envUser ? 'env:EVEROS_USER_ID' : 'default:clawdock';
  const userIdValid = SAFE_USER_ID_RE.test(userIdValue);

  const serverToken = resolveServerTokenInfo();
  const timeoutMs = Number.isFinite(Number(options.timeoutMs))
    ? Math.max(400, Math.min(8000, Number(options.timeoutMs)))
    : 2500;

  let daemonReachable = false;
  let daemonHttpStatus: number | null = null;
  let daemonLatencyMs: number | null = null;
  let daemonProbedUrl = apiBase || baseUrlValue;
  let daemonError: string | null = baseUrlError;
  let authAccepted = false;
  let authHttpStatus: number | null = null;
  let authError: string | null = null;
  let authMode: EverosAuthVerificationReport['token']['authMode'] = 'daemon-offline';

  let firstAgentTokenRaw: string | null = null;
  const agents: EverosAgentAuthCheck[] = [];

  for (const agentId of EVEROS_AGENT_IDS) {
    const { vars, filesFound } = readAgentEnvVarsMap(agentId);
    const agentBaseUrl = (vars.EVEROS_BASE_URL || vars.EVEROS_URL || vars.EVEROS_ENDPOINT || '').trim() || null;
    const agentUrlResolution = agentBaseUrl ? resolveEverosApiTargets(agentBaseUrl) : null;
    const agentBaseUrlValid = Boolean(agentUrlResolution && agentUrlResolution.valid);
    const baseUrlMatchesTarget = Boolean(
      agentUrlResolution &&
      agentUrlResolution.valid &&
      targets.valid &&
      agentUrlResolution.origin.toLowerCase() === targets.origin.toLowerCase()
    );

    const expectedUserId = resolveEverosUserId(agentId);
    const configuredUserId = (vars.EVEROS_USER_ID || '').trim() || null;
    const agentUserIdValid = Boolean(configuredUserId && SAFE_USER_ID_RE.test(configuredUserId));
    const userIdAligned = configuredUserId === expectedUserId;

    const agentTok = resolveAgentTokenInfo(vars);
    if (!firstAgentTokenRaw && agentTok.raw) {
      firstAgentTokenRaw = agentTok.raw;
    }
    const hasAgentTok = Boolean(agentTok.raw);
    const hasServerTok = Boolean(serverToken.raw);
    const tokenConfigured = hasAgentTok || hasServerTok;
    const tokenMasked = hasAgentTok ? agentTok.masked : serverToken.masked;
    const tokenSource: EverosAgentAuthCheck['tokenSource'] = hasAgentTok
      ? 'agent-env'
      : hasServerTok
        ? 'server-env'
        : 'missing';

    const transport = (vars.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';

    const issues: string[] = [];
    if (!agentBaseUrl) {
      issues.push('EVEROS_BASE_URL is not explicitly set in agent .env / .env-mcp.');
    } else if (!agentBaseUrlValid) {
      issues.push(`EVEROS_BASE_URL "${agentBaseUrl}" failed URL validation.`);
    } else if (targets.valid && !baseUrlMatchesTarget) {
      issues.push(`EVEROS_BASE_URL (${agentBaseUrl}) differs from hub target (${targets.baseUrl}).`);
    }

    if (!configuredUserId) {
      issues.push(`EVEROS_USER_ID is missing (expected "${expectedUserId}").`);
    } else if (!agentUserIdValid) {
      issues.push(`EVEROS_USER_ID "${configuredUserId}" contains invalid characters.`);
    } else if (!userIdAligned) {
      issues.push(`EVEROS_USER_ID is "${configuredUserId}" (recommended namespace: "${expectedUserId}").`);
    }

    if (!tokenConfigured) {
      issues.push('No API token (EVEROS_API_KEY / EVEROS_TOKEN) configured in agent .env or server env.');
    }

    let status: EverosAgentAuthCheck['status'] = 'verified';
    if (agentBaseUrl && !agentBaseUrlValid) {
      status = 'error';
    } else if (configuredUserId && !agentUserIdValid) {
      status = 'error';
    } else if (issues.length > 0) {
      status = 'warning';
    }

    agents.push({
      agentId,
      expectedUserId,
      configuredUserId,
      userIdValid: agentUserIdValid,
      userIdAligned,
      configuredBaseUrl: agentBaseUrl,
      baseUrlValid: agentBaseUrlValid,
      baseUrlMatchesTarget,
      transport,
      tokenConfigured,
      tokenMasked,
      tokenSource,
      envFilesFound: filesFound,
      status,
      issues,
    });
  }

  const effectiveBearerToken = serverToken.raw || firstAgentTokenRaw;
  const effectiveTokenConfigured = Boolean(effectiveBearerToken);
  const effectiveTokenMasked = serverToken.masked || maskSecretToken(firstAgentTokenRaw);
  const effectiveTokenSource = serverToken.raw
    ? serverToken.source
    : firstAgentTokenRaw
      ? 'agent-env'
      : 'none';

  if (targets.valid) {
    const healthProbe = await probeEverosDaemonHealth(targets.baseUrl, timeoutMs);
    daemonReachable = healthProbe.reachable;
    daemonHttpStatus = healthProbe.httpStatus;
    daemonLatencyMs = healthProbe.latencyMs;
    daemonProbedUrl = healthProbe.probedUrl;
    daemonError = healthProbe.error;

    const authHeaders: Record<string, string> = {
      ...(effectiveBearerToken ? { Authorization: `Bearer ${effectiveBearerToken}` } : {}),
      ...(userIdValid ? { 'X-Everos-User-Id': userIdValue } : {}),
    };
    const authRes = await callEverosHttp(`${targets.apiBase}/memory/get`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        memory_type: 'episode',
        user_id: userIdValid ? userIdValue : 'default',
        app_id: 'clawdock',
        project_id: 'default',
        page: 1,
        page_size: 1,
      },
      timeoutMs,
      operation: 'verify_everos_auth',
    });

    authHttpStatus = authRes.status;
    if (authRes.ok) {
      daemonReachable = true;
      authAccepted = true;
      authMode = effectiveBearerToken ? 'bearer-token' : 'open-local-daemon';
      authError = null;
      if (daemonLatencyMs === null) daemonLatencyMs = authRes.latencyMs;
    } else if (authRes.status === 401 || authRes.status === 403) {
      daemonReachable = true;
      authAccepted = false;
      authMode = 'token-rejected';
      authError = effectiveBearerToken
        ? `EverOS rejected the configured API token (HTTP ${authRes.status}).`
        : `EverOS requires an API token (HTTP ${authRes.status}); configure EVEROS_API_KEY.`;
    } else if (daemonReachable) {
      authAccepted = true;
      authMode = effectiveBearerToken ? 'bearer-token' : 'open-local-daemon';
      authError = authRes.error;
    } else {
      authAccepted = false;
      authMode = 'daemon-offline';
      authError = authRes.error || daemonError;
    }
  }

  const alignedCount = agents.filter((a) => a.userIdAligned).length;
  const hasErrors = !baseUrlValid || !userIdValid || authMode === 'token-rejected' || agents.some((a) => a.status === 'error');
  const hasWarnings =
    !daemonReachable ||
    !effectiveTokenConfigured ||
    agents.some((a) => a.status === 'warning') ||
    alignedCount < agents.length;

  const overallStatus: EverosAuthVerificationReport['overallStatus'] = hasErrors
    ? 'failed'
    : hasWarnings
      ? 'warning'
      : 'verified';

  const summary = hasErrors
    ? authMode === 'token-rejected'
      ? 'EverOS daemon rejected authentication credentials (HTTP 401/403).'
      : 'EverOS authentication configuration contains validation errors.'
    : daemonReachable
      ? `Verified EVEROS_BASE_URL (${targets.valid ? targets.baseUrl : baseUrlValue}) and EVEROS_USER_ID "${userIdValue}" (${alignedCount}/${agents.length} agents aligned).`
      : `Validated EVEROS_BASE_URL & EVEROS_USER_ID locally (${alignedCount}/${agents.length} agents aligned); EverOS daemon is currently offline.`;

  return {
    success: true,
    checkedAt,
    overallStatus,
    baseUrl: {
      value: baseUrlValue,
      valid: baseUrlValid,
      source: baseUrlSource,
      apiBase,
      error: baseUrlError,
    },
    userId: {
      value: userIdValue,
      valid: userIdValid,
      source: userIdSource,
      alignedCount,
      totalAgents: agents.length,
    },
    token: {
      configured: effectiveTokenConfigured,
      masked: effectiveTokenMasked,
      source: effectiveTokenSource,
      authMode,
      authAccepted,
      httpStatus: authHttpStatus,
      error: authError,
    },
    daemon: {
      reachable: daemonReachable,
      probedUrl: daemonProbedUrl,
      apiBase,
      httpStatus: daemonHttpStatus,
      latencyMs: daemonLatencyMs,
      error: daemonError,
    },
    agents,
    summary,
  };
}

function inspectDockerContainerPipes(candidates: string[], dockerEnv: NodeJS.ProcessEnv): {
  found: boolean;
  containerName: string | null;
  running: boolean;
  state: string;
  pid: number | null;
  pipeFlags: EverosContainerStdioStatus['pipeFlags'];
  activeProcesses: Array<{ pid: string; command: string }>;
} {
  const defaultFlags: EverosContainerStdioStatus['pipeFlags'] = {
    openStdin: false,
    stdinOnce: false,
    tty: false,
    attachStdin: false,
    attachStdout: false,
    attachStderr: false,
  };

  for (const cand of candidates) {
    if (!SAFE_CONTAINER_REF_RE.test(cand)) continue;
    const insp = spawnSync(
      'docker',
      [
        'inspect',
        '-f',
        '{{.State.Running}}|{{.State.Status}}|{{.State.Pid}}|{{.Config.OpenStdin}}|{{.Config.StdinOnce}}|{{.Config.Tty}}|{{.Config.AttachStdin}}|{{.Config.AttachStdout}}|{{.Config.AttachStderr}}|{{.Name}}',
        cand,
      ],
      {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: dockerEnv,
      }
    );
    if (insp.status !== 0 || !insp.stdout?.trim()) continue;
    const parts = insp.stdout.trim().split('|');
    if (parts.length < 10) continue;
    const running = parts[0].trim().toLowerCase() === 'true';
    const state = parts[1].trim() || (running ? 'running' : 'stopped');
    const parsedPid = Number.parseInt(parts[2].trim(), 10);
    const pid = Number.isFinite(parsedPid) && parsedPid > 0 ? parsedPid : null;
    const containerName = parts[9].trim().replace(/^\//, '') || cand;
    const pipeFlags = {
      openStdin: parts[3].trim().toLowerCase() === 'true',
      stdinOnce: parts[4].trim().toLowerCase() === 'true',
      tty: parts[5].trim().toLowerCase() === 'true',
      attachStdin: parts[6].trim().toLowerCase() === 'true',
      attachStdout: parts[7].trim().toLowerCase() === 'true',
      attachStderr: parts[8].trim().toLowerCase() === 'true',
    };

    const activeProcesses: Array<{ pid: string; command: string }> = [];
    if (running && SAFE_CONTAINER_REF_RE.test(containerName)) {
      const topRes = spawnSync('docker', ['top', containerName, '-eo', 'pid,comm,args'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: dockerEnv,
      });
      if (topRes.status === 0 && topRes.stdout) {
        const lines = topRes.stdout.split(/\r?\n/).slice(1);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const m = /^(\S+)\s+(.+)$/.exec(trimmed);
          if (!m) continue;
          activeProcesses.push({ pid: m[1], command: m[2].slice(0, 140) });
          if (activeProcesses.length >= 12) break;
        }
      }
    }

    return {
      found: true,
      containerName,
      running,
      state,
      pid,
      pipeFlags,
      activeProcesses,
    };
  }

  return {
    found: false,
    containerName: candidates[0] || null,
    running: false,
    state: 'offline',
    pid: null,
    pipeFlags: defaultFlags,
    activeProcesses: [],
  };
}

export function inspectEverosStdioAndStreams(options: {
  configServerUrl: string;
  agentStates?: Record<string, any>;
} = { configServerUrl: '' }): EverosStdioStreamsSnapshot {
  const checkedAt = new Date().toISOString();
  const dockerSocketPath = resolveDockerSocketPath();
  const dockerAvailable = hasDockerControlChannel();
  const dockerEnv = getDockerExecEnv();
  const gatewaySseSubscribers = getEverosGatewayStreamSubscriberCount();

  let everosDaemon = { containerName: 'everos', running: false, state: 'offline' };
  if (dockerAvailable) {
    const everosInsp = inspectDockerContainerPipes(['everos', 'everos-daemon'], dockerEnv);
    everosDaemon = {
      containerName: everosInsp.containerName || 'everos',
      running: everosInsp.running,
      state: everosInsp.state,
    };
  }

  const containers: EverosContainerStdioStatus[] = [];

  for (const agentId of EVEROS_AGENT_IDS) {
    const { vars } = readAgentEnvVarsMap(agentId);
    const transportConfigured = (vars.EVEROS_MCP_TRANSPORT || 'stdio').trim() || 'stdio';
    const everosBaseUrl =
      (vars.EVEROS_BASE_URL || vars.EVEROS_URL || vars.EVEROS_ENDPOINT || options.configServerUrl || resolveDefaultEverosUrl()).trim();
    const everosUserId = (vars.EVEROS_USER_ID || resolveEverosUserId(agentId)).trim();
    const cachedProbe = lastProbeByAgent.get(agentId) || null;

    if (dockerAvailable) {
      const candidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
      const insp = inspectDockerContainerPipes(candidates, dockerEnv);
      const hasMcpProcess = insp.activeProcesses.some((p) =>
        /(everos-mcp|mcp|node|python|zeroclaw|picoclaw)/i.test(p.command)
      );
      const pipeHealthy =
        insp.running &&
        (cachedProbe?.reachable || hasMcpProcess || (insp.pipeFlags.attachStdout && insp.pipeFlags.attachStderr));
      const pipeHealth: EverosContainerStdioStatus['pipeHealth'] = !insp.running
        ? 'offline'
        : pipeHealthy
          ? 'healthy'
          : 'degraded';

      const activeStreams: EverosContainerStreamItem[] = [];
      if (insp.running) {
        activeStreams.push({
          id: `${agentId}-mcp-stdio`,
          kind: 'mcp-stdio',
          direction: 'bidirectional',
          status: cachedProbe ? (cachedProbe.reachable ? 'active' : 'idle') : hasMcpProcess ? 'active' : 'idle',
          detail: cachedProbe?.reachable
            ? `JSON-RPC 2.0 stdin/stdout verified (${cachedProbe.latencyMs}ms, ${cachedProbe.toolsCount} tools)`
            : `Transport ${transportConfigured} targeting ${everosBaseUrl}`,
        });
        if (insp.pipeFlags.attachStdout || insp.pipeFlags.attachStderr) {
          activeStreams.push({
            id: `${agentId}-container-stdout`,
            kind: 'container-stdout',
            direction: 'outbound',
            status: 'active',
            detail: `Docker log multiplexed pipe attached (PID ${insp.pid ?? '—'})`,
          });
        }
        if (gatewaySseSubscribers > 0) {
          activeStreams.push({
            id: `${agentId}-gateway-sse`,
            kind: 'sse-gateway',
            direction: 'outbound',
            status: 'active',
            detail: `${gatewaySseSubscribers} active EverOS gateway SSE subscriber(s)`,
          });
        }
      }

      containers.push({
        agentId,
        containerName: insp.containerName,
        running: insp.running,
        containerState: insp.state,
        pid: insp.pid,
        pipeHealth,
        transportConfigured,
        everosBaseUrl,
        everosUserId,
        pipeFlags: insp.pipeFlags,
        activeProcesses: insp.activeProcesses,
        activeStreams,
        lastProbe: cachedProbe,
      });
    } else {
      const tracked = options.agentStates?.[agentId];
      const trackedRunning = tracked?.status === 'running';
      const activeStreams: EverosContainerStreamItem[] = [];
      if (gatewaySseSubscribers > 0) {
        activeStreams.push({
          id: `${agentId}-gateway-sse`,
          kind: 'sse-gateway',
          direction: 'outbound',
          status: 'active',
          detail: `${gatewaySseSubscribers} active EverOS gateway SSE subscriber(s)`,
        });
      }
      if (trackedRunning) {
        activeStreams.push({
          id: `${agentId}-mcp-stdio`,
          kind: 'mcp-stdio',
          direction: 'bidirectional',
          status: cachedProbe?.reachable ? 'active' : 'idle',
          detail: `Configured stdio (${transportConfigured}) -> ${everosBaseUrl} (Docker socket unavailable)`,
        });
      }

      containers.push({
        agentId,
        containerName: tracked?.containerName || AGENT_CONTAINER_MAPPING[agentId]?.[0] || agentId,
        running: Boolean(trackedRunning),
        containerState: trackedRunning ? 'running (unattached)' : 'offline',
        pid: null,
        pipeHealth: !trackedRunning ? 'offline' : 'degraded',
        transportConfigured,
        everosBaseUrl,
        everosUserId,
        pipeFlags: {
          openStdin: false,
          stdinOnce: false,
          tty: false,
          attachStdin: false,
          attachStdout: false,
          attachStderr: false,
        },
        activeProcesses: [],
        activeStreams,
        lastProbe: cachedProbe,
      });
    }
  }

  const runningContainersCount = containers.filter((c) => c.running).length;
  const healthyPipesCount = containers.filter((c) => c.pipeHealth === 'healthy').length;
  const activeStreamsCount = containers.reduce((sum, c) => sum + c.activeStreams.filter((s) => s.status === 'active').length, 0);

  return {
    success: true,
    checkedAt,
    dockerChannelAvailable: dockerAvailable,
    dockerSocketPath,
    runningContainersCount,
    healthyPipesCount,
    activeStreamsCount,
    gatewaySseSubscribers,
    everosDaemon,
    containers,
  };
}

export function probeEverosStdioStreams(options: {
  agentId: string;
  command: string;
  args: string[];
  timeoutMs: number;
  configServerUrl: string;
  agentStates?: Record<string, any>;
}): {
  results: McpStdioProbeAgentResult[];
  snapshot: EverosStdioStreamsSnapshot;
} {
  const targets = options.agentId === 'all' ? [...EVEROS_AGENT_IDS] : [options.agentId];
  const checkedAt = new Date().toISOString();
  const results = targets.map((aid) => {
    const res = probeMcpStdioInContainer(aid, options.command, options.args, options.timeoutMs);
    lastProbeByAgent.set(aid, {
      checkedAt,
      reachable: res.reachable,
      latencyMs: res.latencyMs,
      protocolVersion: res.protocolVersion,
      serverInfo: res.serverInfo,
      toolsCount: res.tools.length,
      message: res.message,
      error: res.error,
    });
    return res;
  });

  const snapshot = inspectEverosStdioAndStreams({
    configServerUrl: options.configServerUrl,
    agentStates: options.agentStates,
  });

  return { results, snapshot };
}

export interface EverosAuthRotateDiffEntry {
  agentId: string;
  fileId: string;
  filePath: string;
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  lines: UnifiedDiffLine[];
}

export interface EverosAuthRotateResult {
  success: true;
  dryRun: boolean;
  targetBaseUrl: string;
  tokenRotated: boolean;
  tokenMasked: string | null;
  updatedAgents: string[];
  diffs: EverosAuthRotateDiffEntry[];
  restartedContainers: Array<{ agentId: string; containerName: string; status: 'restarted' | 'skipped' | 'error'; detail: string }>;
  verification: EverosAuthVerificationReport;
  message: string;
}

function buildProposedEnvText(currentText: string, updates: Record<string, string>): string {
  const lines = currentText ? splitEnvLines(currentText) : [];
  const seen = new Set<string>();
  const nextLines = lines.map((raw) => {
    const parsed = parseEnvLine(raw);
    if (parsed && parsed.enabled && Object.prototype.hasOwnProperty.call(updates, parsed.key)) {
      seen.add(parsed.key);
      return `${parsed.key}=${updates[parsed.key]}`;
    }
    return raw;
  });
  for (const [k, v] of Object.entries(updates)) {
    if (!seen.has(k)) {
      nextLines.push(`${k}=${v}`);
    }
  }
  return `${nextLines.join('\n').replace(/\n+$/, '')}\n`;
}

export async function rotateEverosAuthAndAlign(options: {
  configServerUrl: string;
  serverUrl?: string;
  userId?: string;
  apiToken?: string;
  generateNewToken?: boolean;
  alignNamespaces?: boolean;
  agents?: string[];
  dryRun?: boolean;
  restartContainers?: boolean;
  timeoutMs?: number;
}): Promise<{ ok: true; result: EverosAuthRotateResult } | { ok: false; status: number; error: string }> {
  const rawBaseUrl = (options.serverUrl || '').trim() || options.configServerUrl || resolveDefaultEverosUrl();
  const targets = resolveEverosApiTargets(rawBaseUrl);
  if (!targets.valid || 'error' in targets) {
    return { ok: false, status: 400, error: 'error' in targets ? targets.error : 'Invalid target EverOS URL.' };
  }

  const overrideUser = typeof options.userId === 'string' && options.userId.trim() ? options.userId.trim() : '';
  if (overrideUser && !SAFE_USER_ID_RE.test(overrideUser)) {
    return { ok: false, status: 400, error: 'Invalid EVEROS_USER_ID format. Use alphanumeric, dot, underscore, or dash.' };
  }

  const dryRun = Boolean(options.dryRun);
  const alignNamespaces = options.alignNamespaces !== false;
  const suppliedToken = typeof options.apiToken === 'string' ? options.apiToken.trim() : '';
  const shouldRotateToken = Boolean(suppliedToken) || options.generateNewToken !== false;
  const nextRawToken = suppliedToken || (shouldRotateToken ? `evk_${crypto.randomBytes(18).toString('hex')}` : '');
  const nextTokenMasked = nextRawToken ? maskSecretToken(nextRawToken) : null;

  const validAgents = new Set<string>(EVEROS_AGENT_IDS);
  const selectedAgents =
    Array.isArray(options.agents) && options.agents.length > 0
      ? options.agents.filter((a) => validAgents.has(a))
      : [...EVEROS_AGENT_IDS];
  if (selectedAgents.length === 0) {
    return { ok: false, status: 400, error: 'Select at least one valid agent.' };
  }

  const catalog = getEnvCatalog();
  const updatedAgents: string[] = [];
  const diffs: EverosAuthRotateDiffEntry[] = [];
  const restartedContainers: EverosAuthRotateResult['restartedContainers'] = [];

  for (const agentId of selectedAgents) {
    const fileIds = getAgentEnvFileIds(agentId);
    const primaryFileId = fileIds[0];
    const entry = primaryFileId ? catalog[primaryFileId] : undefined;
    if (!entry) continue;

    const read = readEnvBufferSafe(entry.filePath);
    const currentText = read.exists && read.data ? read.data.toString('utf8') : '';
    const { vars } = readAgentEnvVarsMap(agentId);
    const targetUserId = alignNamespaces
      ? resolveEverosUserId(agentId)
      : overrideUser || vars.EVEROS_USER_ID || resolveEverosUserId(agentId);

    const updates: Record<string, string> = {
      EVEROS_BASE_URL: targets.baseUrl,
      EVEROS_USER_ID: targetUserId,
    };
    if (!vars.EVEROS_MCP_TRANSPORT) {
      updates.EVEROS_MCP_TRANSPORT = 'stdio';
    }
    if (shouldRotateToken && nextRawToken) {
      updates.EVEROS_API_KEY = nextRawToken;
    }

    const proposedText = buildProposedEnvText(currentText, updates);
    const diff = computeUnifiedLineDiff(currentText, proposedText, 120);
    diffs.push({
      agentId,
      fileId: primaryFileId,
      filePath: entry.filePath,
      hasChanges: diff.hasChanges,
      addedCount: diff.addedCount,
      removedCount: diff.removedCount,
      lines: diff.lines,
    });

    if (!dryRun) {
      fs.mkdirSync(path.dirname(entry.filePath), { recursive: true });
      upsertAgentEnvVarsServer(
        agentId,
        Object.entries(updates).map(([key, value]) => ({ key, value, enabled: true }))
      );
      updatedAgents.push(agentId);
    } else if (diff.hasChanges) {
      updatedAgents.push(agentId);
    }
  }

  if (!dryRun && shouldRotateToken && nextRawToken) {
    process.env.EVEROS_API_KEY = nextRawToken;
  }

  if (options.restartContainers) {
    const dockerAvailable = hasDockerControlChannel();
    const dockerEnv = getDockerExecEnv();
    for (const agentId of selectedAgents) {
      const candidate = (AGENT_CONTAINER_MAPPING[agentId] && AGENT_CONTAINER_MAPPING[agentId][0]) || agentId;
      if (dryRun) {
        restartedContainers.push({
          agentId,
          containerName: candidate,
          status: 'skipped',
          detail: `Dry-run: would restart "${candidate}" if running`,
        });
        continue;
      }
      if (!dockerAvailable || !SAFE_CONTAINER_REF_RE.test(candidate)) {
        restartedContainers.push({
          agentId,
          containerName: candidate,
          status: 'skipped',
          detail: 'Docker socket unattached; container restart skipped',
        });
        continue;
      }
      const res = spawnSync('docker', ['restart', candidate], {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: dockerEnv,
      });
      if (res.status === 0) {
        restartedContainers.push({
          agentId,
          containerName: candidate,
          status: 'restarted',
          detail: `Restarted container "${candidate}" with updated environment`,
        });
      } else {
        restartedContainers.push({
          agentId,
          containerName: candidate,
          status: 'error',
          detail: (res.stderr || res.stdout || `docker restart exited ${res.status}`).trim().slice(0, 180),
        });
      }
    }
  }

  const verification = await verifyEverosAuthAndTokens({
    configServerUrl: targets.baseUrl,
    overrideServerUrl: targets.baseUrl,
    overrideUserId: overrideUser || undefined,
    timeoutMs: options.timeoutMs,
  });

  const message = dryRun
    ? `Dry-run complete: ${diffs.filter((d) => d.hasChanges).length} agent environment file(s) would be updated for ${targets.baseUrl}.`
    : `Rotated & aligned EverOS auth across ${updatedAgents.length} agent(s) (${nextTokenMasked ? `token ${nextTokenMasked}` : 'namespace & URL alignment'}).`;

  return {
    ok: true,
    result: {
      success: true,
      dryRun,
      targetBaseUrl: targets.baseUrl,
      tokenRotated: shouldRotateToken && Boolean(nextRawToken),
      tokenMasked: nextTokenMasked,
      updatedAgents,
      diffs,
      restartedContainers,
      verification,
      message,
    },
  };
}

export interface EverosStdioHealAction {
  agentId: string;
  containerName: string;
  envAligned: boolean;
  restartStatus: 'restarted' | 'simulated' | 'skipped' | 'error';
  detail: string;
}

export function healEverosStdioStreams(options: {
  agentId?: string;
  dryRun?: boolean;
  configServerUrl: string;
  agentStates?: Record<string, any>;
}): {
  success: true;
  dryRun: boolean;
  dockerChannelAvailable: boolean;
  actions: EverosStdioHealAction[];
  snapshot: EverosStdioStreamsSnapshot;
  message: string;
} {
  const dryRun = Boolean(options.dryRun);
  const dockerAvailable = hasDockerControlChannel();
  const dockerEnv = getDockerExecEnv();
  const targetIds =
    !options.agentId || options.agentId === 'all'
      ? [...EVEROS_AGENT_IDS]
      : EVEROS_AGENT_IDS.includes(options.agentId as (typeof EVEROS_AGENT_IDS)[number])
        ? [options.agentId]
        : [...EVEROS_AGENT_IDS];

  const preSnapshot = inspectEverosStdioAndStreams({
    configServerUrl: options.configServerUrl,
    agentStates: options.agentStates,
  });

  const actions: EverosStdioHealAction[] = [];

  for (const agentId of targetIds) {
    const entry = preSnapshot.containers.find((c) => c.agentId === agentId);
    const containerName = entry?.containerName || (AGENT_CONTAINER_MAPPING[agentId]?.[0] ?? agentId);
    let envAligned = false;

    if (!dryRun) {
      try {
        upsertAgentEnvVarsServer(agentId, [
          { key: 'EVEROS_MCP_TRANSPORT', value: 'stdio', enabled: true },
          {
            key: 'EVEROS_BASE_URL',
            value: entry?.everosBaseUrl || options.configServerUrl || resolveDefaultEverosUrl(),
            enabled: true,
          },
          {
            key: 'EVEROS_USER_ID',
            value: entry?.everosUserId || resolveEverosUserId(agentId),
            enabled: true,
          },
        ]);
        envAligned = true;
      } catch {
        envAligned = false;
      }
    }

    if (dryRun) {
      actions.push({
        agentId,
        containerName,
        envAligned: false,
        restartStatus: 'simulated',
        detail: dockerAvailable
          ? `Dry-run: would align EVEROS_MCP_TRANSPORT=stdio and restart "${containerName}" if degraded/offline`
          : `Dry-run: would align EVEROS_MCP_TRANSPORT=stdio (Docker socket unavailable for container restart)`,
      });
      continue;
    }

    if (!dockerAvailable || !SAFE_CONTAINER_REF_RE.test(containerName)) {
      actions.push({
        agentId,
        containerName,
        envAligned,
        restartStatus: 'skipped',
        detail: 'Aligned stdio env config; skipped container restart because Docker socket is unattached',
      });
      continue;
    }

    const res = spawnSync('docker', ['restart', containerName], {
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: dockerEnv,
    });
    if (res.status === 0) {
      actions.push({
        agentId,
        containerName,
        envAligned,
        restartStatus: 'restarted',
        detail: `Aligned stdio env and restarted "${containerName}"`,
      });
    } else {
      actions.push({
        agentId,
        containerName,
        envAligned,
        restartStatus: 'error',
        detail: (res.stderr || res.stdout || `docker restart exited ${res.status}`).trim().slice(0, 180),
      });
    }
  }

  const snapshot = inspectEverosStdioAndStreams({
    configServerUrl: options.configServerUrl,
    agentStates: options.agentStates,
  });

  const restartedCount = actions.filter((a) => a.restartStatus === 'restarted').length;
  const message = dryRun
    ? `Dry-run evaluated ${actions.length} agent container(s) for stdio pipe repair.`
    : restartedCount > 0
      ? `Aligned stdio env across ${actions.length} agent(s) and restarted ${restartedCount} container(s).`
      : `Aligned stdio env across ${actions.length} agent(s); no live Docker restarts executed.`;

  return {
    success: true,
    dryRun,
    dockerChannelAvailable: dockerAvailable,
    actions,
    snapshot,
    message,
  };
}
