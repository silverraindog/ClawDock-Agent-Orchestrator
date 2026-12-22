/**
 * Persisted custom dashboard widget layout builder & presets store.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';

export type DashboardWidgetType =
  | 'fleet-kpi'
  | 'metrics-chart'
  | 'anomaly-scoreboard'
  | 'playbooks-status'
  | 'federation-nodes'
  | 'audit-feed'
  | 'webhooks-status'
  | 'vault-health'
  | 'backups-status';

export interface DashboardWidgetItem {
  id: string;
  type: DashboardWidgetType;
  title: string;
  span: 'third' | 'half' | 'full';
  visible: boolean;
}

export interface DashboardPreset {
  id: string;
  name: string;
  description: string;
  widgets: DashboardWidgetItem[];
}

export interface DashboardLayoutState {
  activePresetId: string;
  widgets: DashboardWidgetItem[];
  customPresets: DashboardPreset[];
  updatedAt: string;
}

const FILE_NAME = 'dashboard-layout.json';

export const BUILTIN_DASHBOARD_PRESETS: DashboardPreset[] = [
  {
    id: 'executive',
    name: 'Executive Overview',
    description: 'High-level fleet health, historical trends, and compliance posture.',
    widgets: [
      { id: 'w-kpi', type: 'fleet-kpi', title: 'Fleet Health Summary', span: 'full', visible: true },
      { id: 'w-metrics', type: 'metrics-chart', title: 'Historical Metrics Trend', span: 'half', visible: true },
      { id: 'w-anom', type: 'anomaly-scoreboard', title: 'Anomaly Scoreboard', span: 'half', visible: true },
      { id: 'w-fed', type: 'federation-nodes', title: 'Cluster & Node Federation', span: 'half', visible: true },
      { id: 'w-vault', type: 'vault-health', title: 'Secrets Vault & RBAC', span: 'half', visible: true },
    ],
  },
  {
    id: 'sre',
    name: 'SRE Incident Room',
    description: 'Real-time anomalies, auto-remediation playbooks, webhooks, and metrics.',
    widgets: [
      { id: 'w-anom', type: 'anomaly-scoreboard', title: 'Anomaly Scoreboard', span: 'half', visible: true },
      { id: 'w-pb', type: 'playbooks-status', title: 'Active Playbooks', span: 'half', visible: true },
      { id: 'w-metrics', type: 'metrics-chart', title: 'Latency & Error Trends', span: 'full', visible: true },
      { id: 'w-wh', type: 'webhooks-status', title: 'Alerting Webhooks', span: 'half', visible: true },
      { id: 'w-audit', type: 'audit-feed', title: 'Recent Operations Audit', span: 'half', visible: true },
    ],
  },
  {
    id: 'security',
    name: 'Security & Compliance',
    description: 'Vault posture, backup schedule integrity, and immutable audit stream.',
    widgets: [
      { id: 'w-vault', type: 'vault-health', title: 'Secrets Vault & RBAC', span: 'third', visible: true },
      { id: 'w-bkp', type: 'backups-status', title: 'Backup Scheduler', span: 'third', visible: true },
      { id: 'w-wh', type: 'webhooks-status', title: 'Escalation Webhooks', span: 'third', visible: true },
      { id: 'w-audit', type: 'audit-feed', title: 'Redacted Audit Trail', span: 'full', visible: true },
    ],
  },
  {
    id: 'minimal',
    name: 'Minimal Compact',
    description: 'Lean KPI bar and core time-series telemetry only.',
    widgets: [
      { id: 'w-kpi', type: 'fleet-kpi', title: 'Fleet Health Summary', span: 'full', visible: true },
      { id: 'w-metrics', type: 'metrics-chart', title: 'Historical Metrics Trend', span: 'full', visible: true },
    ],
  },
];

export function createDashboardLayoutStore(customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Dashboard layout path escaped target directory');
  }

  const readRaw = (): DashboardLayoutState & { layoutsByTenant?: Record<string, DashboardLayoutState> } => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.widgets)) {
          return {
            activePresetId: String(parsed.activePresetId || 'executive'),
            widgets: parsed.widgets,
            customPresets: Array.isArray(parsed.customPresets) ? parsed.customPresets : [],
            updatedAt: String(parsed.updatedAt || new Date().toISOString()),
            layoutsByTenant: parsed.layoutsByTenant && typeof parsed.layoutsByTenant === 'object' ? parsed.layoutsByTenant : {},
          };
        }
      }
    } catch {}
    return {
      activePresetId: 'executive',
      widgets: BUILTIN_DASHBOARD_PRESETS[0].widgets,
      customPresets: [],
      updatedAt: new Date().toISOString(),
      layoutsByTenant: {},
    };
  };

  const normalizeTenant = (tenantId?: string) => {
    const clean = String(tenantId || 'default').trim().toLowerCase();
    return clean && clean !== 'all' ? clean : 'default';
  };

  const read = (tenantId?: string): DashboardLayoutState => {
    const raw = readRaw();
    const tid = normalizeTenant(tenantId);
    if (tid !== 'default' && raw.layoutsByTenant?.[tid]) {
      return raw.layoutsByTenant[tid];
    }
    return {
      activePresetId: raw.activePresetId,
      widgets: raw.widgets,
      customPresets: raw.customPresets,
      updatedAt: raw.updatedAt,
    };
  };

  const save = (state: Partial<DashboardLayoutState>, tenantId?: string): DashboardLayoutState => {
    const raw = readRaw();
    const tid = normalizeTenant(tenantId);
    const current = read(tid);
    const next: DashboardLayoutState = {
      activePresetId: String(state.activePresetId || current.activePresetId),
      widgets: Array.isArray(state.widgets) ? state.widgets.slice(0, 20) : current.widgets,
      customPresets: Array.isArray(state.customPresets) ? state.customPresets.slice(0, 12) : current.customPresets,
      updatedAt: new Date().toISOString(),
    };
    const layoutsByTenant: Record<string, DashboardLayoutState> = { ...(raw.layoutsByTenant || {}) };
    layoutsByTenant[tid] = next;
    const diskPayload =
      tid === 'default'
        ? { ...next, layoutsByTenant }
        : {
            activePresetId: raw.activePresetId,
            widgets: raw.widgets,
            customPresets: raw.customPresets,
            updatedAt: raw.updatedAt,
            layoutsByTenant,
          };
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(diskPayload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return next;
  };

  return {
    get: (tenantId?: string) => ({
      ...read(tenantId),
      tenantId: normalizeTenant(tenantId),
      builtinPresets: BUILTIN_DASHBOARD_PRESETS,
    }),
    save,
  };
}
