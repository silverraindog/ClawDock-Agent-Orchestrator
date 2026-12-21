import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  GatewayOnboardingStatus,
} from '../types';
import { computeConfigDiff } from './configDiff';
import { runConfigPreflight, SUPPORTED_AGENT_IDS } from './configPreflight';

export type HealthAlertSeverity = 'critical' | 'warning' | 'info';

export interface FleetHealthAlert {
  id: string;
  signature: string;
  severity: HealthAlertSeverity;
  category: 'runtime' | 'preflight' | 'gateway' | 'drift' | 'engine';
  title: string;
  description: string;
  agentId?: AgentId;
  targetTab: 'config' | 'agent-logs' | 'gateway' | 'docker' | 'fleet' | 'diagnostics';
  actionLabel: string;
}

export interface DeriveHealthAlertsInput {
  agents: AgentInfo[];
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  savedConfigs?: Partial<Record<AgentId, AgentFullConfig>>;
  gatewayStatus?: GatewayOnboardingStatus;
  isSimulatedMode?: boolean;
}

const SEVERITY_ORDER: Record<HealthAlertSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

export function deriveFleetHealthAlerts(
  input: DeriveHealthAlertsInput
): FleetHealthAlert[] {
  const alerts: FleetHealthAlert[] = [];
  const agentsById = new Map<AgentId, AgentInfo>();
  for (const agent of input.agents || []) {
    agentsById.set(agent.id, agent);
  }

  for (const agentId of SUPPORTED_AGENT_IDS) {
    const info = agentsById.get(agentId);
    const agentLabel = info?.name || agentId;

    if (info?.status === 'error') {
      alerts.push({
        id: `runtime-error-${agentId}`,
        signature: `runtime:${agentId}:error:${info.containerId || 'none'}`,
        severity: 'critical',
        category: 'runtime',
        title: `${agentLabel} container in error state`,
        description:
          'Container reported an error or repeated health check failure. Inspect logs before saving further changes.',
        agentId,
        targetTab: 'agent-logs',
        actionLabel: 'Inspect Logs',
      });
    } else if ((info?.status as string) === 'warning') {
      alerts.push({
        id: `runtime-warning-${agentId}`,
        signature: `runtime:${agentId}:warning:${info.containerId || 'none'}`,
        severity: 'warning',
        category: 'runtime',
        title: `${agentLabel} health probe degraded`,
        description:
          'Recent container log probes timed out or returned non-OK status. Verify container responsiveness.',
        agentId,
        targetTab: 'agent-logs',
        actionLabel: 'Check Logs',
      });
    }

    const currentCfg = input.configs?.[agentId];
    if (currentCfg) {
      const report = runConfigPreflight(agentId, currentCfg, { source: 'client' });
      if (report.blockers.length > 0) {
        const blockerIds = report.blockers.map((b) => b.id).sort().join(',');
        const first = report.blockers[0];
        alerts.push({
          id: `preflight-blocker-${agentId}`,
          signature: `preflight-blocker:${agentId}:${blockerIds}`,
          severity: 'critical',
          category: 'preflight',
          title: `${agentLabel} has ${report.blockers.length} pre-flight blocker${report.blockers.length === 1 ? '' : 's'}`,
          description: `${first.label}: ${first.message}`,
          agentId,
          targetTab: 'config',
          actionLabel: 'Fix Config',
        });
      } else if (report.warnings.length > 0) {
        const warningIds = report.warnings.map((w) => w.id).sort().join(',');
        const first = report.warnings[0];
        alerts.push({
          id: `preflight-warning-${agentId}`,
          signature: `preflight-warning:${agentId}:${warningIds}`,
          severity: 'warning',
          category: 'preflight',
          title: `${agentLabel} has ${report.warnings.length} configuration warning${report.warnings.length === 1 ? '' : 's'}`,
          description: `${first.label}: ${first.message}`,
          agentId,
          targetTab: 'config',
          actionLabel: 'Review Config',
        });
      }

      const savedCfg = input.savedConfigs?.[agentId];
      if (savedCfg) {
        const diff = computeConfigDiff(savedCfg, currentCfg);
        if (diff.length > 0) {
          const pathsKey = diff
            .slice(0, 6)
            .map((d) => d.path)
            .join(',');
          alerts.push({
            id: `drift-${agentId}`,
            signature: `drift:${agentId}:${diff.length}:${pathsKey}`,
            severity: 'info',
            category: 'drift',
            title: `${agentLabel} has ${diff.length} unsaved edit${diff.length === 1 ? '' : 's'}`,
            description: `Modified paths include ${diff
              .slice(0, 3)
              .map((d) => d.path)
              .join(', ')}. Review and save to sync disk.`,
            agentId,
            targetTab: 'config',
            actionLabel: 'Review & Save',
          });
        }
      }
    }
  }

  const gw = input.gatewayStatus;
  if (gw?.checked && (gw.clobbered || gw.validationFailed || gw.needsSetup)) {
    alerts.push({
      id: 'openclaw-gateway-alert',
      signature: `gateway:${gw.clobbered ? 'clobbered' : 'needs-setup'}:${gw.mode || 'missing'}`,
      severity: gw.clobbered ? 'critical' : 'warning',
      category: 'gateway',
      title: gw.clobbered
        ? 'OpenClaw gateway configuration clobbered'
        : 'OpenClaw gateway mode needs initialization',
      description:
        gw.error ||
        gw.message ||
        'gateway.mode is missing or invalid. Re-onboard gateway before restarting OpenClaw.',
      agentId: 'openclaw',
      targetTab: 'gateway',
      actionLabel: 'Open Gateway',
    });
  }

  if (input.isSimulatedMode) {
    alerts.push({
      id: 'engine-simulated-mode',
      signature: 'engine:simulated-docker',
      severity: 'info',
      category: 'engine',
      title: 'Running in simulated Docker mode',
      description:
        'Docker socket is unavailable in this environment; container actions and log tails use local fallback state.',
      targetTab: 'docker',
      actionLabel: 'Docker Status',
    });
  }

  return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
