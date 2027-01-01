import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileJson,
  GitCompare,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  ShieldCheck,
  Sliders,
  Square,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentFullConfig, AgentId, AgentInfo, DockerSystemInfo, GatewayOnboardingStatus } from '../types';
import { computeFleetPreflightRepairs, runConfigPreflight, SUPPORTED_AGENT_IDS } from '../utils/configPreflight';
import { computeConfigDiff, type ConfigDiffEntry } from '../utils/configDiff';
import { deriveFleetHealthAlerts, type FleetHealthAlert } from '../utils/healthAlerts';
import { ContainerHealthBadge } from './ContainerHealthDot';
import { ConfigDiffViewer } from './ConfigDiffViewer';
import { HealthAlertsBanner } from './HealthAlertsBanner';
import { EverosAuthCheckCard } from './fleet/EverosAuthCheckCard';
import { FleetBatchDriftCard } from './fleet/FleetBatchDriftCard';

export type FleetFilter = 'all' | 'running' | 'stopped' | 'issues' | 'unsaved';

export interface FleetOverviewTabProps {
  agents: AgentInfo[];
  fallbackAgents: AgentInfo[];
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  savedConfigs: Partial<Record<AgentId, AgentFullConfig>>;
  dirtyEntriesByAgent?: Partial<Record<AgentId, ConfigDiffEntry[]>>;
  dockerInfo: DockerSystemInfo;
  gatewayStatus?: GatewayOnboardingStatus;
  isSimulatedMode?: boolean;
  isReadOnly?: boolean;
  onDetectAll: () => Promise<void> | void;
  onStartAgent: (agentId: AgentId) => Promise<void> | void;
  onStopAgent: (agentId: AgentId) => Promise<void> | void;
  onRestartAgent: (agentId: AgentId) => void;
  onRestartAllAgents: () => Promise<void> | void;
  onOpenAgentTab: (agentId: AgentId, tab: 'config' | 'agent-logs') => void;
  onNavigateTab?: (tab: string) => void;
  onResetAgentToSaved?: (agentId: AgentId) => void;
  onDiscardAllUnsaved?: () => void;
  onUpdateAgentConfig?: (agentId: AgentId, cfg: AgentFullConfig) => void;
  onOpenConfigBackup: () => void;
  onDownloadSupportBundle: () => Promise<void> | void;
  onPreflightRefreshed?: (summary: { clean: number; warnings: number; blockers: number }) => void;
  onBulkPreflightRepaired?: (summary: { totalFixes: number; touchedAgents: AgentId[] }) => void;
}

