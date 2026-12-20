import React from 'react';
import { GitCompare, History, Lock } from 'lucide-react';
import { ConfigDiffEntry, formatConfigDiffSummary } from '../utils/configDiff';

interface ConfigDiffViewerProps {
  entries: ConfigDiffEntry[];
  onRollback?: () => void;
  rollbackLabel?: string;
  onOpenHistory?: () => void;
}

export const ConfigDiffViewer: React.FC<ConfigDiffViewerProps> = ({
  entries,
  onRollback,
  rollbackLabel = 'Rollback to Last Snapshot',
  onOpenHistory,
}) => {
  return (
    <div
      data-testid="config-diff-viewer"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70">
        <div className="flex items-center gap-2 min-w-0">
          <GitCompare className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
            Side-by-Side Changes
          </span>
          <span className="text-[10px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
            ({formatConfigDiffSummary(entries)})
          </span>
        </div>
        {(onRollback || onOpenHistory) && (
          <div className="flex items-center gap-1.5">
            {onOpenHistory && (
              <button
                type="button"
                data-testid="config-diff-history-btn"
                onClick={onOpenHistory}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold text-indigo-800 dark:text-indigo-200 bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30 transition-colors cursor-pointer"
              >
                <History className="w-3 h-3" />
                <span>Browse History</span>
              </button>
            )}
            {onRollback && (
              <button
                type="button"
                data-testid="config-diff-rollback-btn"
                onClick={onRollback}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold text-amber-800 dark:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 transition-colors cursor-pointer"
              >
                <History className="w-3 h-3" />
                <span>{rollbackLabel}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400">
          Pending configuration matches the last known saved snapshot.
        </div>
      ) : (
        <div className="max-h-40 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70 text-[11px] font-mono">
          <div className="grid grid-cols-[1.2fr_1fr_1fr] gap-2 px-3 py-1.5 bg-white/75 dark:bg-slate-900/40 text-[10px] uppercase tracking-wider text-slate-500 font-sans font-semibold">
            <span>Field</span>
            <span>Before</span>
            <span>After</span>
          </div>
          {entries.slice(0, 30).map((entry) => (
            <div
              key={entry.path}
              className="grid grid-cols-[1.2fr_1fr_1fr] gap-2 px-3 py-1.5 items-start"
            >
              <span className="text-slate-700 dark:text-slate-300 break-all inline-flex items-center gap-1">
                <span>{entry.path}</span>
                {entry.sensitive && (
                  <Lock className="w-2.5 h-2.5 text-slate-500 shrink-0" aria-label="Masked secret" />
                )}
              </span>
              <span
                className={`break-all px-1.5 py-0.5 rounded ${
                  entry.kind === 'added'
                    ? 'text-slate-500'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                }`}
              >
                {entry.before}
              </span>
              <span
                className={`break-all px-1.5 py-0.5 rounded ${
                  entry.kind === 'removed'
                    ? 'text-slate-500'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {entry.after}
              </span>
            </div>
          ))}
          {entries.length > 30 && (
            <div className="px-3 py-1.5 text-[10px] text-slate-600 dark:text-slate-400 font-sans">
              +{entries.length - 30} more changed fields
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ConfigDiffViewer;
