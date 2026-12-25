import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  GitCompare,
  History,
  Save,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import type { AgentFullConfig, AgentId, LastKnownGoodConfigSnapshot } from '../../types';
import { runConfigPreflight } from '../../utils/configPreflight';
import {
  computeConfigDiff,
  loadConfigSnapshots,
  unwrapConfigSnapshot,
  type ConfigDiffEntry,
  type ConfigSnapshotRecord,
} from '../../utils/configDiff';
import { useModalEscape } from '../../utils/useModalEscape';
import { ConfigPreflightPanel } from '../ConfigPreflightPanel';
import { ConfigDiffViewer } from '../ConfigDiffViewer';

export interface PreSaveValidationModalProps {
  isOpen: boolean;
  agentId: AgentId;
  agentName: string;
  nextConfig: Partial<AgentFullConfig>;
  baselineConfig?: LastKnownGoodConfigSnapshot | ConfigSnapshotRecord | Partial<AgentFullConfig> | null;
  isContainerRunning: boolean;
  restartContainer: boolean;
  onClose: () => void;
  onSave: (options: { restartContainer: boolean; checkpointLabel?: string }) => void;
}

export const PreSaveValidationModal: React.FC<PreSaveValidationModalProps> = ({
  isOpen,
  agentId,
  agentName,
  nextConfig,
  baselineConfig,
  isContainerRunning,
  restartContainer: initialRestartContainer,
  onClose,
  onSave,
}) => {
  const modalId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [restartContainer, setRestartContainer] = useState(initialRestartContainer);
  const [selectedBaselineId, setSelectedBaselineId] = useState<string>('last-saved');
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [showSnapshotsList, setShowSnapshotsList] = useState(false);

  useModalEscape(isOpen, onClose, false, dialogRef);

  useEffect(() => {
    if (!isOpen) return;
    setRestartContainer(initialRestartContainer);
    setSelectedBaselineId('last-saved');
    setCheckpointLabel('');
  }, [isOpen, initialRestartContainer]);

  const snapshots = useMemo(() => loadConfigSnapshots(agentId), [agentId]);

  const effectiveBaseline = useMemo(() => {
    if (selectedBaselineId === 'last-saved') {
      return unwrapConfigSnapshot(baselineConfig) || {};
    }
    const found = snapshots.find((s) => s.id === selectedBaselineId);
    return found ? unwrapConfigSnapshot(found) || {} : unwrapConfigSnapshot(baselineConfig) || {};
  }, [selectedBaselineId, baselineConfig, snapshots]);

  const preflightReport = useMemo(
    () => runConfigPreflight(agentId, nextConfig, { source: 'client' }),
    [agentId, nextConfig]
  );

  const configDiff = useMemo(
    () => computeConfigDiff(effectiveBaseline, nextConfig),
    [effectiveBaseline, nextConfig]
  );

  if (!isOpen) return null;

  const hasBlockers = !preflightReport.canProceed;
  const willRestart = Boolean(restartContainer && isContainerRunning);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${modalId}-title`}
      onClick={onClose}
    >
      <div
        id="pre-save-validation-modal"
        data-testid="pre-save-validation-modal"
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl animate-in zoom-in-95"
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white/90 dark:bg-slate-900/90 shrink-0">
          <div className="flex items-center gap-2.5">
            <div
              className={`p-2 rounded-xl border ${
                hasBlockers
                  ? 'bg-rose-500/10 border-rose-500/25 text-rose-600 dark:text-rose-400'
                  : willRestart
                  ? 'bg-amber-500/10 border-amber-500/20 text-amber-600 dark:text-amber-400'
                  : 'bg-indigo-500/10 border-indigo-500/25 text-indigo-600 dark:text-indigo-400'
              }`}
            >
              {hasBlockers || willRestart ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 id={`${modalId}-title`} className="text-sm font-bold text-slate-900 dark:text-white">
                Pre-save Validation Gate &amp; Snapshot Compare
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Review pre-flight readiness and config drift for {agentName} before applying to disk.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pre-save validation modal"
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
          {/* Baseline & Restart Options Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 block">
                Compare Draft Against Baseline:
              </label>
              <select
                aria-label="Compare Draft Against Baseline"
                data-testid="pre-save-baseline-select"
                value={selectedBaselineId}
                onChange={(e) => setSelectedBaselineId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200"
              >
                <option value="last-saved">Last Saved Baseline</option>
                {snapshots.map((snap) => (
                  <option key={snap.id} value={snap.id}>
                    {snap.label} ({new Date(snap.createdAt).toLocaleTimeString([], { hour12: false })})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 block">
                Optional Checkpoint Label:
              </label>
              <div className="relative">
                <Tag className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  data-testid="pre-save-checkpoint-input"
                  value={checkpointLabel}
                  onChange={(e) => setCheckpointLabel(e.target.value)}
                  placeholder="e.g. Pre-upgrade v2 checkpoint"
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            </div>
          </div>

          {/* Running container restart toggle */}
          {isContainerRunning && (
            <div className="flex items-center justify-between p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/35">
              <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Restart running container on save?</span>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="pre-save-restart-toggle"
                aria-checked={restartContainer}
                onClick={() => setRestartContainer((prev) => !prev)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                  restartContainer ? 'bg-amber-600 border-amber-500' : 'bg-slate-300 dark:bg-slate-700 border-transparent'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                    restartContainer ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          )}

          <ConfigPreflightPanel report={preflightReport} />
          <ConfigDiffViewer entries={configDiff} />
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="pre-save-confirm-btn"
            disabled={hasBlockers}
            onClick={() => {
              onSave({
                restartContainer,
                checkpointLabel: checkpointLabel.trim() || undefined,
              });
              onClose();
            }}
            className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 shadow-md shadow-indigo-600/35 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{hasBlockers ? 'Resolve Blockers to Proceed' : 'Confirm & Save Changes'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default PreSaveValidationModal;
