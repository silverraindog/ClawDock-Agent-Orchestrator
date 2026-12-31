/**
 * Strongly typed API client for EverOS authentication verification and stdio stream diagnostics.
 */

import { apiFetch } from './core';

export interface EverosAgentAuthCheckItem {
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
  success: boolean;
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
  agents: EverosAgentAuthCheckItem[];
  summary: string;
  error?: string;
}

export interface EverosContainerStreamEntry {
  id: string;
  kind: 'mcp-stdio' | 'sse-gateway' | 'container-stdout' | 'health-stream';
  direction: 'bidirectional' | 'outbound' | 'inbound';
  status: 'active' | 'idle' | 'offline';
  detail: string;
}

export interface EverosContainerStdioStatusItem {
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
  activeStreams: EverosContainerStreamEntry[];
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

export interface EverosStdioStreamsResponse {
  success: boolean;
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
  containers: EverosContainerStdioStatusItem[];
  anyReachable?: boolean;
  error?: string;
}

export async function verifyEverosAuthTokens(opts?: {
  serverUrl?: string;
  userId?: string;
  timeoutMs?: number;
}): Promise<EverosAuthVerificationReport> {
  const res = await apiFetch('/api/everos/verify-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts || {}),
    cache: 'no-store',
    timeoutMs: 12000,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<EverosAuthVerificationReport> & { error?: string };
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `EverOS auth verification failed (HTTP ${res.status})`);
  }
  return data as EverosAuthVerificationReport;
}

export async function fetchEverosStdioStreams(): Promise<EverosStdioStreamsResponse> {
  const res = await apiFetch('/api/everos/stdio-streams', {
    method: 'GET',
    cache: 'no-store',
    timeoutMs: 10000,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<EverosStdioStreamsResponse> & { error?: string };
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `Failed to inspect stdio streams (HTTP ${res.status})`);
  }
  return data as EverosStdioStreamsResponse;
}

export async function probeEverosStdioStreamsClient(opts?: {
  agentId?: string;
  command?: string;
  timeoutMs?: number;
}): Promise<EverosStdioStreamsResponse> {
  const res = await apiFetch('/api/everos/stdio-streams/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentId: opts?.agentId || 'all',
      command: opts?.command || 'everos-mcp',
      timeoutMs: opts?.timeoutMs || 4000,
    }),
    cache: 'no-store',
    timeoutMs: 15000,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<EverosStdioStreamsResponse> & { error?: string };
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `Stdio stream probe failed (HTTP ${res.status})`);
  }
  return data as EverosStdioStreamsResponse;
}

export interface EverosDiffLine {
  type: 'context' | 'add' | 'remove';
  line: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface EverosAuthRotateDiffEntry {
  agentId: string;
  fileId: string;
  filePath: string;
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  lines: EverosDiffLine[];
}

export interface EverosAuthRotateResponse {
  success: boolean;
  dryRun: boolean;
  targetBaseUrl: string;
  tokenRotated: boolean;
  tokenMasked: string | null;
  updatedAgents: string[];
  diffs: EverosAuthRotateDiffEntry[];
  restartedContainers: Array<{
    agentId: string;
    containerName: string;
    status: 'restarted' | 'skipped' | 'error';
    detail: string;
  }>;
  verification: EverosAuthVerificationReport;
  message: string;
  error?: string;
}

export async function rotateEverosAuthClient(opts: {
  serverUrl?: string;
  userId?: string;
  apiToken?: string;
  generateNewToken?: boolean;
  alignNamespaces?: boolean;
  agents?: string[];
  dryRun?: boolean;
  restartContainers?: boolean;
  timeoutMs?: number;
}): Promise<EverosAuthRotateResponse> {
  const res = await apiFetch('/api/everos/rotate-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
    cache: 'no-store',
    timeoutMs: 20000,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<EverosAuthRotateResponse> & { error?: string };
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `Failed to rotate EverOS auth (HTTP ${res.status})`);
  }
  return data as EverosAuthRotateResponse;
}

export interface EverosStdioHealActionItem {
  agentId: string;
  containerName: string;
  envAligned: boolean;
  restartStatus: 'restarted' | 'simulated' | 'skipped' | 'error';
  detail: string;
}

export interface EverosStdioHealResponse {
  success: boolean;
  dryRun: boolean;
  dockerChannelAvailable: boolean;
  actions: EverosStdioHealActionItem[];
  snapshot: EverosStdioStreamsResponse;
  message: string;
  error?: string;
}

export async function healEverosStdioStreamsClient(opts?: {
  agentId?: string;
  dryRun?: boolean;
}): Promise<EverosStdioHealResponse> {
  const res = await apiFetch('/api/everos/stdio-streams/heal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentId: opts?.agentId || 'all',
      dryRun: Boolean(opts?.dryRun),
    }),
    cache: 'no-store',
    timeoutMs: 25000,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<EverosStdioHealResponse> & { error?: string };
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `Stdio pipe heal failed (HTTP ${res.status})`);
  }
  return data as EverosStdioHealResponse;
}

