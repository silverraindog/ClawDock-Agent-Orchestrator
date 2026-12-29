import React, { useMemo, useState } from 'react';
import { Clock, GitCompare, Trash2 } from 'lucide-react';
import {
  computePipelineStepDiff,
  type PipelineRunRecord,
} from '../../utils/pipelineHelpers';

interface PipelineRunHistoryPanelProps {
  runs: PipelineRunRecord[];
  onClear: () => void;
}

function formatRunTime(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

export const PipelineRunHistoryPanel: React.FC<PipelineRunHistoryPanelProps> = ({
  runs,
  onClear,
}) => {
  const [selectedId, setSelectedId] = useState<string>('');

  const selectedIdx = useMemo(() => {
    if (runs.length === 0) return -1;
    const found = runs.findIndex((r) => r.id === selectedId);
    return found >= 0 ? found : 0;
  }, [runs, selectedId]);

  const currentRun = selectedIdx >= 0 ? runs[selectedIdx] : null;
  const previousRun = selectedIdx >= 0 && selectedIdx + 1 < runs.length ? runs[selectedIdx + 1] : null;

  const diffs = useMemo(() => {
    if (!currentRun) return [];
    return computePipelineStepDiff(previousRun?.steps || [], currentRun.steps);
  }, [currentRun, previousRun]);

  if (runs.length === 0) {
    return null;
  }

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
          <GitCompare className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <span>Run History &amp; Step Diff ({runs.length})</span>
        </div>
        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Clear History</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden max-h-60 overflow-y-auto">
          {runs.map((run) => {
            const active = currentRun?.id === run.id;
            return (
              <button
                key={run.id}
                type="button"
                onClick={() => setSelectedId(run.id)}
                className={`w-full text-left px-3 py-2.5 transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-900 dark:text-slate-100'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{run.pipelineName}</div>
                  <div
                    className={`text-[10px] font-mono ${
                      active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {run.mode} · {run.steps.length} steps
                  </div>
                </div>
                <div
                  className={`text-[11px] font-mono tabular-nums flex items-center gap-1.5 shrink-0 ${
                    active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <span>{run.totalDurationMs}ms</span>
                  <span>·</span>
                  <Clock className="w-3 h-3" />
                  <span>{formatRunTime(run.executedAt)}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-7 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2 px-3 font-medium">Stage</th>
                <th className="py-2 px-3 font-medium">Diff</th>
                <th className="py-2 px-3 font-medium">Duration</th>
                <th className="py-2 px-3 font-medium">Delta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {diffs.map((d) => (
                <tr key={d.nodeId}>
                  <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                    {d.label}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] capitalize">
                    <span
                      className={
                        d.change === 'added'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : d.change === 'removed'
                            ? 'text-rose-700 dark:text-rose-400'
                            : d.change === 'changed'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {d.change}
                    </span>
                  </td>
                  <td className="py-2 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {d.nextDurationMs !== undefined ? `${d.nextDurationMs}ms` : '—'}
                  </td>
                  <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {previousRun
                      ? `${d.durationDeltaMs > 0 ? '+' : ''}${d.durationDeltaMs}ms`
                      : 'baseline'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