export const FleetOverviewTab: React.FC<FleetOverviewTabProps> = ({
  agents,
  fallbackAgents,
  configs,
  savedConfigs,
  dirtyEntriesByAgent,
  dockerInfo,
  gatewayStatus,
  isSimulatedMode = false,
  isReadOnly = false,
  onDetectAll,
  onStartAgent,
  onStopAgent,
  onRestartAgent,
  onRestartAllAgents,
  onOpenAgentTab,
  onNavigateTab,
  onResetAgentToSaved,
  onDiscardAllUnsaved,
  onUpdateAgentConfig,
  onOpenConfigBackup,
  onDownloadSupportBundle,
  onPreflightRefreshed,
  onBulkPreflightRepaired,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FleetFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showPassingIds, setShowPassingIds] = useState<Record<string, boolean>>({});
  const [isDetectingAll, setIsDetectingAll] = useState(false);
  const [isExportingBundle, setIsExportingBundle] = useState(false);
  const [isRestartingAll, setIsRestartingAll] = useState(false);
  const [confirmDiscardAll, setConfirmDiscardAll] = useState(false);
  const [confirmRestartAll, setConfirmRestartAll] = useState(false);
  const [confirmAutoFix, setConfirmAutoFix] = useState(false);
  const [preflightNonce, setPreflightNonce] = useState(0);
  const [authRefreshNonce, setAuthRefreshNonce] = useState(0);
  const [lastCheckedLabel, setLastCheckedLabel] = useState<string>('Live');

  const rows = useMemo(() => {
    return SUPPORTED_AGENT_IDS.map((id) => {
      const liveInfo = agents.find((a) => a.id === id);
      const baseInfo = fallbackAgents.find((a) => a.id === id);
      const info = liveInfo || baseInfo;
      const currentCfg = configs[id];
      const savedCfg = savedConfigs[id] ?? currentCfg;
      const report = runConfigPreflight(id, currentCfg || {}, { source: 'client' });
      const diffEntries =
        dirtyEntriesByAgent && Array.isArray(dirtyEntriesByAgent[id])
          ? (dirtyEntriesByAgent[id] as ConfigDiffEntry[])
          : computeConfigDiff(savedCfg || {}, currentCfg || {});

      return {
        id,
        name: info?.name || id,
        status: info?.status || 'stopped',
        version: info?.version || '—',
        dockerImage: info?.dockerImage || '—',
        defaultPort: info?.defaultPort ?? 0,
        uptimeSeconds: info?.uptimeSeconds,
        provider: currentCfg?.model?.provider || '—',
        model: currentCfg?.model?.model || 'Not set',
        report,
        diffEntries,
      };
    });
    // preflightNonce intentionally triggers recomputation on manual re-check
  }, [agents, fallbackAgents, configs, savedConfigs, dirtyEntriesByAgent, preflightNonce]);

  const metrics = useMemo(() => {
    const running = rows.filter((r) => r.status === 'running').length;
    const stopped = rows.filter((r) => r.status === 'stopped' || r.status === 'not_installed').length;
    const clean = rows.filter((r) => r.report.ok).length;
    const issues = rows.filter((r) => !r.report.ok).length;
    const blockers = rows.reduce((sum, r) => sum + r.report.blockers.length, 0);
    const warnings = rows.reduce((sum, r) => sum + r.report.warnings.length, 0);
    const unsavedAgents = rows.filter((r) => r.diffEntries.length > 0).length;
    const unsavedFields = rows.reduce((sum, r) => sum + r.diffEntries.length, 0);
    return { running, stopped, clean, issues, blockers, warnings, unsavedAgents, unsavedFields };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (activeFilter === 'running' && row.status !== 'running') return false;
      if (activeFilter === 'stopped' && row.status !== 'stopped' && row.status !== 'not_installed') return false;
      if (activeFilter === 'issues' && row.report.ok) return false;
      if (activeFilter === 'unsaved' && row.diffEntries.length === 0) return false;

      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.id.toLowerCase().includes(q) ||
        row.model.toLowerCase().includes(q) ||
        row.provider.toLowerCase().includes(q) ||
        row.dockerImage.toLowerCase().includes(q)
      );
    });
  }, [rows, activeFilter, searchQuery]);

  const allExpanded =
    filteredRows.length > 0 && filteredRows.every((row) => Boolean(expandedIds[row.id]));

  const toggleRow = (id: AgentId) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAllRows = () => {
    if (allExpanded) {
      setExpandedIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const row of filteredRows) {
      next[row.id] = true;
    }
    setExpandedIds(next);
  };

  const handleDetectAllClick = async () => {
    setIsDetectingAll(true);
    try {
      await onDetectAll();
    } finally {
      setIsDetectingAll(false);
    }
  };

  const handlePreflightAllClick = () => {
    setPreflightNonce((n) => n + 1);
    setLastCheckedLabel(new Date().toLocaleTimeString([], { hour12: false }));
    onPreflightRefreshed?.({
      clean: metrics.clean,
      warnings: metrics.warnings,
      blockers: metrics.blockers,
    });
  };

  const handleBundleClick = async () => {
    setIsExportingBundle(true);
    try {
      await onDownloadSupportBundle();
    } finally {
      setIsExportingBundle(false);
    }
  };

  const repairPlan = useMemo(() => computeFleetPreflightRepairs(configs), [configs, preflightNonce]);

  const handleConfirmAutoFix = () => {
    if (!onUpdateAgentConfig || repairPlan.totalFixes === 0) return;
    setConfirmAutoFix(false);
    for (const agentId of repairPlan.touchedAgents) {
      const nextCfg = repairPlan.fixedConfigByAgent[agentId];
      if (nextCfg) {
        onUpdateAgentConfig(agentId, nextCfg);
      }
    }
    setPreflightNonce((n) => n + 1);
    setLastCheckedLabel(new Date().toLocaleTimeString([], { hour12: false }));
    onBulkPreflightRepaired?.({
      totalFixes: repairPlan.totalFixes,
      touchedAgents: repairPlan.touchedAgents,
    });
  };

  const handleConfirmRestartAll = async () => {
    setConfirmRestartAll(false);
    setIsRestartingAll(true);
    try {
      await onRestartAllAgents();
    } finally {
      setIsRestartingAll(false);
    }
  };

  const filterTabs: Array<{ id: FleetFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: rows.length },
    { id: 'running', label: 'Running', count: metrics.running },
    { id: 'stopped', label: 'Stopped', count: metrics.stopped },
    { id: 'issues', label: 'Issues', count: metrics.issues },
    { id: 'unsaved', label: 'Unsaved', count: metrics.unsavedAgents },
  ];

  const healthAlerts = useMemo(() => {
    const mergedAgents = SUPPORTED_AGENT_IDS.map((id) => {
      return agents.find((a) => a.id === id) || fallbackAgents.find((a) => a.id === id);
    }).filter((a): a is AgentInfo => Boolean(a));
    return deriveFleetHealthAlerts({
      agents: mergedAgents,
      configs,
      savedConfigs,
      gatewayStatus,
      isSimulatedMode,
    });
  }, [agents, fallbackAgents, configs, savedConfigs, gatewayStatus, isSimulatedMode]);

  const handleRemediateAlert = (alert: FleetHealthAlert) => {
    if (alert.agentId && (alert.targetTab === 'config' || alert.targetTab === 'agent-logs')) {
      onOpenAgentTab(alert.agentId, alert.targetTab);
      return;
    }
    if (onNavigateTab) {
      onNavigateTab(alert.targetTab);
      return;
    }
    if (alert.agentId) {
      onOpenAgentTab(alert.agentId, 'config');
    }
  };

  return (
    <div data-testid="fleet-overview-tab" className="space-y-6">
      <HealthAlertsBanner alerts={healthAlerts} onRemediate={handleRemediateAlert} />
      {/* Header & Bulk Actions */}
      <div className="flex flex-col gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              Fleet Health &amp; Config Drift
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Compare live runtime status, pre-flight readiness, and unsaved configuration diffs across all four agents.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="fleet-detect-all-btn"
              onClick={handleDetectAllClick}
              disabled={isDetectingAll}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isDetectingAll ? 'animate-spin' : ''}`} />
              <span>Detect All</span>
            </button>

            <button
              type="button"
              data-testid="fleet-preflight-all-btn"
              onClick={handlePreflightAllClick}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Run Pre-flight All</span>
            </button>

            <button
              type="button"
              data-testid="fleet-verify-everos-auth-btn"
              onClick={() => setAuthRefreshNonce((n) => n + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>Verify EverOS Auth</span>
            </button>

            {onNavigateTab && (
              <button
                type="button"
                data-testid="fleet-open-mcp-btn"
                onClick={() => onNavigateTab('mcp')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Wrench className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>MCP Tools</span>
              </button>
            )}

            <button
              type="button"
              data-testid="fleet-export-backup-btn"
              onClick={onOpenConfigBackup}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileJson className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Export Backup</span>
            </button>

            <button
              type="button"
              data-testid="fleet-support-bundle-btn"
              onClick={handleBundleClick}
              disabled={isExportingBundle}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className={`w-3.5 h-3.5 ${isExportingBundle ? 'animate-pulse' : ''}`} />
              <span>{isExportingBundle ? 'Bundling...' : 'Support Bundle'}</span>
            </button>

            {onDiscardAllUnsaved && (
              <button
                type="button"
                data-testid="fleet-discard-all-btn"
                disabled={isReadOnly || metrics.unsavedAgents === 0}
                title={isReadOnly ? 'Read-only viewer role cannot discard drafts' : 'Discard unsaved edits'}
                onClick={() => {
                  setConfirmRestartAll(false);
                  setConfirmDiscardAll((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-amber-700 dark:text-amber-300 border border-amber-300/70 dark:border-amber-500/35 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Discard Unsaved</span>
              </button>
            )}

            {onUpdateAgentConfig && repairPlan.totalFixes > 0 && (
              <button
                type="button"
                data-testid="fleet-auto-fix-btn"
                disabled={isReadOnly}
                title={isReadOnly ? 'Read-only viewer role cannot modify configs' : 'Preview & apply safe deterministic fixes across fleet pre-flight issues'}
                onClick={() => {
                  setConfirmDiscardAll(false);
                  setConfirmRestartAll(false);
                  setConfirmAutoFix((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>Auto-Fix ({repairPlan.totalFixes})</span>
              </button>
            )}

            <button
              type="button"
              data-testid="fleet-restart-all-btn"
              disabled={isReadOnly || isRestartingAll}
              title={isReadOnly ? 'Read-only viewer role cannot restart containers' : 'Restart all containers'}
              onClick={() => {
                setConfirmDiscardAll(false);
                setConfirmAutoFix(false);
                setConfirmRestartAll((prev) => !prev);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-300/70 dark:border-rose-500/35 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RotateCw className={`w-3.5 h-3.5 ${isRestartingAll ? 'animate-spin' : ''}`} />
              <span>Restart All</span>
            </button>
          </div>
        </div>

        {/* Inline Safe Confirmations */}
        {confirmAutoFix && onUpdateAgentConfig && repairPlan.totalFixes > 0 && (
          <div
            role="alert"
            data-testid="fleet-confirm-autofix-bar"
            className="flex flex-col gap-2.5 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-500/35 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
                <Wrench className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  Apply <strong>{repairPlan.totalFixes}</strong> safe configuration remediation
                  {repairPlan.totalFixes === 1 ? '' : 's'} across{' '}
                  <strong>{repairPlan.touchedAgents.length}</strong> agent
                  {repairPlan.touchedAgents.length === 1 ? '' : 's'}? (Undoable in Config history.)
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAutoFix(false)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="fleet-confirm-autofix-btn"
                  onClick={handleConfirmAutoFix}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Apply Safe Fixes ({repairPlan.totalFixes})
                </button>
              </div>
            </div>
            <ul className="space-y-1 pl-6 list-disc text-[11px] text-emerald-800 dark:text-emerald-300">
              {repairPlan.fixes.map((fx, idx) => (
                <li key={`${fx.agentId}-${fx.checkId}-${idx}`}>
                  <span className="font-mono font-semibold">{fx.agentId}</span> · <code className="font-mono">{fx.field}</code>: {fx.summary}
                </li>
              ))}
            </ul>
          </div>
        )}

        {confirmDiscardAll && onDiscardAllUnsaved && metrics.unsavedAgents > 0 && (
          <div
            role="alert"
            data-testid="fleet-confirm-discard-bar"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-500/35 text-xs"
          >
            <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                Revert <strong>{metrics.unsavedFields}</strong> unsaved field change
                {metrics.unsavedFields === 1 ? '' : 's'} across{' '}
                <strong>{metrics.unsavedAgents}</strong> agent
                {metrics.unsavedAgents === 1 ? '' : 's'}? You can still undo each agent from Configuration.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscardAll(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="fleet-confirm-discard-btn"
                onClick={() => {
                  setConfirmDiscardAll(false);
                  onDiscardAllUnsaved();
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Confirm Discard ({metrics.unsavedAgents})
              </button>
            </div>
          </div>
        )}

        {confirmRestartAll && (
          <div
            role="alert"
            data-testid="fleet-confirm-restart-bar"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-500/35 text-xs"
          >
            <div className="flex items-center gap-2 text-rose-900 dark:text-rose-200">
              <RotateCw className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>
                Restart all managed agent containers? Active in-flight tasks may pause briefly while containers reconnect.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmRestartAll(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="fleet-confirm-restart-btn"
                onClick={handleConfirmRestartAll}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Confirm Restart All
              </button>
            </div>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Running Agents
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {metrics.running}
            <span className="text-sm font-medium text-slate-400 dark:text-slate-500"> / {rows.length}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {metrics.stopped} stopped
          </div>
        </div>

        <div className="p-4 border-l border-slate-200 dark:border-slate-800 lg:border-l-0">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Pre-flight Clean
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {metrics.clean}
            <span className="text-sm font-medium text-slate-400 dark:text-slate-500"> / {rows.length}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            <span className={metrics.blockers > 0 ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
              {metrics.blockers} blocker{metrics.blockers === 1 ? '' : 's'}
            </span>
            {' · '}
            <span className={metrics.warnings > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}>
              {metrics.warnings} warning{metrics.warnings === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Unsaved Drift
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {metrics.unsavedAgents}
            <span className="text-sm font-medium text-slate-400 dark:text-slate-500">
              {' '}agent{metrics.unsavedAgents === 1 ? '' : 's'}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {metrics.unsavedFields === 0
              ? 'All editors match saved state'
              : `${metrics.unsavedFields} modified field${metrics.unsavedFields === 1 ? '' : 's'}`}
          </div>
        </div>

        <div className="p-4 border-l border-slate-200 dark:border-slate-800 lg:border-l-0">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Runtime Engine
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white">
            {isSimulatedMode ? 'Simulated' : 'Live Docker'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
            {dockerInfo.runningContainers}/{dockerInfo.totalContainers} containers · checked {lastCheckedLabel}
          </div>
        </div>
      </div>

      <EverosAuthCheckCard
        refreshTrigger={authRefreshNonce}
        onOpenAgentConfig={(agentId) => onOpenAgentTab(agentId, 'config')}
        onOpenEverosHub={onNavigateTab ? () => onNavigateTab('everos') : undefined}
      />

      <FleetBatchDriftCard
        configs={configs}
        isReadOnly={isReadOnly}
        onApplied={() => setPreflightNonce((n) => n + 1)}
      />

      {/* Filter & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 flex-wrap bg-slate-100 dark:bg-slate-900 p-1 rounded-lg border border-slate-200 dark:border-slate-800">
          {filterTabs.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`fleet-filter-${tab.id}`}
                onClick={() => setActiveFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs border border-slate-200 dark:border-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 border border-transparent'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 md:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="fleet-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter agent, model, provider..."
              className="w-full pl-8 pr-8 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear fleet filter"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={toggleAllRows}
            disabled={filteredRows.length === 0}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            {allExpanded ? 'Collapse All' : 'Expand All'}
          </button>
        </div>
      </div>

      {/* Comparison Matrix Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">Agent</th>
                <th className="px-4 py-3">Runtime</th>
                <th className="px-4 py-3">Model &amp; Provider</th>
                <th className="px-4 py-3">Pre-flight</th>
                <th className="px-4 py-3">Config Drift</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                    No agents match the current filter.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveFilter('all');
                        setSearchQuery('');
                      }}
                      className="text-indigo-600 dark:text-indigo-400 font-medium underline cursor-pointer"
                    >
                      Reset filters
                    </button>
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isExpanded = Boolean(expandedIds[row.id]);
                  const isRunning = row.status === 'running';
                  const hasBlockers = row.report.blockers.length > 0;
                  const hasWarnings = row.report.warnings.length > 0;
                  const showPassing = Boolean(showPassingIds[row.id]);
                  const visibleChecks = showPassing
                    ? row.report.checks
                    : [...row.report.blockers, ...row.report.warnings];
                  const passingCount = row.report.checks.length - row.report.blockers.length - row.report.warnings.length;

                  return (
                    <React.Fragment key={row.id}>
                      <tr
                        data-testid={`fleet-row-${row.id}`}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/35 transition-colors"
                      >
                        <td className="px-4 py-3.5 align-middle">
                          <div className="flex items-center gap-2.5 min-w-[160px]">
                            <button
                              type="button"
                              data-testid={`fleet-expand-${row.id}`}
                              aria-expanded={isExpanded}
                              aria-label={isExpanded ? `Collapse ${row.name} details` : `Expand ${row.name} details`}
                              onClick={() => toggleRow(row.id)}
                              className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4" />
                              ) : (
                                <ChevronRight className="w-4 h-4" />
                              )}
                            </button>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-white truncate">
                                {row.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums truncate">
                                {row.version} · :{row.defaultPort}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <ContainerHealthBadge
                            status={row.status}
                            uptimeSeconds={row.uptimeSeconds}
                            size="sm"
                          />
                        </td>

                        <td className="px-4 py-3.5 align-middle max-w-[240px]">
                          <div className="font-mono text-xs text-slate-800 dark:text-slate-200 truncate" title={row.model}>
                            {row.model}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 capitalize truncate">
                            {row.provider}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <button
                            type="button"
                            onClick={() => toggleRow(row.id)}
                            className="inline-flex items-center gap-1.5 text-left cursor-pointer hover:underline"
                          >
                            {hasBlockers ? (
                              <>
                                <AlertOctagon className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                                <span className="font-medium text-rose-700 dark:text-rose-300 tabular-nums whitespace-nowrap">
                                  {row.report.blockers.length} blocker{row.report.blockers.length === 1 ? '' : 's'}
                                  {hasWarnings ? `, ${row.report.warnings.length} warn` : ''}
                                </span>
                              </>
                            ) : hasWarnings ? (
                              <>
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                <span className="font-medium text-amber-700 dark:text-amber-300 tabular-nums whitespace-nowrap">
                                  {row.report.warnings.length} warning{row.report.warnings.length === 1 ? '' : 's'}
                                </span>
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <span className="font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                                  Clean ({row.report.checks.length})
                                </span>
                              </>
                            )}
                          </button>
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <button
                            type="button"
                            onClick={() => toggleRow(row.id)}
                            className="inline-flex items-center gap-1.5 cursor-pointer hover:underline"
                          >
                            <GitCompare
                              className={`w-3.5 h-3.5 shrink-0 ${
                                row.diffEntries.length > 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                            />
                            <span
                              className={`tabular-nums whitespace-nowrap ${
                                row.diffEntries.length > 0
                                  ? 'font-semibold text-amber-700 dark:text-amber-300'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {row.diffEntries.length > 0
                                ? `${row.diffEntries.length} unsaved`
                                : 'In sync'}
                            </span>
                          </button>
                        </td>

                        <td className="px-4 py-3.5 align-middle text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {isRunning ? (
                              <button
                                type="button"
                                disabled={isReadOnly}
                                onClick={() => void onStopAgent(row.id)}
                                title={isReadOnly ? 'Read-only viewer role cannot stop containers' : `Stop ${row.name}`}
                                aria-label={`Stop ${row.name}`}
                                className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <Square className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isReadOnly}
                                onClick={() => void onStartAgent(row.id)}
                                title={isReadOnly ? 'Read-only viewer role cannot start containers' : `Start ${row.name}`}
                                aria-label={`Start ${row.name}`}
                                className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isReadOnly}
                              onClick={() => onRestartAgent(row.id)}
                              title={isReadOnly ? 'Read-only viewer role cannot restart containers' : `Restart ${row.name}`}
                              aria-label={`Restart ${row.name}`}
                              className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenAgentTab(row.id, 'config')}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Sliders className="w-3 h-3" />
                              <span>Configure</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenAgentTab(row.id, 'agent-logs')}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <ScrollText className="w-3 h-3" />
                              <span>Logs</span>
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr
                          data-testid={`fleet-detail-${row.id}`}
                          className="bg-slate-50/70 dark:bg-slate-950/45"
                        >
                          <td colSpan={6} className="px-4 sm:px-6 py-4">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                              {/* Pre-flight findings */}
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                    <span>Pre-flight Checks</span>
                                  </h4>
                                  <div className="flex items-center gap-3 text-[11px]">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setShowPassingIds((prev) => ({
                                          ...prev,
                                          [row.id]: !prev[row.id],
                                        }))
                                      }
                                      className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                                    >
                                      {showPassing
                                        ? 'Hide passing'
                                        : `Show ${passingCount} passing`}
                                    </button>
                                    {row.diffEntries.length > 0 && onResetAgentToSaved && (
                                      <button
                                        type="button"
                                        onClick={() => onResetAgentToSaved(row.id)}
                                        className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                        <span>Reset to Saved</span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {visibleChecks.length === 0 ? (
                                  <div className="px-3 py-3 rounded-lg border border-emerald-200 dark:border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-950/15 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                                    <span>All {row.report.checks.length} pre-flight checks passed with no warnings.</span>
                                  </div>
                                ) : (
                                  <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900/70">
                                    {visibleChecks.map((check) => (
                                      <li key={`${check.id}-${check.field || ''}`} className="px-3 py-2.5 flex items-start gap-2.5 text-xs">
                                        {check.severity === 'blocker' ? (
                                          <AlertOctagon className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                        ) : check.severity === 'warning' ? (
                                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                        ) : (
                                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                        )}
                                        <div className="min-w-0 space-y-0.5">
                                          <div className="flex items-center gap-2 flex-wrap">
                                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                                              {check.label}
                                            </span>
                                            {check.field && (
                                              <code className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                                {check.field}
                                              </code>
                                            )}
                                          </div>
                                          <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                                            {check.message}
                                          </p>
                                          {check.remediation && (
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                              Fix: {check.remediation}
                                            </p>
                                          )}
                                        </div>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>

                              {/* Inline Config Drift */}
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                                    <GitCompare className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                    <span>Unsaved Configuration Drift</span>
                                  </h4>
                                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-[200px]" title={row.dockerImage}>
                                    {row.dockerImage}
                                  </span>
                                </div>
                                <ConfigDiffViewer
                                  entries={row.diffEntries}
                                  rollbackLabel="Reset to Saved"
                                  onRollback={
                                    row.diffEntries.length > 0 && onResetAgentToSaved
                                      ? () => onResetAgentToSaved(row.id)
                                      : undefined
                                  }
                                />
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default FleetOverviewTab;
