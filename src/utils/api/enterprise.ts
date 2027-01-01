/**
 * Domain API client for Operations, Automation, Pipelines, Vault, RBAC, Backups, and Compliance.
 * Session bearer token is kept strictly in JS memory (never written to localStorage/sessionStorage).
 */

import type { OperatorRbacStatus, OperatorSessionInfo, TenantWorkspace } from '../../hooks/useOperatorSession';
import {
  apiFetch,
  getApiAuthHeaders,
  getOperatorSessionToken,
  setOperatorSessionToken,
} from './core';

export { getOperatorSessionToken, setOperatorSessionToken };

export interface EnterpriseBaseResponse {
  success?: boolean;
  error?: string;
  message?: string;
}

export interface VaultStatusInfo {
  initialized?: boolean;
  unlocked?: boolean;
  secretCount?: number;
  [key: string]: unknown;
}

export interface VaultSecretSummary {
  id: string;
  name: string;
  category: string;
  description?: string;
  tenantId?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface VaultListResponse extends EnterpriseBaseResponse {
  status?: VaultStatusInfo;
  secrets?: VaultSecretSummary[];
}

export interface VaultRevealResponse extends EnterpriseBaseResponse {
  id?: string;
  value: string;
}

export interface VaultRotateResponse extends EnterpriseBaseResponse {
  dryRun?: boolean;
  previousVersion?: number;
  nextVersion?: number;
  secret?: VaultSecretSummary;
}

export interface RbacAuthResponse extends EnterpriseBaseResponse {
  token?: string;
  session?: OperatorSessionInfo | null;
}

export interface RbacOperatorsResponse extends EnterpriseBaseResponse {
  operators?: Array<Record<string, unknown>>;
  tenants?: TenantWorkspace[];
}

export interface RbacTenantSwitchResponse extends EnterpriseBaseResponse {
  activeTenantId?: string;
}

export interface RbacSessionsResponse extends EnterpriseBaseResponse {
  sessions?: Array<{
    id: string;
    operatorId?: string;
    email?: string;
    role?: string;
    createdAt?: string;
    expiresAt?: string;
    lastSeenAt?: string;
    userAgent?: string;
    ip?: string;
    isCurrent?: boolean;
  }>;
}

export interface RbacPasswordChangeResponse extends EnterpriseBaseResponse {
  revokedOtherSessions?: number;
}

export interface RbacRevokeSessionResponse extends EnterpriseBaseResponse {
  revokedSelf?: boolean;
}

export interface BackupScheduleInfo {
  enabled?: boolean;
  preset?: string;
  cron?: string;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  [key: string]: unknown;
}

export interface BackupSnapshotRecord {
  id: string;
  label?: string;
  createdAt?: string;
  sizeBytes?: number;
  checksum?: string;
  tenantId?: string;
  [key: string]: unknown;
}

export interface BackupsListResponse extends EnterpriseBaseResponse {
  schedule?: BackupScheduleInfo | null;
  snapshots?: BackupSnapshotRecord[];
}

export interface BackupVerifyResponse extends EnterpriseBaseResponse {
  valid?: boolean;
}

export interface BackupRestoreResponse extends EnterpriseBaseResponse {
  restoredSections: string[];
}

export interface AnomalyFindingRecord {
  id: string;
  title: string;
  summary: string;
  severity: string;
  agentId?: string;
  [key: string]: unknown;
}

export interface AnomaliesResponse extends EnterpriseBaseResponse {
  report?: {
    findings?: AnomalyFindingRecord[];
    score?: number;
    status?: string;
    generatedAt?: string;
    [key: string]: unknown;
  } | null;
}

export interface PlaybookSchedulerState {
  autoEvaluateEnabled: boolean;
  intervalSeconds: number;
  lastAutoEvaluatedAt: string | null;
}

export interface PlaybookExecutionRecord {
  id: string;
  playbookName: string;
  reason: string;
  status: string;
  dryRun?: boolean;
  timestamp?: string;
  [key: string]: unknown;
}

export interface PlaybooksListResponse extends EnterpriseBaseResponse {
  playbooks?: Array<Record<string, unknown>>;
  executions?: PlaybookExecutionRecord[];
  scheduler?: PlaybookSchedulerState;
}

export interface PlaybookRunResponse extends EnterpriseBaseResponse {
  execution: PlaybookExecutionRecord;
}

export interface PlaybookEvaluateResponse extends EnterpriseBaseResponse {
  triggeredCount?: number;
}

export interface PlaybookSchedulerResponse extends EnterpriseBaseResponse {
  scheduler?: PlaybookSchedulerState;
}

export interface FederationNodesResponse extends EnterpriseBaseResponse {
  nodes?: Array<Record<string, unknown>>;
}

export interface FederationProbeResponse extends EnterpriseBaseResponse {
  detail?: string;
}

export interface WebhooksListResponse extends EnterpriseBaseResponse {
  integrations?: Array<Record<string, unknown>>;
  deliveries?: Array<Record<string, unknown>>;
}

export interface WebhookTestResponse extends EnterpriseBaseResponse {
  delivery?: {
    status?: string;
    message?: string;
  };
}

export interface TimeseriesResponse extends EnterpriseBaseResponse {
  samples?: Array<Record<string, unknown>>;
}

export interface PipelineNodeItem {
  id: string;
  label: string;
  kind: 'trigger' | 'agent' | 'mcp' | 'skill' | 'router' | 'webhook';
  x: number;
  y: number;
  config: Record<string, string | number | boolean>;
}

export interface PipelineEdgeItem {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface PipelineRecordItem {
  id: string;
  name: string;
  description: string;
  nodes: PipelineNodeItem[];
  edges: PipelineEdgeItem[];
  updatedAt: string;
  lastRunAt: string | null;
  scheduleCron?: string;
  scheduleEnabled?: boolean;
  webhookToken?: string;
}

export type SwarmAgentKey = 'hermes' | 'openclaw' | 'zeroclaw' | 'picoclaw';

export interface SwarmMcpEnvelope {
  jsonrpc: '2.0';
  id: string;
  method: string;
  params: Record<string, unknown>;
  resultSummary: string;
}

export interface SwarmTurnCheckpoint {
  step: number;
  id: string;
  agentId: SwarmAgentKey;
  agentName: string;
  role: string;
  timestamp: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  memoryContext?: string;
  mcpEnvelope?: SwarmMcpEnvelope;
  durationMs: number;
}

export interface SwarmSessionRecord {
  id: string;
  prompt: string;
  blackboardContext: string;
  participants: SwarmAgentKey[];
  status: 'completed' | 'running' | 'failed';
  turns: SwarmTurnCheckpoint[];
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  totalDurationMs: number;
}

export interface SwarmSessionsResponse extends EnterpriseBaseResponse {
  sessions?: SwarmSessionRecord[];
}

export interface SwarmSessionMutationResponse extends EnterpriseBaseResponse {
  session?: SwarmSessionRecord;
}

export interface PipelineStepResult {
  step: number;
  nodeId: string;
  label: string;
  durationMs: number;
  outputSummary: string;
  status?: string;
}

export interface PipelinesListResponse extends EnterpriseBaseResponse {
  pipelines?: PipelineRecordItem[];
}

export interface PipelineSaveResponse extends EnterpriseBaseResponse {
  pipeline: PipelineRecordItem;
}

export interface PipelineRunResponse extends EnterpriseBaseResponse {
  steps?: PipelineStepResult[];
}

export interface DashboardWidgetConfig {
  id: string;
  type:
    | 'fleet-kpi'
    | 'metrics-chart'
    | 'anomaly-scoreboard'
    | 'playbooks-status'
    | 'federation-nodes'
    | 'audit-feed'
    | 'webhooks-status'
    | 'vault-health'
    | 'backups-status';
  title: string;
  span: 'third' | 'half' | 'full';
  visible: boolean;
}

export interface DashboardPresetDefinition {
  id: string;
  name: string;
  description: string;
  widgets: DashboardWidgetConfig[];
}

export interface DashboardLayoutResponse extends EnterpriseBaseResponse {
  activePresetId?: string;
  widgets?: DashboardWidgetConfig[];
  builtinPresets?: DashboardPresetDefinition[];
  customPresets?: DashboardPresetDefinition[];
}

export interface ComplianceReportResponse extends EnterpriseBaseResponse {
  report?: Record<string, unknown> | null;
}

export interface TelemetryThresholdsResponse extends EnterpriseBaseResponse {
  thresholds?: {
    cpuWarn?: number;
    cpuCrit?: number;
    memWarn?: number;
    memCrit?: number;
    autoThrottleEnabled?: boolean;
    autoSelfHealEnabled?: boolean;
    cpuThrottleCap?: number;
    ramThrottleLimitMb?: number;
    updatedAt?: string;
  };
}

export interface AlertSnoozeRule {
  findingId: string;
  agentId: string;
  reason: string;
  expiresAt: string;
}

export interface AlertPolicyConfig {
  snoozes: AlertSnoozeRule[];
  quietHours: {
    enabled: boolean;
    startUtc: string;
    endUtc: string;
  };
  escalation: {
    warnToCritMinutes: number;
    notifyOnCritical: boolean;
    autoPlaybookAfterMinutes: number;
  };
  updatedAt?: string;
}

export interface AlertPolicyResponse extends EnterpriseBaseResponse {
  policy?: AlertPolicyConfig;
}

export type FleetSharedField = 'everosUrl' | 'provider' | 'sandboxMode' | 'webhookAlerts' | 'timeoutSeconds';

export interface FleetSharedValues {
  everosUrl: string;
  provider: string;
  sandboxMode: boolean;
  webhookAlerts: boolean;
  timeoutSeconds: number;
}

export interface FleetDriftDiffItem {
  field: FleetSharedField;
  actual: string | boolean | number;
  expected: string | boolean | number;
  severity: 'critical' | 'warning';
}

export interface FleetDriftAgentEntry {
  agentId: string;
  inSync: boolean;
  driftCount: number;
  values: FleetSharedValues;
  diffs: FleetDriftDiffItem[];
}

export interface FleetConfigDriftResponse extends EnterpriseBaseResponse {
  checkedAt?: string;
  baseline?: FleetSharedValues;
  driftedAgentsCount?: number;
  totalDriftFields?: number;
  agents?: FleetDriftAgentEntry[];
}

export interface FleetBatchChangeItem {
  field: FleetSharedField;
  before: string | boolean | number;
  after: string | boolean | number;
}

export interface FleetBatchApplyResult {
  agentId: string;
  changed: boolean;
  applied: boolean;
  changes: FleetBatchChangeItem[];
}

export interface FleetBatchApplyResponse extends EnterpriseBaseResponse {
  dryRun?: boolean;
  appliedCount?: number;
  patch?: Partial<FleetSharedValues>;
  results?: FleetBatchApplyResult[];
  checkedAt?: string;
}

export function buildEnterpriseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...getApiAuthHeaders(),
    ...extra,
  };
}

