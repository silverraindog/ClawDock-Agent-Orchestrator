import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Download,
  Globe,
  Network,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Webhook,
  Zap,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { opsApi, type AlertPolicyConfig } from '../utils/api/enterprise';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';

type OpsSubTab = 'anomalies' | 'playbooks' | 'federation' | 'webhooks' | 'metrics';

interface OperationsTabProps {
  activeTenantId?: string;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  isReadOnly?: boolean;
}

export const OperationsTab: React.FC<OperationsTabProps> = ({ activeTenantId, onAddToast, isReadOnly = false }) => {
  const [subTab, setSubTab] = useState<OpsSubTab>('anomalies');
  const [loading, setLoading] = useState(false);
  const [showAllTenants, setShowAllTenants] = useState(false);

  // Anomalies
  const [anomalyReport, setAnomalyReport] = useState<any>(null);
  const [remediatingFindingId, setRemediatingFindingId] = useState<string | null>(null);

  // Playbooks
  const [playbooks, setPlaybooks] = useState<any[]>([]);
  const [executions, setExecutions] = useState<any[]>([]);
  const [scheduler, setScheduler] = useState<{ autoEvaluateEnabled: boolean; intervalSeconds: number; lastAutoEvaluatedAt: string | null }>({
    autoEvaluateEnabled: true,
    intervalSeconds: 30,
    lastAutoEvaluatedAt: null,
  });
  const [newPbName, setNewPbName] = useState('');
  const [newPbTrigger, setNewPbTrigger] = useState('error_spike');
  const [newPbThreshold, setNewPbThreshold] = useState(3);
  const [newPbDryRun, setNewPbDryRun] = useState(true);

  // Federation
  const [nodes, setNodes] = useState<any[]>([]);
  const [newNodeName, setNewNodeName] = useState('');
  const [newNodeKind, setNewNodeKind] = useState<'kubernetes' | 'ssh'>('kubernetes');
  const [newNodeEndpoint, setNewNodeEndpoint] = useState('');
  const [newNodeRegion, setNewNodeRegion] = useState('us-east-1');
  const [newNodeSecretRef, setNewNodeSecretRef] = useState('');

  // Webhooks
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [newWhName, setNewWhName] = useState('');
  const [newWhProvider, setNewWhProvider] = useState<'slack' | 'pagerduty' | 'discord' | 'generic'>('slack');
  const [newWhUrl, setNewWhUrl] = useState('');
  const [newWhSeverity, setNewWhSeverity] = useState<'info' | 'warning' | 'critical'>('warning');
  const [newWhSecretRef, setNewWhSecretRef] = useState('');

  // Watchdog & Telemetry Thresholds
  const [watchdogPolicy, setWatchdogPolicy] = useState({
    cpuWarn: 65,
    cpuCrit: 85,
    memWarn: 65,
    memCrit: 85,
    autoThrottleEnabled: false,
    autoSelfHealEnabled: false,
    cpuThrottleCap: 75,
    ramThrottleLimitMb: 1024,
  });
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Alert Snooze, Quiet Hours & Escalation Policy
  const [alertPolicy, setAlertPolicy] = useState<AlertPolicyConfig>({
    snoozes: [],
    quietHours: { enabled: false, startUtc: '22:00', endUtc: '06:00' },
    escalation: { warnToCritMinutes: 30, notifyOnCritical: true, autoPlaybookAfterMinutes: 15 },
  });
  const [savingAlertPolicy, setSavingAlertPolicy] = useState(false);

  // Metrics
  const [metricsRange, setMetricsRange] = useState<'15m' | '1h' | '6h' | '24h' | '7d'>('24h');
  const [metricsData, setMetricsData] = useState<any>(null);

  const effectiveTenantId = showAllTenants ? 'all' : (activeTenantId || 'default');

  const loadAll = async (range = metricsRange, tenantScope = effectiveTenantId) => {
    setLoading(true);
    try {
      const [anom, pb, fed, wh, ts, thresh, alPol] = await Promise.all([
        opsApi.anomalies(),
        opsApi.playbooks(tenantScope),
        opsApi.federationNodes(tenantScope),
        opsApi.webhooks(tenantScope),
        opsApi.timeseries(range),
        opsApi.getTelemetryThresholds(tenantScope).catch(() => ({ thresholds: undefined })),
        opsApi.getAlertPolicy().catch(() => ({ policy: undefined })),
      ]);
      setAnomalyReport(anom.report || null);
      setPlaybooks(pb.playbooks || []);
      setExecutions(pb.executions || []);
      if (pb.scheduler) setScheduler(pb.scheduler);
      setNodes(fed.nodes || []);
      setWebhooks(wh.integrations || []);
      setDeliveries(wh.deliveries || []);
      setMetricsData(ts);
      if (alPol?.policy) {
        setAlertPolicy(alPol.policy);
      }
      if (thresh?.thresholds) {
        setWatchdogPolicy((prev) => ({
          ...prev,
          cpuWarn: Number(thresh.thresholds?.cpuWarn ?? prev.cpuWarn),
          cpuCrit: Number(thresh.thresholds?.cpuCrit ?? prev.cpuCrit),
          memWarn: Number(thresh.thresholds?.memWarn ?? prev.memWarn),
          memCrit: Number(thresh.thresholds?.memCrit ?? prev.memCrit),
          autoThrottleEnabled: Boolean(thresh.thresholds?.autoThrottleEnabled),
          autoSelfHealEnabled: Boolean(thresh.thresholds?.autoSelfHealEnabled),
          cpuThrottleCap: Number(thresh.thresholds?.cpuThrottleCap ?? prev.cpuThrottleCap),
          ramThrottleLimitMb: Number(thresh.thresholds?.ramThrottleLimitMb ?? prev.ramThrottleLimitMb),
        }));
      }
    } catch (err: any) {
      onAddToast?.('error', 'Operations Load Failed', err?.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSaveWatchdogPolicy = async () => {
    setSavingPolicy(true);
    try {
      const res = await opsApi.saveTelemetryThresholds({
        ...watchdogPolicy,
        tenantId: activeTenantId || 'default',
      });
      if (res?.thresholds) {
        setWatchdogPolicy((prev) => ({ ...prev, ...res.thresholds }));
      }
      onAddToast?.(
        'success',
        'Watchdog Policy Saved',
        `Auto-Throttle: ${watchdogPolicy.autoThrottleEnabled ? 'ON' : 'OFF'} · Self-Heal: ${watchdogPolicy.autoSelfHealEnabled ? 'ON' : 'OFF'}`
      );
    } catch (err: unknown) {
      onAddToast?.(
        'error',
        'Policy Save Failed',
        err instanceof Error ? err.message : 'Unable to save watchdog policy.'
      );
    } finally {
      setSavingPolicy(false);
    }
  };

  const persistAlertPolicy = async (next: AlertPolicyConfig, toastTitle: string, toastDesc: string) => {
    setSavingAlertPolicy(true);
    try {
      const res = await opsApi.saveAlertPolicy(next);
      if (res.policy) setAlertPolicy(res.policy);
      onAddToast?.('success', toastTitle, toastDesc);
    } catch (err: unknown) {
      onAddToast?.(
        'error',
        'Alert Policy Error',
        err instanceof Error ? err.message : 'Unable to save alert policy.'
      );
    } finally {
      setSavingAlertPolicy(false);
    }
  };

  const handleSnoozeFinding = async (findingId: string, agentId: string, minutes: number) => {
    const expiresAt = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    const filtered = alertPolicy.snoozes.filter((s) => s.findingId !== findingId);
    const next: AlertPolicyConfig = {
      ...alertPolicy,
      snoozes: [...filtered, { findingId, agentId, reason: `Snoozed for ${minutes}m`, expiresAt }],
    };
    await persistAlertPolicy(next, 'Alert Snoozed', `Muted ${findingId} for ${minutes} minute(s).`);
  };

  const handleClearSnooze = async (findingId: string) => {
    const next: AlertPolicyConfig = {
      ...alertPolicy,
      snoozes: alertPolicy.snoozes.filter((s) => s.findingId !== findingId),
    };
    await persistAlertPolicy(next, 'Snooze Cleared', `Re-enabled alerts for ${findingId}.`);
  };

  useEffect(() => {
    void loadAll(metricsRange, effectiveTenantId);
  }, [metricsRange, effectiveTenantId]);

  const handleCreatePlaybook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPbName.trim()) return;
    try {
      await opsApi.createPlaybook({
        name: newPbName.trim(),
        trigger: { type: newPbTrigger, threshold: Number(newPbThreshold) || 1 },
        actions: ['capture_snapshot', 'record_incident', 'send_webhook'],
        dryRun: newPbDryRun,
        tenantId: activeTenantId || 'default',
      });
      setNewPbName('');
      onAddToast?.('success', 'Playbook Created', 'Incident remediation rule registered.');
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Playbook Error', err?.message);
    }
  };

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNodeName.trim() || !newNodeEndpoint.trim()) return;
    try {
      await opsApi.createNode({
        name: newNodeName.trim(),
        kind: newNodeKind,
        endpoint: newNodeEndpoint.trim(),
        region: newNodeRegion.trim() || 'custom',
        vaultSecretRef: newNodeSecretRef.trim() || undefined,
        tenantId: activeTenantId || 'default',
      });
      setNewNodeName('');
      setNewNodeEndpoint('');
      setNewNodeSecretRef('');
      onAddToast?.('success', 'Node Registered', 'Cluster or SSH node added to federation.');
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Node Registration Failed', err?.message);
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWhName.trim() || !newWhUrl.trim()) return;
    try {
      await opsApi.createWebhook({
        name: newWhName.trim(),
        provider: newWhProvider,
        url: newWhUrl.trim(),
        minSeverity: newWhSeverity,
        vaultSecretRef: newWhSecretRef.trim() || undefined,
        tenantId: activeTenantId || 'default',
      });
      setNewWhName('');
      setNewWhUrl('');
      setNewWhSecretRef('');
      onAddToast?.('success', 'Webhook Added', `${newWhProvider} integration configured.`);
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Webhook Error', err?.message);
    }
  };

  const tabs: Array<{ id: OpsSubTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'anomalies', label: 'Anomaly Detection', icon: ShieldAlert, badge: anomalyReport?.totalFindings || 0 },
    { id: 'playbooks', label: 'Incident Playbooks', icon: Zap, badge: playbooks.filter((p) => p.enabled).length },
    { id: 'federation', label: 'Cluster Federation', icon: Globe, badge: nodes.length },
    { id: 'webhooks', label: 'Alert Webhooks', icon: Webhook, badge: webhooks.length },
    { id: 'metrics', label: 'Time-Series Trends', icon: Activity },
  ];

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <Network className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Automation, Federation &amp; Telemetry</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Statistical anomaly scoring, incident auto-remediation playbooks, K8s/SSH nodes, webhooks, and metrics history.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isReadOnly && (
            <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-mono font-semibold">
              Read-Only Viewer
            </span>
          )}
          {activeTenantId && (
            <button
              type="button"
              onClick={() => setShowAllTenants((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300"
              title="Toggle between active workspace playbooks/webhooks and all workspaces"
            >
              Scope: {showAllTenants ? 'All Workspaces' : activeTenantId}
            </button>
          )}
          <button
            type="button"
            onClick={() => loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div
        role="tablist"
        aria-label="Operations sections"
        onKeyDown={(e) =>
          handleAriaTabListKeyDown(
            e,
            tabs.map((t) => t.id),
            subTab,
            setSubTab
          )
        }
        className="flex flex-wrap gap-2"
      >
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                active
                  ? 'bg-indigo-600 text-white border-indigo-500'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-indigo-400'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
              {t.badge !== undefined && t.badge > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${active ? 'bg-white/20' : 'bg-slate-100 dark:bg-slate-800'}`}>
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 1. Statistical Anomaly Detection */}
      {subTab === 'anomalies' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Fleet Anomaly Score</div>
              <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{anomalyReport?.fleetScore ?? 0} / 100</div>
            </div>
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Total Findings</div>
              <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{anomalyReport?.totalFindings ?? 0}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Critical Signals</div>
              <div className="text-xl font-bold font-mono text-rose-500 mt-1">{anomalyReport?.criticalCount ?? 0}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-slate-500">Auto-Evaluate</div>
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mt-0.5">Trigger matching playbooks</div>
              </div>
              <button
                type="button"
                disabled={isReadOnly}
                onClick={async () => {
                  try {
                    const res = await opsApi.evaluatePlaybooks();
                    onAddToast?.('info', 'Playbooks Evaluated', `Triggered ${res.triggeredCount || 0} remediation playbook(s).`);
                    await loadAll();
                  } catch (err: unknown) {
                    onAddToast?.(
                      'error',
                      'Playbook Evaluation Failed',
                      err instanceof Error ? err.message : 'Unable to evaluate playbooks.'
                    );
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold"
              >
                Run Check
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Detected Log &amp; Latency Anomalies</h3>
              {(anomalyReport?.findings || []).length === 0 ? (
                <div className="p-6 text-center text-xs text-emerald-600 dark:text-emerald-400 flex flex-col items-center gap-2">
                  <CheckCircle2 className="w-6 h-6" />
                  All fleet logs and EWMA latency baselines are within normal statistical bounds.
                </div>
              ) : (
                <div className="space-y-2">
                  {anomalyReport.findings.map((f: any) => {
                    const activeSnooze = alertPolicy.snoozes.find(
                      (s) => s.findingId === f.id && Date.parse(s.expiresAt) > Date.now()
                    );
                    return (
                    <div key={f.id} className={`p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-1 ${activeSnooze ? 'opacity-70' : ''}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                          <AlertTriangle className={`w-3.5 h-3.5 ${f.severity === 'critical' ? 'text-rose-500' : 'text-amber-500'}`} />
                          {f.title}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                          {f.agentId} · {f.detector} ({f.score})
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">{f.summary}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="text-[10px] font-mono text-slate-500">
                          Baseline: {f.baseline}{f.metricUnit} → Current: {f.current}{f.metricUnit}
                          {activeSnooze ? ` · Snoozed until ${new Date(activeSnooze.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {activeSnooze ? (
                            <button
                              type="button"
                              disabled={isReadOnly || savingAlertPolicy}
                              onClick={() => void handleClearSnooze(f.id)}
                              className="px-2 py-1 rounded-md text-[10px] font-semibold border border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 cursor-pointer disabled:opacity-45"
                            >
                              Unsnooze
                            </button>
                          ) : (
                            <>
                              {[15, 60, 240].map((mins) => (
                                <button
                                  key={mins}
                                  type="button"
                                  data-testid={`ops-snooze-${f.id}-${mins}m`}
                                  disabled={isReadOnly || savingAlertPolicy}
                                  onClick={() => void handleSnoozeFinding(f.id, f.agentId || 'all', mins)}
                                  className="px-1.5 py-1 rounded-md text-[10px] font-mono border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-45"
                                >
                                  {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                                </button>
                              ))}
                            </>
                          )}
                          <button
                            type="button"
                            data-testid={`ops-heal-anomaly-${f.id}`}
                            disabled={isReadOnly || remediatingFindingId === f.id}
                            onClick={async () => {
                              const pbId = String(f.recommendedPlaybook || 'pb-auto-restart-down');
                              setRemediatingFindingId(f.id);
                              try {
                                await opsApi.runPlaybook(pbId, {
                                  targetAgentId: f.agentId,
                                  reason: f.title,
                                  dryRun: false,
                                });
                                onAddToast?.('success', 'Playbook Executed', `Executed ${pbId} for ${f.agentId}.`);
                                await loadAll();
                              } catch (err: unknown) {
                                onAddToast?.(
                                  'error',
                                  'Remediation Failed',
                                  err instanceof Error ? err.message : 'Unable to run remediation playbook.'
                                );
                              } finally {
                                setRemediatingFindingId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white cursor-pointer"
                          >
                            <Zap className="w-3 h-3" />
                            <span>{remediatingFindingId === f.id ? 'Healing...' : 'Heal via Playbook'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Per-Agent Entropy &amp; Z-Score Telemetry</h3>
              <div className="space-y-2">
                {(anomalyReport?.agents || []).map((ag: any) => (
                  <div key={ag.agentId} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-bold text-slate-900 dark:text-white">{ag.agentId}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        entropy={ag.entropy}b · latency={ag.avgLatencyMs}ms (z={ag.latencyZScore}) · errors={ag.errorCount}/{ag.totalLogs}
                      </div>
                    </div>
                    <span className={`px-2 py-1 rounded-lg font-mono font-bold text-xs ${ag.score >= 50 ? 'bg-rose-500/15 text-rose-500' : ag.score >= 20 ? 'bg-amber-500/15 text-amber-500' : 'bg-emerald-500/15 text-emerald-500'}`}>
                      Score {ag.score}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Alert Snooze, Quiet Hours & Escalation Policy */}
          <div
            data-testid="ops-alert-policy-card"
            className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-amber-500" />
                  Alert Snooze, Quiet Hours &amp; Escalation Rules
                </h3>
                <p className="text-[11px] text-slate-500">
                  Suppress non-critical notifications during UTC quiet hours and tune warning-to-critical escalation timers.
                </p>
              </div>
              <button
                type="button"
                data-testid="ops-save-alert-policy-btn"
                disabled={isReadOnly || savingAlertPolicy}
                onClick={() =>
                  void persistAlertPolicy(
                    alertPolicy,
                    'Alert Policy Saved',
                    `Quiet hours: ${alertPolicy.quietHours.enabled ? `${alertPolicy.quietHours.startUtc}-${alertPolicy.quietHours.endUtc} UTC` : 'OFF'} · ${alertPolicy.snoozes.length} active snooze(s)`
                  )
                }
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {savingAlertPolicy ? 'Saving…' : 'Save Alert Policy'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 cursor-pointer">
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">UTC Quiet Hours</div>
                  <div className="text-[10px] text-slate-500">Silence warning webhooks</div>
                </div>
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={alertPolicy.quietHours.enabled}
                  onChange={(e) =>
                    setAlertPolicy((p) => ({
                      ...p,
                      quietHours: { ...p.quietHours, enabled: e.target.checked },
                    }))
                  }
                />
              </label>

              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Quiet hours start UTC"
                  disabled={isReadOnly}
                  value={alertPolicy.quietHours.startUtc}
                  onChange={(e) =>
                    setAlertPolicy((p) => ({
                      ...p,
                      quietHours: { ...p.quietHours, startUtc: e.target.value },
                    }))
                  }
                  className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                />
                <span className="text-slate-400">→</span>
                <input
                  type="text"
                  aria-label="Quiet hours end UTC"
                  disabled={isReadOnly}
                  value={alertPolicy.quietHours.endUtc}
                  onChange={(e) =>
                    setAlertPolicy((p) => ({
                      ...p,
                      quietHours: { ...p.quietHours, endUtc: e.target.value },
                    }))
                  }
                  className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                />
                <span className="text-[10px] font-mono text-slate-500">UTC</span>
              </div>

              <label className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">Escalate Warn→Crit (m)</span>
                <input
                  type="number"
                  min={5}
                  max={1440}
                  disabled={isReadOnly}
                  value={alertPolicy.escalation.warnToCritMinutes}
                  onChange={(e) =>
                    setAlertPolicy((p) => ({
                      ...p,
                      escalation: { ...p.escalation, warnToCritMinutes: Math.max(5, Number(e.target.value) || 30) },
                    }))
                  }
                  className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                />
              </label>

              <label className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">Auto-Playbook (m)</span>
                <input
                  type="number"
                  min={0}
                  max={1440}
                  disabled={isReadOnly}
                  value={alertPolicy.escalation.autoPlaybookAfterMinutes}
                  onChange={(e) =>
                    setAlertPolicy((p) => ({
                      ...p,
                      escalation: { ...p.escalation, autoPlaybookAfterMinutes: Math.max(0, Number(e.target.value) || 0) },
                    }))
                  }
                  className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                />
              </label>
            </div>

            {alertPolicy.snoozes.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[10px] font-mono uppercase text-slate-500">Active Snoozes:</span>
                {alertPolicy.snoozes.map((sn) => (
                  <button
                    key={sn.findingId}
                    type="button"
                    disabled={isReadOnly || savingAlertPolicy}
                    onClick={() => void handleClearSnooze(sn.findingId)}
                    className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] font-mono cursor-pointer"
                  >
                    {sn.findingId} ×
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Watchdog Auto-Throttling & Self-Healing Policy */}
          <div className="p-4 rounded-2xl border border-indigo-500/30 bg-white dark:bg-slate-900 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  Live Anomaly Auto-Throttling &amp; Self-Healing Watchdog
                </h3>
                <p className="text-[11px] text-slate-500">
                  Automatically enforce CPU/RAM cgroup caps or heal unhealthy containers during 30s anomaly scans.
                </p>
              </div>
              <button
                type="button"
                disabled={isReadOnly || savingPolicy}
                onClick={() => void handleSaveWatchdogPolicy()}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white font-semibold cursor-pointer"
              >
                {savingPolicy ? 'Saving…' : 'Save Watchdog Policy'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 cursor-pointer">
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">Auto-Throttle CPU/RAM</div>
                  <div className="text-[10px] text-slate-500">Apply container cgroup limits on spike</div>
                </div>
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={watchdogPolicy.autoThrottleEnabled}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, autoThrottleEnabled: e.target.checked }))}
                />
              </label>

              <label className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 cursor-pointer">
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">Auto Self-Heal Crashes</div>
                  <div className="text-[10px] text-slate-500">Restart critical anomaly targets</div>
                </div>
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={watchdogPolicy.autoSelfHealEnabled}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, autoSelfHealEnabled: e.target.checked }))}
                />
              </label>

              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-1">
                <div className="flex justify-between font-mono text-[11px]">
                  <span className="text-slate-600 dark:text-slate-300">CPU Throttle Cap</span>
                  <span className="font-bold text-indigo-600 dark:text-indigo-400">{watchdogPolicy.cpuThrottleCap}%</span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={100}
                  step={5}
                  disabled={isReadOnly}
                  value={watchdogPolicy.cpuThrottleCap}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, cpuThrottleCap: Number(e.target.value) }))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>

              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-1">
                <div className="flex justify-between font-mono text-[11px]">
                  <span className="text-slate-600 dark:text-slate-300">RAM Throttle Limit</span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">{watchdogPolicy.ramThrottleLimitMb} MB</span>
                </div>
                <input
                  type="range"
                  min={256}
                  max={8192}
                  step={128}
                  disabled={isReadOnly}
                  value={watchdogPolicy.ramThrottleLimitMb}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, ramThrottleLimitMb: Number(e.target.value) }))}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 font-mono text-[11px]">
              <label className="space-y-1">
                <span className="text-slate-500 block">CPU Warn (%)</span>
                <input
                  type="number"
                  min={10}
                  max={95}
                  disabled={isReadOnly}
                  value={watchdogPolicy.cpuWarn}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, cpuWarn: Number(e.target.value) || 65 }))}
                  className="w-full px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">CPU Critical (%)</span>
                <input
                  type="number"
                  min={15}
                  max={100}
                  disabled={isReadOnly}
                  value={watchdogPolicy.cpuCrit}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, cpuCrit: Number(e.target.value) || 85 }))}
                  className="w-full px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">RAM Warn (%)</span>
                <input
                  type="number"
                  min={10}
                  max={95}
                  disabled={isReadOnly}
                  value={watchdogPolicy.memWarn}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, memWarn: Number(e.target.value) || 65 }))}
                  className="w-full px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">RAM Critical (%)</span>
                <input
                  type="number"
                  min={15}
                  max={100}
                  disabled={isReadOnly}
                  value={watchdogPolicy.memCrit}
                  onChange={(e) => setWatchdogPolicy((p) => ({ ...p, memCrit: Number(e.target.value) || 85 }))}
                  className="w-full px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* 2. Automated Incident Playbooks */}
      {subTab === 'playbooks' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <div className="font-bold text-slate-900 dark:text-white">Background Auto-Remediation Loop</div>
              <div className="text-[11px] text-slate-500">
                Evaluates fleet anomalies every {scheduler.intervalSeconds}s and triggers enabled playbooks (respecting cooldowns and Dry-Run flags).
                {scheduler.lastAutoEvaluatedAt ? ` Last check: ${new Date(scheduler.lastAutoEvaluatedAt).toLocaleTimeString()}` : ''}
              </div>
            </div>
            <button
              type="button"
              disabled={isReadOnly}
              onClick={async () => {
                const next = !scheduler.autoEvaluateEnabled;
                const res = await opsApi.setPlaybookScheduler(next);
                if (res.scheduler) setScheduler(res.scheduler);
                onAddToast?.('info', 'Auto-Remediation Updated', next ? 'Background 30s evaluator active.' : 'Background evaluator paused.');
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold border disabled:opacity-45 disabled:cursor-not-allowed ${
                scheduler.autoEvaluateEnabled
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
              }`}
            >
              {scheduler.autoEvaluateEnabled ? 'Auto-Loop Active' : 'Auto-Loop Paused'}
            </button>
          </div>
          <form onSubmit={handleCreatePlaybook} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-end gap-3 text-xs">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[11px] text-slate-500 mb-1">Playbook Name</label>
              <input
                type="text"
                disabled={isReadOnly}
                value={newPbName}
                onChange={(e) => setNewPbName(e.target.value)}
                placeholder="e.g. Auto-snapshot on error burst"
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Trigger</label>
              <select
                value={newPbTrigger}
                disabled={isReadOnly}
                onChange={(e) => setNewPbTrigger(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
              >
                <option value="agent_down">Agent Down / Warning</option>
                <option value="error_spike">Log Error Spike</option>
                <option value="high_latency">High EWMA Latency (ms)</option>
                <option value="anomaly_score">Anomaly Score Threshold</option>
                <option value="manual">Manual Only</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Threshold</label>
              <input
                type="number"
                disabled={isReadOnly}
                value={newPbThreshold}
                onChange={(e) => setNewPbThreshold(Number(e.target.value))}
                className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 pb-1.5 cursor-pointer">
              <input type="checkbox" disabled={isReadOnly} checked={newPbDryRun} onChange={(e) => setNewPbDryRun(e.target.checked)} />
              <span>Dry-Run Safe</span>
            </label>
            <button type="submit" disabled={isReadOnly} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold">
              <Plus className="w-3.5 h-3.5" />
              Add Playbook
            </button>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              {playbooks.map((pb) => (
                <div key={pb.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sm text-slate-900 dark:text-white">{pb.name}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          await opsApi.updatePlaybook(pb.id, { dryRun: !pb.dryRun });
                          await loadAll();
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border disabled:opacity-45 ${pb.dryRun ? 'bg-amber-500/10 text-amber-600 border-amber-500/30' : 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30'}`}
                      >
                        {pb.dryRun ? 'DRY-RUN' : 'LIVE'}
                      </button>
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          await opsApi.updatePlaybook(pb.id, { enabled: !pb.enabled });
                          await loadAll();
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border disabled:opacity-45 ${pb.enabled ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 border-slate-700'}`}
                      >
                        {pb.enabled ? 'ENABLED' : 'PAUSED'}
                      </button>
                    </div>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400">{pb.description}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="font-mono text-[11px] text-slate-500">
                      trigger={pb.trigger.type} ({pb.trigger.threshold}) · actions=[{pb.actions.join(', ')}] · runs={pb.executionCount}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          const res = await opsApi.runPlaybook(pb.id);
                          onAddToast?.('success', 'Playbook Executed', `Status: ${res.execution.status}`);
                          await loadAll();
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
                      >
                        <Play className="w-3 h-3" />
                        Run
                      </button>
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          await opsApi.deletePlaybook(pb.id);
                          await loadAll();
                        }}
                        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Recent Playbook Executions</h3>
              {executions.length === 0 ? (
                <p className="text-xs text-slate-500 italic">No playbook runs recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-[380px] overflow-y-auto">
                  {executions.slice(0, 15).map((ex) => (
                    <div key={ex.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
                      <div className="flex items-center justify-between font-semibold">
                        <span>{ex.playbookName}</span>
                        <span className="font-mono text-[10px] text-emerald-500">{ex.dryRun ? 'dry-run' : ex.status}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">{ex.reason}</div>
                      {ex.steps.map((s: any, idx: number) => (
                        <div key={idx} className="text-[10px] font-mono text-slate-400">
                          • {s.action}: {s.detail}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Multi-Cluster Kubernetes & SSH Federation */}
      {subTab === 'federation' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateNode} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-end gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Node Name</label>
              <input
                type="text"
                value={newNodeName}
                onChange={(e) => setNewNodeName(e.target.value)}
                placeholder="prod-us-east-k8s"
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Type</label>
              <select
                value={newNodeKind}
                onChange={(e) => setNewNodeKind(e.target.value as 'kubernetes' | 'ssh')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="kubernetes">Kubernetes Cluster</option>
                <option value="ssh">Remote SSH Host</option>
              </select>
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[11px] text-slate-500 mb-1">Endpoint / Hostname</label>
              <input
                type="text"
                value={newNodeEndpoint}
                onChange={(e) => setNewNodeEndpoint(e.target.value)}
                placeholder={newNodeKind === 'kubernetes' ? 'https://k8s.example.com:6443' : '192.168.1.50'}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Region</label>
              <input
                type="text"
                value={newNodeRegion}
                onChange={(e) => setNewNodeRegion(e.target.value)}
                className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Vault Secret Ref</label>
              <input
                type="text"
                value={newNodeSecretRef}
                onChange={(e) => setNewNodeSecretRef(e.target.value)}
                placeholder="SSH_NODE_KEY"
                className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <button
              type="submit"
              disabled={isReadOnly}
              title={isReadOnly ? 'Read-only viewer role cannot register nodes' : 'Register node'}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5" />
              Register Node
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {nodes.map((node) => (
              <div key={node.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                    <Server className="w-4 h-4 text-indigo-500" />
                    {node.name}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono uppercase ${
                      node.status === 'online'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : node.status === 'cordoned'
                          ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {node.status}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-500 truncate">{node.kind} · {node.endpoint}</div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Region: <strong>{node.region}</strong> · {node.capacity.cpuCores} vCPU / {node.capacity.memoryGb}GB RAM
                  {node.vaultSecretRef ? ` · Key: ${node.vaultSecretRef}` : ''}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isReadOnly}
                    title={isReadOnly ? 'Read-only viewer role cannot probe federation nodes' : 'Probe node'}
                    onClick={async () => {
                      const res = await opsApi.probeNode(node.id);
                      onAddToast?.('info', `Probed ${node.name}`, res.detail);
                      await loadAll();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Probe
                  </button>
                  <button
                    type="button"
                    disabled={isReadOnly}
                    title={isReadOnly ? 'Read-only viewer role cannot cordon federation nodes' : 'Toggle cordon'}
                    onClick={async () => {
                      await opsApi.updateNode(node.id, { cordoned: !node.cordoned });
                      await loadAll();
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {node.cordoned ? 'Uncordon' : 'Cordon'}
                  </button>
                  {node.kind !== 'local-docker' && (
                    <button
                      type="button"
                      disabled={isReadOnly}
                      title={isReadOnly ? 'Read-only viewer role cannot delete federation nodes' : 'Delete node'}
                      onClick={async () => {
                        await opsApi.deleteNode(node.id);
                        await loadAll();
                      }}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 ml-auto disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. Alerting Webhooks (PagerDuty / Slack / Discord) */}
      {subTab === 'webhooks' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateWebhook} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-end gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Integration Name</label>
              <input
                type="text"
                value={newWhName}
                onChange={(e) => setNewWhName(e.target.value)}
                placeholder="Primary On-Call Slack"
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Provider</label>
              <select
                value={newWhProvider}
                onChange={(e) => setNewWhProvider(e.target.value as 'slack' | 'pagerduty' | 'discord' | 'generic')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="slack">Slack Incoming Webhook</option>
                <option value="pagerduty">PagerDuty Events v2</option>
                <option value="discord">Discord Webhook</option>
                <option value="generic">Generic JSON Webhook</option>
              </select>
            </div>
            <div className="flex-1 min-w-[220px]">
              <label className="block text-[11px] text-slate-500 mb-1">HTTPS Webhook URL</label>
              <input
                type="url"
                value={newWhUrl}
                onChange={(e) => setNewWhUrl(e.target.value)}
                placeholder={newWhProvider === 'pagerduty' ? 'https://events.pagerduty.com/v2/enqueue' : 'https://hooks.slack.com/services/...'}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Min Severity</label>
              <select
                value={newWhSeverity}
                onChange={(e) => setNewWhSeverity(e.target.value as 'info' | 'warning' | 'critical')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="info">Info</option>
                <option value="warning">Warning</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Vault Secret Ref (Routing Key)</label>
              <input
                type="text"
                value={newWhSecretRef}
                onChange={(e) => setNewWhSecretRef(e.target.value)}
                placeholder="PAGERDUTY_KEY"
                className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <button type="submit" disabled={isReadOnly} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold">
              <Plus className="w-3.5 h-3.5" />
              Add Webhook
            </button>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              {webhooks.length === 0 ? (
                <div className="p-6 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
                  No PagerDuty, Slack, or Discord alert webhooks configured yet.
                </div>
              ) : (
                webhooks.map((wh) => (
                  <div key={wh.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                        <Bell className="w-3.5 h-3.5 text-indigo-500" />
                        {wh.name}
                      </span>
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] uppercase bg-indigo-500/10 text-indigo-500">
                        {wh.provider} · {wh.minSeverity}+
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 truncate">{wh.urlPreview}</div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          const res = await opsApi.testWebhook(wh.id);
                          onAddToast?.(res.delivery?.status === 'delivered' ? 'success' : 'info', 'Webhook Test', res.delivery?.message);
                          await loadAll();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
                      >
                        Send Test
                      </button>
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={async () => {
                          await opsApi.deleteWebhook(wh.id);
                          await loadAll();
                        }}
                        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 disabled:opacity-35 disabled:cursor-not-allowed ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Delivery History</h3>
              {deliveries.length === 0 ? (
                <p className="text-xs text-slate-500 italic">No alerts dispatched yet.</p>
              ) : (
                deliveries.slice(0, 12).map((d) => (
                  <div key={d.id} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{d.webhookName}: {d.message}</span>
                    <span className={`font-mono uppercase text-[10px] ${d.status === 'delivered' ? 'text-emerald-500' : 'text-amber-500'}`}>{d.status}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. Time-Series Historical Trend Charts */}
      {subTab === 'metrics' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(['15m', '1h', '6h', '24h', '7d'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setMetricsRange(r)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold border ${
                    metricsRange === r
                      ? 'bg-indigo-600 text-white border-indigo-500'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <a
              href={`/api/metrics/timeseries/export?range=${metricsRange}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </a>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-slate-500">Latency p50 / p95</div>
              <div className="text-base font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {metricsData?.summary?.latencyP50 ?? 0}ms / {metricsData?.summary?.latencyP95 ?? 0}ms
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-slate-500">Avg / Peak CPU</div>
              <div className="text-base font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {metricsData?.summary?.avgCpuPct ?? 0}% / {metricsData?.summary?.peakCpuPct ?? 0}%
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-slate-500">Avg Memory</div>
              <div className="text-base font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {metricsData?.summary?.avgMemoryMb ?? 0} MB
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-slate-500">Error Rate Avg</div>
              <div className="text-base font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {metricsData?.summary?.avgErrorRatePct ?? 0}%
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">Historical Latency Trend (ms)</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={(metricsData?.samples || []).map((s: any) => ({ ...s, label: new Date(s.epochMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                    <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="avgLatencyMs" stroke="#6366f1" fill="#6366f1" fillOpacity={0.2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">Fleet CPU Utilization (%)</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={(metricsData?.samples || []).map((s: any) => ({ ...s, label: new Date(s.epochMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                    <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="cpuPct" stroke="#10b981" fill="#10b981" fillOpacity={0.2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
