import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, GitCompare, RotateCcw, ShieldAlert } from 'lucide-react';
import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../../types';
import {
  computeConfigDiff,
  getLatestConfigSnapshot,
  unwrapConfigSnapshot,
} from '../../utils/configDiff';

interface ConfigDiffRollbackBarProps {
  agentId: AgentId;
  currentConfig: AgentFullConfig;
  lastKnownGoodSnapshot?: LastKnownGoodConfigSnapshot | null;
  isDirty?: boolean;
  isReadOnly?: boolean;
  onRestoreConfig?: (snapshotConfig: AgentFullConfig, label: string) => void;
  onResetToSaved?: () => void;
}

/**
 * Compact pre-apply config diff bar showing changed paths (with secrets masked)
 * before saving, plus one-click rollback to the previous snapshot or last-known-good checkpoint.
 */
export const ConfigDiffRollbackBar: React.FC<ConfigDiffRollbackBarProps> = ({
  agentId,
  currentConfig,
  lastKnownGoodSnapshot,
  isDirty = false,
  isReadOnly = false,
  onRestoreConfig,
  onResetToSaved,
}) => {
  const [expanded, setExpanded] = useState(false);

  const latestSnapshot = useMemo(() => {
    const stored = getLatestConfigSnapshot(agentId);
    if (stored) {
      return {
        label: stored.label || 'Previous saved snapshot',
        createdAt: stored.createdAt,
        config: stored.config,
      };
    }
    const unwrapped = unwrapConfigSnapshot(lastKnownGoodSnapshot);
    if (unwrapped) {
      return {
        label: lastKnownGoodSnapshot?.note || 'Last known good checkpoint',
        createdAt: lastKnownGoodSnapshot?.timestamp,
        config: unwrapped,
      };
    }
    return null;
  }, [agentId, lastKnownGoodSnapshot, currentConfig]);

  const diffs = useMemo(() => {
    if (!latestSnapshot?.config) return [];
    return computeConfigDiff(latestSnapshot.config, currentConfig);
  }, [latestSnapshot, currentConfig]);

  if (!isDirty && diffs.length === 0) return null;

  const sensitiveCount = diffs.filter((d) => d.sensitive).length;

  return (
    <div
      data-testid="config-diff-rollback-bar"
      className="rounded-xl border border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-950/25 p-3.5 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <GitCompare className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="text-xs font-bold text-slate-900 dark:text-white">
            {diffs.length > 0
              ? `${diffs.length} pending field change${diffs.length === 1 ? '' : 's'} vs. ${latestSnapshot?.label}`
              : 'Unsaved configuration changes'}
          </span>
          {sensitiveCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
              <ShieldAlert className="w-3 h-3" />
              {sensitiveCount} secret{sensitiveCount === 1 ? '' : 's'} masked
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {diffs.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {expanded ? 'Hide diff' : 'Preview diff'}
            </button>
          )}
          {!isReadOnly && (latestSnapshot?.config || onResetToSaved) && (
            <button
              type="button"
              data-testid="config-quick-rollback-btn"
              onClick={() => {
                if (onResetToSaved && isDirty) {
                  onResetToSaved();
                } else if (latestSnapshot?.config && onRestoreConfig) {
                  onRestoreConfig(latestSnapshot.config, latestSnapshot.label);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-800 dark:text-amber-200 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Rollback
            </button>
          )}
        </div>
      </div>

      {expanded && diffs.length > 0 && (
        <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-100 dark:divide-slate-900">
          {diffs.slice(0, 40).map((entry) => (
            <div key={entry.path} className="px-3 py-2 text-[11px] font-mono grid grid-cols-1 md:grid-cols-12 gap-1 md:gap-2 items-start">
              <div className="md:col-span-4 font-semibold text-slate-800 dark:text-slate-200 truncate" title={entry.path}>
                <span
                  className={`mr-1.5 px-1 py-0.2 rounded text-[9px] uppercase ${
                    entry.kind === 'added'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : entry.kind === 'removed'
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                  }`}
                >
                  {entry.kind}
                </span>
                {entry.path}
              </div>
              <div className="md:col-span-4 text-rose-700 dark:text-rose-300 break-all">
                - {entry.before}
              </div>
              <div className="md:col-span-4 text-emerald-700 dark:text-emerald-300 break-all">
                + {entry.after}
              </div>
            </div>
          ))}
          {diffs.length > 40 && (
            <div className="px-3 py-1.5 text-[10px] text-slate-500 text-center">
              Showing first 40 of {diffs.length} changed fields.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
