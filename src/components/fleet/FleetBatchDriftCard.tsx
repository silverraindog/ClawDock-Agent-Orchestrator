import React, { useState } from 'react';
import { CheckCircle2, GitCompare, RefreshCw, SlidersHorizontal, Wrench } from 'lucide-react';
import type { AgentFullConfig, AgentId } from '../../types';
import {
  fleetApi,
  type FleetBatchApplyResponse,
  type FleetConfigDriftResponse,
  type FleetSharedValues,
} from '../../utils/api/enterprise';
import { SUPPORTED_AGENT_IDS } from '../../utils/configPreflight';

export interface FleetBatchDriftCardProps {
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  isReadOnly?: boolean;
  onApplied?: (summary: { appliedCount: number; patch: Partial<FleetSharedValues> }) => void;
}

export const FleetBatchDriftCard: React.FC<FleetBatchDriftCardProps> = ({
  configs,
  isReadOnly = false,
  onApplied,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [driftReport, setDriftReport] = useState<FleetConfigDriftResponse | null>(null);
  const [previewResult, setPreviewResult] = useState<FleetBatchApplyResponse | null>(null);
  const [selectedAgents, setSelectedAgents] = useState<AgentId[]>([...SUPPORTED_AGENT_IDS]);
  const [baseline, setBaseline] = useState<FleetSharedValues>({
    everosUrl: 'http://everos:8888',
    provider: 'openrouter',
    sandboxMode: true,
    webhookAlerts: false,
    timeoutSeconds: 60,
  });

  const handleCheckDrift = async () => {
    setChecking(true);
    setError(null);
    setPreviewResult(null);
    try {
      const res = await fleetApi.configDrift({ configs, baseline });
      setDriftReport(res);
      setExpanded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check fleet drift.');
    } finally {
      setChecking(false);
    }
  };

  const handleDryRunBatch = async () => {
    if (selectedAgents.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await fleetApi.batchApply({
        targetAgents: selectedAgents,
        patch: baseline,
        dryRun: true,
      });
      setPreviewResult(res);
      setExpanded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to preview batch apply.');
    } finally {
      setApplying(false);
    }
  };

  const handleApplyBatch = async (targets?: AgentId[]) => {
    const finalTargets = targets && targets.length > 0 ? targets : selectedAgents;
    if (finalTargets.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await fleetApi.batchApply({
        targetAgents: finalTargets,
        patch: baseline,
        dryRun: false,
      });
      setPreviewResult(res);
      onApplied?.({ appliedCount: res.appliedCount ?? 0, patch: baseline });
      const refreshed = await fleetApi.configDrift({ baseline });
      setDriftReport(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply fleet configuration.');
    } finally {
      setApplying(false);
    }
  };

  const toggleAgent = (id: AgentId) => {
    setSelectedAgents((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const driftedAgents = (driftReport?.agents || []).filter((a) => !a.inSync);

  return (
    <div
      data-testid="fleet-batch-drift-card"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
            <SlidersHorizontal className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
              <span>Cross-Agent Drift &amp; Batch Apply</span>
              {driftReport && (
                <span
                  data-testid="fleet-drift-summary-text"
                  className={`text-[11px] font-mono ${
                    (driftReport.driftedAgentsCount ?? 0) > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {(driftReport.driftedAgentsCount ?? 0) > 0
                    ? `${driftReport.driftedAgentsCount} drifted · ${driftReport.totalDriftFields} field(s)`
                    : 'All agents aligned'}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Compare shared policy across all four agents, preview diffs, and batch-apply or auto-repair drift.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="fleet-check-drift-btn"
            onClick={() => void handleCheckDrift()}
            disabled={checking}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking...' : 'Check Drift'}</span>
          </button>

          {driftedAgents.length > 0 && !isReadOnly && (
            <button
              type="button"
              data-testid="fleet-repair-drift-btn"
              disabled={applying}
              onClick={() =>
                void handleApplyBatch(driftedAgents.map((a) => a.agentId as AgentId))
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>Auto-Repair Drift ({driftedAgents.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {expanded ? 'Hide Controls' : 'Configure Batch'}
          </button>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {expanded && (
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">EverOS Base URL</span>
              <input
                type="text"
                value={baseline.everosUrl}
                disabled={isReadOnly}
                onChange={(e) => setBaseline((prev) => ({ ...prev, everosUrl: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Default Provider</span>
              <select
                value={baseline.provider}
                disabled={isReadOnly}
                onChange={(e) => setBaseline((prev) => ({ ...prev, provider: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px]"
              >
                <option value="openrouter">openrouter</option>
                <option value="anthropic">anthropic</option>
                <option value="openai">openai</option>
                <option value="google">google</option>
                <option value="ollama">ollama</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Timeout (sec)</span>
              <input
                type="number"
                min={5}
                max={600}
                value={baseline.timeoutSeconds}
                disabled={isReadOnly}
                onChange={(e) =>
                  setBaseline((prev) => ({
                    ...prev,
                    timeoutSeconds: Math.max(5, Math.min(600, Number(e.target.value) || 60)),
                  }))
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px]"
              />
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 cursor-pointer self-end">
              <input
                type="checkbox"
                checked={baseline.sandboxMode}
                disabled={isReadOnly}
                onChange={(e) => setBaseline((prev) => ({ ...prev, sandboxMode: e.target.checked }))}
              />
              <span className="text-[11px] font-medium">Sandbox Isolation</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 cursor-pointer self-end">
              <input
                type="checkbox"
                checked={baseline.webhookAlerts}
                disabled={isReadOnly}
                onChange={(e) => setBaseline((prev) => ({ ...prev, webhookAlerts: e.target.checked }))}
              />
              <span className="text-[11px] font-medium">Webhook Alerts</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-slate-500">Targets:</span>
              {SUPPORTED_AGENT_IDS.map((id) => {
                const active = selectedAgents.includes(id);
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleAgent(id)}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono border cursor-pointer transition-colors ${
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {id}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="fleet-batch-dryrun-btn"
                disabled={applying || selectedAgents.length === 0}
                onClick={() => void handleDryRunBatch()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>Dry-Run Diff</span>
              </button>
              <button
                type="button"
                data-testid="fleet-batch-apply-btn"
                disabled={isReadOnly || applying || selectedAgents.length === 0}
                onClick={() => void handleApplyBatch()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{applying ? 'Applying...' : `Batch Apply (${selectedAgents.length})`}</span>
              </button>
            </div>
          </div>

          {driftReport?.agents && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2">
              {driftReport.agents.map((ag) => (
                <div
                  key={ag.agentId}
                  className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                    ag.inSync
                      ? 'border-emerald-200 dark:border-emerald-500/25 bg-emerald-50/50 dark:bg-emerald-950/15'
                      : 'border-amber-200 dark:border-amber-500/35 bg-amber-50/50 dark:bg-amber-950/15'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono font-semibold">
                    <span className="truncate">{ag.agentId}</span>
                    <span className={ag.inSync ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                      {ag.inSync ? 'sync' : `${ag.driftCount} drift`}
                    </span>
                  </div>
                  {ag.diffs.length > 0 && (
                    <ul className="space-y-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                      {ag.diffs.map((d) => (
                        <li key={d.field} className="truncate">
                          {d.field}: {String(d.actual)} → {String(d.expected)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}

          {previewResult?.results && (
            <div
              data-testid="fleet-batch-result-panel"
              className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5"
            >
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                {previewResult.dryRun ? 'Dry-Run Preview' : 'Batch Apply Complete'} · {previewResult.appliedCount ?? 0} agent(s) impacted
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px] font-mono">
                  <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-1 pr-3">Agent</th>
                      <th className="py-1 pr-3">Status</th>
                      <th className="py-1">Diffs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {previewResult.results.map((r) => (
                      <tr key={r.agentId}>
                        <td className="py-1 pr-3 font-semibold">{r.agentId}</td>
                        <td className="py-1 pr-3">
                          {r.applied ? 'Applied' : r.changed ? 'Would change' : 'No change'}
                        </td>
                        <td className="py-1 text-slate-600 dark:text-slate-300">
                          {r.changes.length === 0
                            ? '—'
                            : r.changes.map((c) => `${c.field}: ${String(c.before)}→${String(c.after)}`).join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
