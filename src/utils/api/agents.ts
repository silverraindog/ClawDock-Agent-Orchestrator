import type { AgentId, AgentStatus } from '../../types';
import { getApiAuthHeaders, logApiFailure, type AgentExecResult } from './core';

export interface RuntimeAgentStateEntry {
  status?: AgentStatus;
  containerId?: string;
  containerName?: string;
  version?: string;
  dockerImage?: string;
  uptimeSeconds?: number;
  uptimeHistory?: number[];
  latencyHistory?: number[];
  uptimePct?: number;
  avgLatencyMs?: number;
}

export async function fetchRuntimeAgentStates(): Promise<Record<string, RuntimeAgentStateEntry>> {
  try {
    const res = await fetch('/api/state', { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const data = await res.json();
    return (data?.agentStates || {}) as Record<string, RuntimeAgentStateEntry>;
  } catch {
    return {};
  }
}


export interface AgentLifecycleActionResult {
  success: boolean;
  status?: AgentStatus;
  containerId?: string;
  containerName?: string;
  action?: string;
  containerRestarted?: boolean;
  simulated?: boolean;
  dryRun?: boolean;
  message?: string;
  error?: string;
  remediation?: string[];
}

export async function startAgentContainer(
  agentId: AgentId,
  options: { dryRun?: boolean } = {}
): Promise<AgentLifecycleActionResult> {
  const res = await fetch(`/api/agents/${agentId}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
    body: JSON.stringify({ dryRun: Boolean(options.dryRun) }),
  });
  const data = (await res.json().catch(() => null)) as AgentLifecycleActionResult & { detail?: string } | null;
  if (!res.ok || data?.success === false) {
    return {
      success: false,
      status: data?.status,
      error: data?.error || data?.detail || `Start request failed (HTTP ${res.status})`,
      remediation: Array.isArray(data?.remediation) ? data.remediation : undefined,
      simulated: Boolean(data?.simulated),
      dryRun: Boolean(data?.dryRun),
    };
  }
  return data || { success: true, status: 'running', action: 'started' };
}

export async function stopAgentContainer(
  agentId: AgentId,
  options: { dryRun?: boolean } = {}
): Promise<AgentLifecycleActionResult> {
  const res = await fetch(`/api/agents/${agentId}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
    body: JSON.stringify({ dryRun: Boolean(options.dryRun) }),
  });
  const data = (await res.json().catch(() => null)) as AgentLifecycleActionResult & { detail?: string } | null;
  if (!res.ok || data?.success === false) {
    return {
      success: false,
      status: data?.status,
      error: data?.error || data?.detail || `Stop request failed (HTTP ${res.status})`,
      remediation: Array.isArray(data?.remediation) ? data.remediation : undefined,
      simulated: Boolean(data?.simulated),
      dryRun: Boolean(data?.dryRun),
    };
  }
  return data || { success: true, status: 'stopped' };
}

export async function restartAgentContainer(
  agentId: AgentId,
  options: { dryRun?: boolean } = {}
): Promise<AgentLifecycleActionResult> {
  const res = await fetch(`/api/agents/${agentId}/restart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
    body: JSON.stringify({ dryRun: Boolean(options.dryRun) }),
  });
  const data = (await res.json().catch(() => null)) as AgentLifecycleActionResult & { detail?: string } | null;
  if (!res.ok || data?.success === false) {
    return {
      success: false,
      status: data?.status,
      containerId: data?.containerId,
      containerName: data?.containerName,
      error: data?.error || data?.detail || `Restart request failed (HTTP ${res.status})`,
      remediation: Array.isArray(data?.remediation) ? data.remediation : undefined,
      simulated: Boolean(data?.simulated),
      dryRun: Boolean(data?.dryRun),
    };
  }
  return data || { success: true, action: 'restarted' };
}

export async function restartAllAgentContainers(): Promise<{
  success: boolean;
  error?: string;
  results?: Array<{ agentId: AgentId; success: boolean; status?: string; error?: string }>;
}> {
  const res = await fetch('/api/containers/restart-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() }
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail || data?.error || `Restart request failed (HTTP ${res.status})`);
  if (typeof data?.success !== 'boolean') throw new Error('Invalid restart response from the server.');
  return data;
}


export async function executeAgentCommand(
  agentId: AgentId,
  command: string,
  options: { dryRun?: boolean } = {}
): Promise<AgentExecResult> {
  const res = await fetch(`/api/agents/${agentId}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
    body: JSON.stringify({ command, ...(options.dryRun ? { dryRun: true } : {}) })
  });
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  const fallbackErr = !res.ok ? `Command request failed (HTTP ${res.status})` : undefined;
  return {
    success: res.ok && Boolean(data?.success),
    agentId: typeof data?.agentId === 'string' ? data.agentId : agentId,
    command: typeof data?.command === 'string' ? data.command : command,
    container: typeof data?.container === 'string' ? data.container : undefined,
    output: typeof data?.output === 'string' ? data.output : '',
    error: typeof data?.error === 'string' ? data.error : typeof data?.detail === 'string' ? data.detail : fallbackErr,
    exitCode: typeof data?.exitCode === 'number' ? data.exitCode : undefined,
    timestamp: typeof data?.timestamp === 'string' ? data.timestamp : new Date().toISOString(),
    isSimulated: typeof data?.isSimulated === 'boolean' ? data.isSimulated : undefined,
    simulated: typeof data?.simulated === 'boolean' ? data.simulated : undefined,
    dryRun: typeof data?.dryRun === 'boolean' ? data.dryRun : undefined,
    remediation: Array.isArray(data?.remediation) ? (data.remediation as string[]) : undefined,
  };
}


