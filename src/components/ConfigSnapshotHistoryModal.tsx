import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Clock, History, RotateCcw, ShieldCheck, Trash2, X } from 'lucide-react';
import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../types';
import {
  computeConfigDiff,
  deleteConfigSnapshot,
  loadConfigSnapshots,
  unwrapConfigSnapshot,
  type ConfigSnapshotRecord,
} from '../utils/configDiff';
import { useModalEscape } from '../utils/useModalEscape';
import { ConfigDiffViewer } from './ConfigDiffViewer';

export interface ConfigSnapshotHistoryModalProps {
  isOpen: boolean;
  agentId: AgentId;
  agentName: string;
  currentConfig: AgentFullConfig;
  lastKnownGood?: LastKnownGoodConfigSnapshot | null;
  /** Optional override primarily for SSR/tests; otherwise reads localStorage for agentId. */
  initialSnapshots?: ConfigSnapshotRecord[];
  onClose: () => void;
  onRestoreSnapshot: (restoredConfig: AgentFullConfig, label: string) => void;
}

interface SnapshotListItem {
  id: string;
  label: string;
  createdAt: string;
  config: AgentFullConfig;
  source: 'history' | 'lkg';
  deletable: boolean;
}

function formatTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const ConfigSnapshotHistoryModal: React.FC<ConfigSnapshotHistoryModalProps> = ({
  isOpen,
  agentId,
  agentName,
  currentConfig,
  lastKnownGood,
  initialSnapshots,
  onClose,
  onRestoreSnapshot,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  const [records, setRecords] = useState<ConfigSnapshotRecord[]>(() =>
    initialSnapshots ?? loadConfigSnapshots(agentId)
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const loaded = initialSnapshots ?? loadConfigSnapshots(agentId);
    setRecords(loaded);
    setSelectedId(loaded[0]?.id ?? (lastKnownGood ? 'lkg-pinned' : null));
  }, [isOpen, agentId, initialSnapshots, lastKnownGood]);

  const items = useMemo<SnapshotListItem[]>(() => {
    const list: SnapshotListItem[] = records.map((rec) => ({
      id: rec.id,
      label: rec.label || 'Pre-save snapshot',
      createdAt: rec.createdAt,
      config: rec.config,
      source: 'history',
      deletable: true,
    }));

    const lkgCfg = unwrapConfigSnapshot(lastKnownGood);
    if (lkgCfg) {
      const lkgJson = JSON.stringify(lkgCfg);
      const alreadyPresent = list.some((item) => {
        try {
          return JSON.stringify(item.config) === lkgJson;
        } catch {
          return false;
        }
      });
      if (!alreadyPresent) {
        list.push({
          id: 'lkg-pinned',
          label: 'Last Known Good Snapshot',
          createdAt: lastKnownGood?.timestamp || lastKnownGood?.displayTime || 'Saved baseline',
          config: lkgCfg,
          source: 'lkg',
          deletable: false,
        });
      }
    }
    return list;
  }, [records, lastKnownGood]);

  if (!isOpen) return null;

  const activeItem = items.find((item) => item.id === selectedId) || items[0] || null;
  const diffEntries = activeItem ? computeConfigDiff(currentConfig, activeItem.config) : [];

  const handleDelete = (snapshotId: string) => {
    const next = deleteConfigSnapshot(agentId, snapshotId);
    setRecords(next);
    if (selectedId === snapshotId) {
      setSelectedId(next[0]?.id ?? (lastKnownGood ? 'lkg-pinned' : null));
    }
  };

  const handleRestore = () => {
    if (!activeItem) return;
    const cloned = unwrapConfigSnapshot(activeItem.config);
    if (!cloned) return;
    onRestoreSnapshot(cloned, activeItem.label);
    onClose();
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      data-testid="snapshot-history-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-center justify-between gap-3 p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 shrink-0">
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white truncate">
                Snapshot History — {agentName}
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Up to 6 pre-save snapshots are retained per agent. Restoring loads into the editor without restarting.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close snapshot history"
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[270px_1fr] divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800 overflow-hidden">
          <div className="overflow-y-auto p-3 space-y-1.5 bg-slate-50/75 dark:bg-slate-950/40">
            {items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-5 text-center space-y-1.5">
                <Clock className="w-5 h-5 text-slate-500 mx-auto" />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">No snapshots yet</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  ClawDock captures your previous configuration automatically before each save.
                </p>
              </div>
            ) : (
              items.map((item) => {
                const selected = activeItem?.id === item.id;
                const modelName = item.config?.model?.model || 'unknown model';
                return (
                  <div
                    key={item.id}
                    className={`group flex items-start justify-between gap-2 rounded-xl border p-2.5 transition-colors ${
                      selected
                        ? 'bg-indigo-600/15 border-indigo-400/50'
                        : 'bg-white/80 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`snapshot-item-${item.id}`}
                      onClick={() => setSelectedId(item.id)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        {item.source === 'lkg' ? (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {item.label}
                        </span>
                      </div>
                      <div className="mt-1 text-[10px] font-mono text-indigo-700 dark:text-indigo-300 truncate">
                        {modelName}
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500 font-mono">
                        {formatTimestamp(item.createdAt)}
                      </div>
                    </button>
                    {item.deletable && (
                      <button
                        type="button"
                        data-testid={`snapshot-delete-${item.id}`}
                        onClick={() => handleDelete(item.id)}
                        aria-label={`Delete snapshot ${item.label}`}
                        className="p-1 rounded-lg text-slate-500 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-500/10 opacity-75 group-hover:opacity-100 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="overflow-y-auto p-4 space-y-3">
            {activeItem ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="text-slate-600 dark:text-slate-400">Previewing restore: </span>
                    <strong className="text-slate-900 dark:text-white font-semibold">{activeItem.label}</strong>
                  </div>
                  <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                    Current → Snapshot ({diffEntries.length}{' '}
                    {diffEntries.length === 1 ? 'difference' : 'differences'})
                  </span>
                </div>
                <ConfigDiffViewer entries={diffEntries} />
              </>
            ) : (
              <div className="h-full min-h-[180px] flex items-center justify-center text-xs text-slate-500">
                Select a snapshot to inspect masked field differences before restoring.
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 sm:px-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 cursor-pointer transition-colors"
          >
            Close
          </button>
          <button
            type="button"
            data-testid="snapshot-restore-btn"
            disabled={!activeItem || diffEntries.length === 0}
            onClick={handleRestore}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{diffEntries.length === 0 && activeItem ? 'Matches Current' : 'Restore to Editor'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConfigSnapshotHistoryModal;
