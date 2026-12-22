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


export async function restartAgentContainer(
  agentId: AgentId
): Promise<{
  success: boolean;
  containerId?: string;
  containerName?: string;
  action?: string;
  containerRestarted?: boolean;
  simulated?: boolean;
  message?: string;
  error?: string;
}> {
  const res = await fetch(`/api/agents/${agentId}/restart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() }
  });
  return res.json();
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
  command: string
): Promise<AgentExecResult> {
  const res = await fetch(`/api/agents/${agentId}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
    body: JSON.stringify({ command })
  });
  const data = await res.json();
  return {
    success: Boolean(data?.success),
    agentId: data?.agentId || agentId,
    command: data?.command || command,
    container: data?.container,
    output: data?.output || '',
    error: data?.error,
    exitCode: data?.exitCode,
    timestamp: data?.timestamp || new Date().toISOString(),
    isSimulated: data?.isSimulated
  };
}