async function apiJson<T = Record<string, unknown>>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(url, {
    ...init,
    headers: buildEnterpriseHeaders(init.headers as Record<string, string>),
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const vaultApi = {
  status: () => apiJson<VaultStatusInfo>('/api/vault/status'),
  init: (passphrase: string) =>
    apiJson<VaultListResponse>('/api/vault/init', { method: 'POST', body: JSON.stringify({ passphrase }) }),
  unlock: (passphrase: string) =>
    apiJson<VaultListResponse>('/api/vault/unlock', { method: 'POST', body: JSON.stringify({ passphrase }) }),
  lock: () => apiJson<VaultListResponse>('/api/vault/lock', { method: 'POST' }),
  list: (tenantId?: string) =>
    apiJson<VaultListResponse>(`/api/vault/secrets${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  save: (payload: {
    id?: string;
    name: string;
    value: string;
    category: string;
    description?: string;
    tenantId?: string;
  }) => apiJson<EnterpriseBaseResponse>('/api/vault/secrets', { method: 'POST', body: JSON.stringify(payload) }),
  reveal: (id: string) =>
    apiJson<VaultRevealResponse>(`/api/vault/secrets/${encodeURIComponent(id)}/reveal`, { method: 'POST' }),
  rotate: (id: string, opts?: { newValue?: string; dryRun?: boolean }) =>
    apiJson<VaultRotateResponse>(`/api/vault/secrets/${encodeURIComponent(id)}/rotate`, {
      method: 'POST',
      body: JSON.stringify(opts || {}),
    }),
  remove: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/vault/secrets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export const rbacApi = {
  status: () => apiJson<OperatorRbacStatus>('/api/rbac/status'),
  bootstrap: async (payload: { email: string; displayName?: string; password: string }) => {
    const res = await apiJson<RbacAuthResponse>('/api/rbac/bootstrap', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.token) setOperatorSessionToken(res.token);
    return res;
  },
  login: async (payload: { email?: string; password: string }) => {
    const res = await apiJson<RbacAuthResponse>('/api/rbac/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.token) setOperatorSessionToken(res.token);
    return res;
  },
  logout: async () => {
    const res = await apiJson<EnterpriseBaseResponse>('/api/rbac/logout', { method: 'POST' });
    setOperatorSessionToken('');
    return res;
  },
  operators: () => apiJson<RbacOperatorsResponse>('/api/rbac/operators'),
  listOperators: () => apiJson<RbacOperatorsResponse>('/api/rbac/operators'),
  createOperator: (payload: { email: string; displayName: string; password: string; role: string; tenantIds: string[] }) =>
    apiJson<EnterpriseBaseResponse>('/api/rbac/operators', { method: 'POST', body: JSON.stringify(payload) }),
  updateOperator: (id: string, patch: { role?: string; active?: boolean; tenantIds?: string[] }) =>
    apiJson<EnterpriseBaseResponse>(`/api/rbac/operators/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteOperator: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/rbac/operators/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createTenant: (payload: { name: string; slug: string; description?: string; allowedAgents?: string[] }) =>
    apiJson<EnterpriseBaseResponse>('/api/rbac/tenants', { method: 'POST', body: JSON.stringify(payload) }),
  updateTenant: (id: string, patch: { name?: string; description?: string; allowedAgents?: string[] }) =>
    apiJson<EnterpriseBaseResponse>(`/api/rbac/tenants/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  tenantAgents: (id: string) =>
    apiJson<EnterpriseBaseResponse & { allowedAgents?: string[] }>(`/api/rbac/tenants/${encodeURIComponent(id)}/agents`),
  switchTenant: (tenantId: string) =>
    apiJson<RbacTenantSwitchResponse>('/api/rbac/tenant', {
      method: 'POST',
      body: JSON.stringify({ tenantId }),
    }),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    apiJson<RbacPasswordChangeResponse>('/api/rbac/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  sessions: () => apiJson<RbacSessionsResponse>('/api/rbac/sessions'),
  revokeSession: (sessionId: string) =>
    apiJson<RbacRevokeSessionResponse>(`/api/rbac/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),
};

export const backupsApi = {
  list: (tenantId?: string) =>
    apiJson<BackupsListResponse>(`/api/backups${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  updateSchedule: (patch: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>('/api/backups/schedule', { method: 'PUT', body: JSON.stringify(patch) }),
  runNow: (label: string, tenantId?: string) =>
    apiJson<EnterpriseBaseResponse>('/api/backups/run', { method: 'POST', body: JSON.stringify({ label, tenantId }) }),
  verify: (id: string, tenantId?: string) =>
    apiJson<BackupVerifyResponse>(
      `/api/backups/${encodeURIComponent(id)}/verify${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`,
      { method: 'POST' }
    ),
  restore: (id: string, tenantId?: string) =>
    apiJson<BackupRestoreResponse>(
      `/api/backups/${encodeURIComponent(id)}/restore${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`,
      { method: 'POST' }
    ),
  remove: (id: string, tenantId?: string) =>
    apiJson<EnterpriseBaseResponse>(
      `/api/backups/${encodeURIComponent(id)}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`,
      { method: 'DELETE' }
    ),
};

export const complianceApi = {
  report: (framework = 'ALL', tenantId?: string) =>
    apiJson<ComplianceReportResponse>(
      `/api/compliance/report?framework=${encodeURIComponent(framework)}${
        tenantId && tenantId !== 'all' ? `&tenantId=${encodeURIComponent(tenantId)}` : ''
      }`
    ),
};

export const opsApi = {
  anomalies: () => apiJson<AnomaliesResponse>('/api/anomalies'),
  playbooks: (tenantId?: string) =>
    apiJson<PlaybooksListResponse>(
      `/api/playbooks${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  createPlaybook: (payload: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>('/api/playbooks', { method: 'POST', body: JSON.stringify(payload) }),
  updatePlaybook: (id: string, patch: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>(`/api/playbooks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deletePlaybook: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/playbooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runPlaybook: (id: string, opts?: { targetAgentId?: string; dryRun?: boolean; reason?: string }) =>
    apiJson<PlaybookRunResponse>(`/api/playbooks/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify(opts || {}),
    }),
  evaluatePlaybooks: () => apiJson<PlaybookEvaluateResponse>('/api/playbooks/evaluate', { method: 'POST' }),
  getPlaybookScheduler: () => apiJson<PlaybookSchedulerResponse>('/api/playbooks/scheduler'),
  setPlaybookScheduler: (autoEvaluateEnabled: boolean) =>
    apiJson<PlaybookSchedulerResponse>('/api/playbooks/scheduler', {
      method: 'PUT',
      body: JSON.stringify({ autoEvaluateEnabled }),
    }),
  federationNodes: (tenantId?: string) =>
    apiJson<FederationNodesResponse>(
      `/api/federation/nodes${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  createNode: (payload: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>('/api/federation/nodes', { method: 'POST', body: JSON.stringify(payload) }),
  updateNode: (id: string, patch: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>(`/api/federation/nodes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteNode: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/federation/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  probeNode: (id: string) =>
    apiJson<FederationProbeResponse>(`/api/federation/nodes/${encodeURIComponent(id)}/probe`, { method: 'POST' }),
  webhooks: (tenantId?: string) =>
    apiJson<WebhooksListResponse>(
      `/api/webhooks${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  createWebhook: (payload: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>('/api/webhooks', { method: 'POST', body: JSON.stringify(payload) }),
  updateWebhook: (id: string, patch: Record<string, unknown>) =>
    apiJson<EnterpriseBaseResponse>(`/api/webhooks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteWebhook: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWebhook: (id: string) =>
    apiJson<WebhookTestResponse>(`/api/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  timeseries: (range = '24h') =>
    apiJson<TimeseriesResponse>(`/api/metrics/timeseries?range=${encodeURIComponent(range)}`),
  pipelines: (tenantId?: string) =>
    apiJson<PipelinesListResponse>(
      `/api/pipelines${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  savePipeline: (payload: Record<string, unknown>) =>
    apiJson<PipelineSaveResponse>('/api/pipelines', { method: 'POST', body: JSON.stringify(payload) }),
  deletePipeline: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/pipelines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  dryRunPipeline: (id: string) =>
    apiJson<PipelineRunResponse>(`/api/pipelines/${encodeURIComponent(id)}/dry-run`, { method: 'POST' }),
  runPipeline: (id: string, inputText = '') =>
    apiJson<PipelineRunResponse>(`/api/pipelines/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({ inputText }),
    }),
  triggerPipelineWebhook: (id: string, payload: string, token?: string) =>
    apiJson<PipelineRunResponse>(
      `/api/pipelines/${encodeURIComponent(id)}/webhook${token ? `?token=${encodeURIComponent(token)}` : ''}`,
      {
        method: 'POST',
        headers: token ? { 'x-clawdock-webhook-token': token } : undefined,
        body: JSON.stringify({ payload, token }),
      }
    ),
  swarmSessions: (tenantId?: string) =>
    apiJson<SwarmSessionsResponse>(
      `/api/swarm/sessions${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  createSwarmSession: (payload: { prompt: string; participants?: SwarmAgentKey[]; tenantId?: string }) =>
    apiJson<SwarmSessionMutationResponse>('/api/swarm/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  replaySwarmSession: (id: string, fromStep = 0, handoffNote?: string) =>
    apiJson<SwarmSessionMutationResponse>(`/api/swarm/sessions/${encodeURIComponent(id)}/replay`, {
      method: 'POST',
      body: JSON.stringify({ fromStep, ...(handoffNote ? { handoffNote } : {}) }),
    }),
  deleteSwarmSession: (id: string) =>
    apiJson<EnterpriseBaseResponse>(`/api/swarm/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getDashboardLayout: (tenantId?: string) =>
    apiJson<DashboardLayoutResponse>(
      `/api/preferences/dashboard${tenantId && tenantId !== 'all' ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
  saveDashboardLayout: (payload: Record<string, unknown>, tenantId?: string) =>
    apiJson<EnterpriseBaseResponse>('/api/preferences/dashboard', {
      method: 'PUT',
      body: JSON.stringify(tenantId ? { ...payload, tenantId } : payload),
    }),
  getTelemetryThresholds: (tenantId?: string, agentId?: string) => {
    const qs = new URLSearchParams();
    if (tenantId && tenantId !== 'all') qs.set('tenantId', tenantId);
    if (agentId) qs.set('agentId', agentId);
    const q = qs.toString();
    return apiJson<TelemetryThresholdsResponse>(`/api/preferences/telemetry${q ? `?${q}` : ''}`);
  },
  saveTelemetryThresholds: (payload: {
    cpuWarn?: number;
    cpuCrit?: number;
    memWarn?: number;
    memCrit?: number;
    autoThrottleEnabled?: boolean;
    autoSelfHealEnabled?: boolean;
    cpuThrottleCap?: number;
    ramThrottleLimitMb?: number;
    tenantId?: string;
    agentId?: string;
  }) =>
    apiJson<TelemetryThresholdsResponse>('/api/preferences/telemetry', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getAlertPolicy: () => apiJson<AlertPolicyResponse>('/api/ops/alert-policy'),
  saveAlertPolicy: (policy: Partial<AlertPolicyConfig>) =>
    apiJson<AlertPolicyResponse>('/api/ops/alert-policy', {
      method: 'PUT',
      body: JSON.stringify(policy),
    }),
};

export const fleetApi = {
  configDrift: (payload?: { baseline?: Partial<FleetSharedValues>; configs?: Record<string, unknown> }) =>
    apiJson<FleetConfigDriftResponse>('/api/fleet/config-drift', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  batchApply: (payload: {
    targetAgents?: string[];
    patch: Partial<FleetSharedValues>;
    dryRun?: boolean;
  }) =>
    apiJson<FleetBatchApplyResponse>('/api/fleet/batch-apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export interface EverosMemoryMutationResponse extends EnterpriseBaseResponse {
  memory?: Record<string, unknown>;
}

export interface EverosRelationshipsMutationResponse extends EnterpriseBaseResponse {
  relationship?: Record<string, unknown>;
  relationships?: Array<Record<string, unknown>>;
}

export const everosGraphApi = {
  updateMemory: (
    id: string,
    patch: { title?: string; content?: string; type?: string; tags?: string[]; relevanceScore?: number }
  ) =>
    apiJson<EverosMemoryMutationResponse>(`/api/everos/memories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  linkRelationship: (payload: { memoryId: string; taskId: string; weight?: number; reason?: string }) =>
    apiJson<EverosRelationshipsMutationResponse>('/api/everos/relationships', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reinforceRelationships: (payload: { ids?: string[]; delta?: number }) =>
    apiJson<EverosRelationshipsMutationResponse>('/api/everos/relationships/reinforce', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteRelationship: (id: string) =>
    apiJson<EverosRelationshipsMutationResponse>(`/api/everos/relationships/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
