import React, { useMemo } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  RefreshCw,
  ScrollText,
  ShieldCheck,
} from 'lucide-react';
import type { AgentFullConfig, AgentId, AgentInfo } from '../types';
import { runConfigPreflight } from '../utils/configPreflight';

interface FleetPreflightMatrixProps {
  agents: AgentInfo[];
  configs: Partial<Record<AgentId, AgentFullConfig>>;
  onSelectAgentTab: (agentId: AgentId, tab: string) => void;
  onRefresh?: () => void;
}

const FLEET_ORDER: AgentId[] = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];

export const FleetPreflightMatrix: React.FC<FleetPreflightMatrixProps> = ({
  agents,
  configs,
  onSelectAgentTab,
  onRefresh,
}) => {
  const rows = useMemo(() => {
    return FLEET_ORDER.map((id) => {
      const info = agents.find((a) => a.id === id);
      const report = runConfigPreflight(id, configs[id] || {}, { source: 'client' });
      const topIssue = report.blockers[0] || report.warnings[0] || null;
      return {
        id,
        name: info?.name || id,
        status: info?.status || 'stopped',
        report,
        topIssue,
      };
    });
  }, [agents, configs]);

  const totalBlockers = rows.reduce((sum, r) => sum + r.report.blockers.length, 0);
  const totalWarnings = rows.reduce((sum, r) => sum + r.report.warnings.length, 0);
  const healthyCount = rows.filter((r) => r.report.ok).length;

  return (
    <section
      data-testid="fleet-preflight-matrix"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 p-4 sm:p-5 space-y-4 shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div
            className={`p-2 rounded-xl border ${
              totalBlockers > 0
                ? 'bg-rose-500/10 border-rose-500/25 text-rose-600 dark:text-rose-400'
                : totalWarnings > 0
                ? 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Fleet Pre-flight Matrix</h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
              {healthyCount}/4 clean · {totalWarnings} warning{totalWarnings === 1 ? '' : 's'} ·{' '}
              {totalBlockers} blocker{totalBlockers === 1 ? '' : 's'}
            </p>
          </div>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Re-check Fleet</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {rows.map(({ id, name, status, report, topIssue }) => {
          const cardTone =
            report.blockers.length > 0
              ? 'border-rose-500/35 bg-rose-50 dark:bg-rose-950/20'
              : report.warnings.length > 0
              ? 'border-amber-500/30 bg-amber-50 dark:bg-amber-950/15'
              : 'border-emerald-500/25 bg-emerald-50 dark:bg-emerald-950/10';
          return (
            <div
              key={id}
              data-testid={`fleet-card-${id}`}
              className={`rounded-xl border p-3 flex flex-col justify-between gap-2.5 ${cardTone}`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{name}</span>
                  {report.blockers.length > 0 ? (
                    <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                  ) : report.warnings.length > 0 ? (
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-600 dark:text-slate-400">
                  <span className="uppercase">{status}</span>
                  <span>·</span>
                  <span>{report.blockers.length} block</span>
                  <span>·</span>
                  <span>{report.warnings.length} warn</span>
                </div>
                <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug line-clamp-2 min-h-[2.4em]">
                  {topIssue ? topIssue.message : 'Config passes all pre-flight checks.'}
                </p>
              </div>
              <div className="flex items-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => onSelectAgentTab(id, 'config')}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-white/90 dark:bg-slate-900/90 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300/80 dark:border-slate-700/80 transition-colors cursor-pointer"
                >
                  <FileCode2 className="w-3 h-3" />
                  <span>Config</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSelectAgentTab(id, 'agent-logs')}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-white/90 dark:bg-slate-900/90 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300/80 dark:border-slate-700/80 transition-colors cursor-pointer"
                >
                  <ScrollText className="w-3 h-3" />
                  <span>Logs</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default FleetPreflightMatrix;
