import React from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { PreflightReport } from '../utils/configPreflight';

interface ConfigPreflightPanelProps {
  report: PreflightReport;
  compact?: boolean;
}

export const ConfigPreflightPanel: React.FC<ConfigPreflightPanelProps> = ({
  report,
  compact = false,
}) => {
  const blockerCount = report.blockers.length;
  const warningCount = report.warnings.length;
  const passCount = report.checks.filter((c) => c.severity === 'pass').length;

  const headerTone =
    blockerCount > 0
      ? 'border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
      : warningCount > 0
      ? 'border-amber-500/30 bg-amber-50 dark:bg-amber-950/25 text-amber-800 dark:text-amber-200'
      : 'border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/25 text-emerald-800 dark:text-emerald-200';

  const visibleChecks = compact
    ? [...report.blockers, ...report.warnings]
    : report.checks;

  return (
    <div
      data-testid="config-preflight-panel"
      className={`rounded-xl border p-3 space-y-2.5 ${headerTone}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {blockerCount > 0 ? (
            <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          ) : warningCount > 0 ? (
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          )}
          <span className="text-xs font-semibold truncate">
            {blockerCount > 0
              ? `Pre-flight Blocked (${blockerCount} issue${blockerCount === 1 ? '' : 's'})`
              : warningCount > 0
              ? `Pre-flight Ready with ${warningCount} warning${warningCount === 1 ? '' : 's'}`
              : 'Pre-flight Checks Passed'}
          </span>
        </div>
        <span className="text-[10px] font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
          {passCount} pass · {warningCount} warn · {blockerCount} block
        </span>
      </div>

      {visibleChecks.length > 0 && (
        <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
          {visibleChecks.map((check) => (
            <li
              key={check.id}
              data-testid={`preflight-check-${check.id}`}
              className="flex items-start gap-2 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 px-2.5 py-1.5 text-[11px]"
            >
              {check.severity === 'blocker' ? (
                <AlertOctagon className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : check.severity === 'warning' ? (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {check.label}
                  {check.field ? (
                    <code className="ml-1.5 text-[10px] font-mono text-slate-600 dark:text-slate-400">
                      {check.field}
                    </code>
                  ) : null}
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-snug">{check.message}</p>
                {check.remediation && check.severity !== 'pass' && (
                  <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-snug">
                    Fix: {check.remediation}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default ConfigPreflightPanel;
