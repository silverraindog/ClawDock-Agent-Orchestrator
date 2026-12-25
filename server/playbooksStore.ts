/**
 * Automated incident playbook engine with auto-remediation triggers, cooldowns,
 * dry-run mode, and full execution history persisted to data/clawdock/playbooks.json.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';
import type { FleetAnomalyReport } from './anomalyDetector';

export type PlaybookTriggerType =
  | 'agent_down'
  | 'error_spike'
  | 'high_latency'
  | 'anomaly_score'
  | 'manual';

export type PlaybookActionType =
  | 'restart_agent'
  | 'capture_snapshot'
  | 'send_webhook'
  | 'rotate_logs'
  | 'record_incident';

export interface IncidentPlaybook {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  dryRun: boolean;
  targetAgentId: string; // 'all' or specific agentId
  tenantId?: string;
  trigger: {
    type: PlaybookTriggerType;
    threshold: number;
  };
  actions: PlaybookActionType[];
  cooldownMinutes: number;
  lastTriggeredAt: string | null;
  executionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlaybookExecutionRecord {
  id: string;
  playbookId: string;
  playbookName: string;
  targetAgentId: string;
  tenantId?: string;
  triggerType: PlaybookTriggerType;
  dryRun: boolean;
  status: 'success' | 'partial' | 'skipped' | 'error';
  reason: string;
  steps: Array<{ action: PlaybookActionType; status: 'ok' | 'simulated' | 'error'; detail: string }>;
  executedAt: string;
}

interface PlaybooksDiskData {
  schemaVersion: 1;
  autoEvaluateEnabled?: boolean;
  lastAutoEvaluatedAt?: string | null;
  playbooks: IncidentPlaybook[];
  executions: PlaybookExecutionRecord[];
}

const FILE_NAME = 'playbooks.json';

function defaultPlaybooks(): IncidentPlaybook[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'pb-auto-restart-down',
      name: 'Auto-Recover Down Agent',
      description: 'Restarts degraded or errored agent containers, captures a backup snapshot, and sends an escalation webhook.',
      enabled: true,
      dryRun: true,
      targetAgentId: 'all',
      trigger: { type: 'agent_down', threshold: 1 },
      actions: ['capture_snapshot', 'restart_agent', 'send_webhook'],
      cooldownMinutes: 15,
      lastTriggeredAt: null,
      executionCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb-error-spike-snapshot',
      name: 'Error Burst Snapshot & Alert',
      description: 'Captures a forensic backup and notifies on-call channels when log error count exceeds the threshold.',
      enabled: true,
      dryRun: false,
      targetAgentId: 'all',
      trigger: { type: 'error_spike', threshold: 3 },
      actions: ['capture_snapshot', 'record_incident', 'send_webhook'],
      cooldownMinutes: 30,
      lastTriggeredAt: null,
      executionCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb-high-latency-fallback',
      name: 'High Latency Remediation',
      description: 'Triggers when EWMA latency climbs above 220ms, recording incident context and alerting operators.',
      enabled: true,
      dryRun: true,
      targetAgentId: 'all',
      trigger: { type: 'high_latency', threshold: 220 },
      actions: ['record_incident', 'send_webhook'],
      cooldownMinutes: 20,
      lastTriggeredAt: null,
      executionCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export interface PlaybookExecutors {
  restartAgent: (agentId: string) => Promise<{ ok: boolean; detail: string }>;
  captureSnapshot: (label: string) => Promise<{ ok: boolean; detail: string }>;
  sendWebhook: (alert: {
    event: string;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    summary: string;
    target?: string;
  }) => Promise<{ ok: boolean; detail: string }>;
  rotateLogs: (agentId: string) => Promise<{ ok: boolean; detail: string }>;
}

export function createPlaybooksStore(customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const filePath = path.resolve(dataDir, FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Playbooks store path escaped target directory');
  }

  const readDisk = (): PlaybooksDiskData => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.playbooks)) {
          return {
            schemaVersion: 1,
            autoEvaluateEnabled: parsed.autoEvaluateEnabled !== false,
            lastAutoEvaluatedAt: parsed.lastAutoEvaluatedAt || null,
            playbooks: parsed.playbooks,
            executions: Array.isArray(parsed.executions) ? parsed.executions : [],
          };
        }
      }
    } catch {}
    return {
      schemaVersion: 1,
      autoEvaluateEnabled: true,
      lastAutoEvaluatedAt: null,
      playbooks: defaultPlaybooks(),
      executions: [],
    };
  };

  const writeDisk = (data: PlaybooksDiskData) => {
    fs.mkdirSync(dataDir, { recursive: true });
    data.executions = data.executions.slice(0, 120);
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  };

  const list = (tenantId?: string) => {
    const disk = readDisk();
    const filter = String(tenantId || '').trim().toLowerCase();
    if (!filter || filter === 'all') return disk;
    return {
      ...disk,
      playbooks: disk.playbooks.filter((p) => String(p.tenantId || 'default').toLowerCase() === filter),
      executions: disk.executions.filter((e) => String(e.tenantId || 'default').toLowerCase() === filter),
    };
  };

  const getSchedulerConfig = () => {
    const disk = readDisk();
    return {
      autoEvaluateEnabled: disk.autoEvaluateEnabled !== false,
      intervalSeconds: 30,
      lastAutoEvaluatedAt: disk.lastAutoEvaluatedAt || null,
    };
  };

  const setAutoEvaluate = (enabled: boolean) => {
    const disk = readDisk();
    disk.autoEvaluateEnabled = Boolean(enabled);
    writeDisk(disk);
    return getSchedulerConfig();
  };

  const create = (input: Partial<IncidentPlaybook>) => {
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name) return { ok: false as const, error: 'Playbook name is required.' };
    const triggerType: PlaybookTriggerType = ['agent_down', 'error_spike', 'high_latency', 'anomaly_score', 'manual'].includes(
      String(input.trigger?.type)
    )
      ? (input.trigger!.type as PlaybookTriggerType)
      : 'manual';
    const validActions: PlaybookActionType[] = ['restart_agent', 'capture_snapshot', 'send_webhook', 'rotate_logs', 'record_incident'];
    const actions: PlaybookActionType[] = Array.isArray(input.actions)
      ? input.actions.filter((a): a is PlaybookActionType => validActions.includes(a as PlaybookActionType))
      : ['record_incident'];
    if (actions.length === 0) return { ok: false as const, error: 'Select at least one remediation action.' };
    const now = new Date().toISOString();
    const pb: IncidentPlaybook = {
      id: `pb_${crypto.randomBytes(5).toString('hex')}`,
      name,
      description: String(input.description || '').trim().slice(0, 260),
      enabled: input.enabled !== false,
      dryRun: input.dryRun !== false,
      targetAgentId: String(input.targetAgentId || 'all').trim() || 'all',
      tenantId: String(input.tenantId || 'default').trim().toLowerCase().slice(0, 64) || 'default',
      trigger: {
        type: triggerType,
        threshold: Math.max(0, Number(input.trigger?.threshold) || 1),
      },
      actions,
      cooldownMinutes: Math.min(Math.max(Number(input.cooldownMinutes) || 15, 1), 1440),
      lastTriggeredAt: null,
      executionCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const disk = readDisk();
    disk.playbooks.unshift(pb);
    writeDisk(disk);
    return { ok: true as const, playbook: pb };
  };

  const update = (id: string, patch: Partial<IncidentPlaybook>) => {
    const disk = readDisk();
    const pb = disk.playbooks.find((p) => p.id === id);
    if (!pb) return { ok: false as const, error: 'Playbook not found.' };
    if (typeof patch.name === 'string' && patch.name.trim()) pb.name = patch.name.trim().slice(0, 80);
    if (typeof patch.description === 'string') pb.description = patch.description.trim().slice(0, 260);
    if (typeof patch.enabled === 'boolean') pb.enabled = patch.enabled;
    if (typeof patch.dryRun === 'boolean') pb.dryRun = patch.dryRun;
    if (typeof patch.targetAgentId === 'string' && patch.targetAgentId.trim()) pb.targetAgentId = patch.targetAgentId.trim();
    if (patch.cooldownMinutes !== undefined) {
      pb.cooldownMinutes = Math.min(Math.max(Number(patch.cooldownMinutes) || 15, 1), 1440);
    }
    if (patch.trigger) {
      pb.trigger = {
        type: ['agent_down', 'error_spike', 'high_latency', 'anomaly_score', 'manual'].includes(patch.trigger.type)
          ? patch.trigger.type
          : pb.trigger.type,
        threshold: Math.max(0, Number(patch.trigger.threshold) || pb.trigger.threshold),
      };
    }
    if (Array.isArray(patch.actions) && patch.actions.length > 0) {
      const validActions: PlaybookActionType[] = ['restart_agent', 'capture_snapshot', 'send_webhook', 'rotate_logs', 'record_incident'];
      pb.actions = patch.actions.filter((a): a is PlaybookActionType => validActions.includes(a));
    }
    pb.updatedAt = new Date().toISOString();
    writeDisk(disk);
    return { ok: true as const, playbook: pb };
  };

  const remove = (id: string): boolean => {
    const disk = readDisk();
    const before = disk.playbooks.length;
    disk.playbooks = disk.playbooks.filter((p) => p.id !== id);
    if (disk.playbooks.length === before) return false;
    writeDisk(disk);
    return true;
  };

  const executePlaybook = async (
    id: string,
    executors: PlaybookExecutors,
    context: { targetAgentId?: string; reason?: string; forceDryRun?: boolean; enforceCooldown?: boolean } = {}
  ) => {
    const disk = readDisk();
    const pb = disk.playbooks.find((p) => p.id === id);
    if (!pb) return { ok: false as const, error: 'Playbook not found.' };

    const dryRun = context.forceDryRun !== undefined ? context.forceDryRun : pb.dryRun;
    const targetAgentId = context.targetAgentId || (pb.targetAgentId === 'all' ? 'hermes-agent' : pb.targetAgentId);

    if (!dryRun && context.enforceCooldown && pb.lastTriggeredAt) {
      const elapsedMin = (Date.now() - Date.parse(pb.lastTriggeredAt)) / 60000;
      if (Number.isFinite(elapsedMin) && elapsedMin < pb.cooldownMinutes) {
        const remainingMin = Math.ceil(pb.cooldownMinutes - elapsedMin);
        const skippedRecord: PlaybookExecutionRecord = {
          id: `run_${crypto.randomBytes(4).toString('hex')}`,
          playbookId: pb.id,
          playbookName: pb.name,
          targetAgentId,
          tenantId: pb.tenantId || 'default',
          triggerType: pb.trigger.type,
          dryRun: false,
          status: 'skipped',
          reason: `Cooldown guardrail active (${remainingMin}m remaining of ${pb.cooldownMinutes}m window)`,
          steps: [],
          executedAt: new Date().toISOString(),
        };
        disk.executions.unshift(skippedRecord);
        writeDisk(disk);
        return { ok: true as const, execution: skippedRecord };
      }
    }

    const steps: PlaybookExecutionRecord['steps'] = [];

    for (const action of pb.actions) {
      if (dryRun) {
        steps.push({ action, status: 'simulated', detail: `Dry-run: would execute ${action} on ${targetAgentId}` });
        continue;
      }
      try {
        if (action === 'restart_agent') {
          const r = await executors.restartAgent(targetAgentId);
          steps.push({ action, status: r.ok ? 'ok' : 'error', detail: r.detail });
        } else if (action === 'capture_snapshot') {
          const r = await executors.captureSnapshot(`Playbook: ${pb.name}`);
          steps.push({ action, status: r.ok ? 'ok' : 'error', detail: r.detail });
        } else if (action === 'send_webhook') {
          const r = await executors.sendWebhook({
            event: 'playbook.executed',
            severity: 'warning',
            title: `Playbook executed: ${pb.name}`,
            summary: context.reason || `Triggered remediation on ${targetAgentId}`,
            target: targetAgentId,
          });
          steps.push({ action, status: r.ok ? 'ok' : 'error', detail: r.detail });
        } else if (action === 'rotate_logs') {
          const r = await executors.rotateLogs(targetAgentId);
          steps.push({ action, status: r.ok ? 'ok' : 'error', detail: r.detail });
        } else {
          steps.push({ action, status: 'ok', detail: `Recorded incident note for ${targetAgentId}` });
        }
      } catch (err: any) {
        steps.push({ action, status: 'error', detail: String(err?.message || 'Action failed') });
      }
    }

    const errors = steps.filter((s) => s.status === 'error').length;
    const status: PlaybookExecutionRecord['status'] =
      errors === 0 ? 'success' : errors < steps.length ? 'partial' : 'error';
    const record: PlaybookExecutionRecord = {
      id: `run_${crypto.randomBytes(4).toString('hex')}`,
      playbookId: pb.id,
      playbookName: pb.name,
      targetAgentId,
      tenantId: pb.tenantId || 'default',
      triggerType: pb.trigger.type,
      dryRun,
      status,
      reason: context.reason || 'Manual operator execution',
      steps,
      executedAt: new Date().toISOString(),
    };

    if (!dryRun && status !== 'error') {
      pb.lastTriggeredAt = record.executedAt;
    }
    pb.executionCount += 1;
    pb.updatedAt = record.executedAt;
    disk.executions.unshift(record);
    writeDisk(disk);
    return { ok: true as const, execution: record };
  };

  const evaluateAll = async (report: FleetAnomalyReport, executors: PlaybookExecutors) => {
    const disk = readDisk();
    const triggered: PlaybookExecutionRecord[] = [];
    const nowMs = Date.now();

    for (const pb of disk.playbooks) {
      if (!pb.enabled || pb.trigger.type === 'manual') continue;
      if (pb.lastTriggeredAt) {
        const elapsedMin = (nowMs - Date.parse(pb.lastTriggeredAt)) / 60000;
        if (elapsedMin < pb.cooldownMinutes) continue;
      }

      const candidates = report.agents.filter((a) => pb.targetAgentId === 'all' || a.agentId === pb.targetAgentId);
      let match: { agentId: string; reason: string } | null = null;
      for (const ag of candidates) {
        if (pb.trigger.type === 'agent_down' && (ag.status === 'error' || ag.status === 'warning' || ag.status === 'crashed')) {
          match = { agentId: ag.agentId, reason: `Agent ${ag.agentId} status is ${ag.status}` };
          break;
        }
        if (pb.trigger.type === 'error_spike' && ag.errorCount >= pb.trigger.threshold) {
          match = { agentId: ag.agentId, reason: `${ag.errorCount} log errors (threshold ${pb.trigger.threshold})` };
          break;
        }
        if (pb.trigger.type === 'high_latency' && ag.avgLatencyMs >= pb.trigger.threshold) {
          match = { agentId: ag.agentId, reason: `Latency ${ag.avgLatencyMs}ms (threshold ${pb.trigger.threshold}ms)` };
          break;
        }
        if (pb.trigger.type === 'anomaly_score' && ag.score >= pb.trigger.threshold) {
          match = { agentId: ag.agentId, reason: `Anomaly score ${ag.score} (threshold ${pb.trigger.threshold})` };
          break;
        }
      }

      if (match) {
        const res = await executePlaybook(pb.id, executors, {
          targetAgentId: match.agentId,
          reason: match.reason,
        });
        if (res.ok) triggered.push(res.execution);
      }
    }

    const updatedDisk = readDisk();
    updatedDisk.lastAutoEvaluatedAt = new Date().toISOString();
    writeDisk(updatedDisk);

    return { triggeredCount: triggered.length, executions: triggered, evaluatedAt: updatedDisk.lastAutoEvaluatedAt };
  };

  return {
    list,
    getSchedulerConfig,
    setAutoEvaluate,
    create,
    update,
    remove,
    executePlaybook,
    evaluateAll,
  };
}
