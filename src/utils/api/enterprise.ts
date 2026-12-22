/**
 * Domain API client for Operations, Automation, Pipelines, Vault, RBAC, Backups, and Compliance.
 * Session bearer token is kept strictly in JS memory (never written to localStorage/sessionStorage).
 */

import {
  getApiAuthHeaders,
  getOperatorSessionToken,
  setOperatorSessionToken,
} from './core';

export { getOperatorSessionToken, setOperatorSessionToken };

export function buildEnterpriseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...getApiAuthHeaders(),
    ...extra,
  };
}

async function apiJson<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: buildEnterpriseHeaders(init.headers as Record<string, string>),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const vaultApi = {
  status: () => apiJson('/api/vault/status'),
  init: (passphrase: string) => apiJson('/api/vault/init', { method: 'POST', body: JSON.stringify({ passphrase }) }),
  unlock: (passphrase: string) => apiJson('/api/vault/unlock', { method: 'POST', body: JSON.stringify({ passphrase }) }),
  lock: () => apiJson('/api/vault/lock', { method: 'POST' }),
  list: (tenantId?: string) => apiJson(`/api/vault/secrets${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  save: (payload: {
    id?: string;
    name: string;
    value: string;
    category: string;
    description?: string;
    tenantId?: string;
  }) => apiJson('/api/vault/secrets', { method: 'POST', body: JSON.stringify(payload) }),
  reveal: (id: string) => apiJson(`/api/vault/secrets/${encodeURIComponent(id)}/reveal`, { method: 'POST' }),
  remove: (id: string) => apiJson(`/api/vault/secrets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export const rbacApi = {
  status: () => apiJson('/api/rbac/status'),
  bootstrap: async (payload: { email: string; displayName?: string; password: string }) => {
    const res = await apiJson('/api/rbac/bootstrap', { method: 'POST', body: JSON.stringify(payload) });
    if (res.token) setOperatorSessionToken(res.token);
    return res;
  },
  login: async (payload: { email?: string; password: string }) => {
    const res = await apiJson('/api/rbac/login', { method: 'POST', body: JSON.stringify(payload) });
    if (res.token) setOperatorSessionToken(res.token);
    return res;
  },
  logout: async () => {
    const res = await apiJson('/api/rbac/logout', { method: 'POST' });
    setOperatorSessionToken('');
    return res;
  },
  operators: () => apiJson('/api/rbac/operators'),
  listOperators: () => apiJson('/api/rbac/operators'),
  createOperator: (payload: { email: string; displayName: string; password: string; role: string; tenantIds: string[] }) =>
    apiJson('/api/rbac/operators', { method: 'POST', body: JSON.stringify(payload) }),
  updateOperator: (id: string, patch: { role?: string; active?: boolean; tenantIds?: string[] }) =>
    apiJson(`/api/rbac/operators/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteOperator: (id: string) => apiJson(`/api/rbac/operators/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createTenant: (payload: { name: string; slug: string; description?: string; allowedAgents?: string[] }) =>
    apiJson('/api/rbac/tenants', { method: 'POST', body: JSON.stringify(payload) }),
  updateTenant: (id: string, patch: { name?: string; description?: string; allowedAgents?: string[] }) =>
    apiJson(`/api/rbac/tenants/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  tenantAgents: (id: string) =>
    apiJson(`/api/rbac/tenants/${encodeURIComponent(id)}/agents`),
  switchTenant: (tenantId: string) =>
    apiJson('/api/rbac/tenant', { method: 'POST', body: JSON.stringify({ tenantId }) }),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    apiJson('/api/rbac/password', { method: 'POST', body: JSON.stringify(payload) }),
  sessions: () => apiJson('/api/rbac/sessions'),
  revokeSession: (sessionId: string) =>
    apiJson(`/api/rbac/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
};

export const backupsApi = {
  list: (tenantId?: string) =>
    apiJson(`/api/backups${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  updateSchedule: (patch: Record<string, any>) =>
    apiJson('/api/backups/schedule', { method: 'PUT', body: JSON.stringify(patch) }),
  runNow: (label: string, tenantId?: string) =>
    apiJson('/api/backups/run', { method: 'POST', body: JSON.stringify({ label, tenantId }) }),
  verify: (id: string, tenantId?: string) =>
    apiJson(`/api/backups/${encodeURIComponent(id)}/verify${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`, { method: 'POST' }),
  restore: (id: string, tenantId?: string) =>
    apiJson(`/api/backups/${encodeURIComponent(id)}/restore${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`, { method: 'POST' }),
  remove: (id: string, tenantId?: string) =>
    apiJson(`/api/backups/${encodeURIComponent(id)}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`, { method: 'DELETE' }),
};

export const complianceApi = {
  report: (framework = 'ALL', tenantId?: string) =>
    apiJson(
      `/api/compliance/report?framework=${encodeURIComponent(framework)}${
        tenantId && tenantId !== 'all' ? `&tenantId=${encodeURIComponent(tenantId)}` : ''
      }`
    ),
};

export const opsApi = {
  anomalies: () => apiJson('/api/anomalies'),
  playbooks: (tenantId?: string) =>
    apiJson(`/api/playbooks${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  createPlaybook: (payload: Record<string, any>) =>
    apiJson('/api/playbooks', { method: 'POST', body: JSON.stringify(payload) }),
  updatePlaybook: (id: string, patch: Record<string, any>) =>
    apiJson(`/api/playbooks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deletePlaybook: (id: string) => apiJson(`/api/playbooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runPlaybook: (id: string, opts?: { targetAgentId?: string; dryRun?: boolean; reason?: string }) =>
    apiJson(`/api/playbooks/${encodeURIComponent(id)}/run`, { method: 'POST', body: JSON.stringify(opts || {}) }),
  evaluatePlaybooks: () => apiJson('/api/playbooks/evaluate', { method: 'POST' }),
  getPlaybookScheduler: () => apiJson('/api/playbooks/scheduler'),
  setPlaybookScheduler: (autoEvaluateEnabled: boolean) =>
    apiJson('/api/playbooks/scheduler', { method: 'PUT', body: JSON.stringify({ autoEvaluateEnabled }) }),
  federationNodes: (tenantId?: string) =>
    apiJson(`/api/federation/nodes${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  createNode: (payload: Record<string, any>) =>
    apiJson('/api/federation/nodes', { method: 'POST', body: JSON.stringify(payload) }),
  updateNode: (id: string, patch: Record<string, any>) =>
    apiJson(`/api/federation/nodes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNode: (id: string) => apiJson(`/api/federation/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  probeNode: (id: string) => apiJson(`/api/federation/nodes/${encodeURIComponent(id)}/probe`, { method: 'POST' }),
  webhooks: (tenantId?: string) =>
    apiJson(`/api/webhooks${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  createWebhook: (payload: Record<string, any>) =>
    apiJson('/api/webhooks', { method: 'POST', body: JSON.stringify(payload) }),
  updateWebhook: (id: string, patch: Record<string, any>) =>
    apiJson(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteWebhook: (id: string) => apiJson(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWebhook: (id: string) => apiJson(`/api/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  timeseries: (range = '24h') => apiJson(`/api/metrics/timeseries?range=${encodeURIComponent(range)}`),
  pipelines: (tenantId?: string) =>
    apiJson(`/api/pipelines${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  savePipeline: (payload: Record<string, any>) =>
    apiJson('/api/pipelines', { method: 'POST', body: JSON.stringify(payload) }),
  deletePipeline: (id: string) => apiJson(`/api/pipelines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  dryRunPipeline: (id: string) => apiJson(`/api/pipelines/${encodeURIComponent(id)}/dry-run`, { method: 'POST' }),
  runPipeline: (id: string, inputText = '') =>
    apiJson(`/api/pipelines/${encodeURIComponent(id)}/run`, { method: 'POST', body: JSON.stringify({ inputText }) }),
  getDashboardLayout: (tenantId?: string) =>
    apiJson(`/api/preferences/dashboard${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  saveDashboardLayout: (payload: Record<string, any>, tenantId?: string) =>
    apiJson('/api/preferences/dashboard', {
      method: 'PUT',
      body: JSON.stringify(tenantId ? { ...payload, tenantId } : payload),
    }),
  getTelemetryThresholds: (tenantId?: string, agentId?: string) => {
    const qs = new URLSearchParams();
    if (tenantId && tenantId !== 'all') qs.set('tenantId', tenantId);
    if (agentId) qs.set('agentId', agentId);
    const q = qs.toString();
    return apiJson(`/api/preferences/telemetry${q ? `?${q}` : ''}`);
  },
  saveTelemetryThresholds: (
    payload: { cpuWarn?: number; cpuCrit?: number; memWarn?: number; memCrit?: number; tenantId?: string; agentId?: string }
  ) =>
    apiJson('/api/preferences/telemetry', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
};
