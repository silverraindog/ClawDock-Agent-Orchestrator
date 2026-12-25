import React, { useId, useRef } from 'react';
import { AlertTriangle, Save, Trash2, ArrowRightLeft, X } from 'lucide-react';
import type { ConfigDiffEntry } from '../utils/configDiff';
import { useModalEscape } from '../utils/useModalEscape';

export interface UnsavedChangesModalProps {
  isOpen: boolean;
  currentAgentName: string;
  targetAgentName: string;
  changedEntries: ConfigDiffEntry[];
  onCancel: () => void;
  onKeepDraftAndSwitch: () => void;
  onDiscardAndSwitch: () => void;
  onSaveAndSwitch: () => void;
}

export const UnsavedChangesModal: React.FC<UnsavedChangesModalProps> = ({
  isOpen,
  currentAgentName,
  targetAgentName,
  changedEntries,
  onCancel,
  onKeepDraftAndSwitch,
  onDiscardAndSwitch,
  onSaveAndSwitch,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(isOpen, onCancel, false, dialogRef);

  if (!isOpen) return null;

  const preview = changedEntries.slice(0, 6);
  const remaining = Math.max(0, changedEntries.length - preview.length);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      data-testid="unsaved-changes-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClick={onCancel}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-amber-500/30 bg-white dark:bg-slate-900 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-start justify-between gap-3 p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                Unsaved changes on {currentAgentName}
              </h3>
              <p id={descId} className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                You have{' '}
                <span className="font-mono font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                  {changedEntries.length}
                </span>{' '}
                unsaved {changedEntries.length === 1 ? 'change' : 'changes'} before switching to{' '}
                <strong className="text-slate-800 dark:text-slate-200">{targetAgentName}</strong>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close unsaved changes dialog"
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-3 overflow-y-auto flex-1">
          {preview.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/75 divide-y divide-slate-200/70 dark:divide-slate-800/70 text-[11px] font-mono">
              {preview.map((entry) => (
                <div
                  key={entry.path}
                  className="flex items-center justify-between gap-2 px-3 py-1.5"
                >
                  <span className="text-slate-800 dark:text-slate-200 truncate">{entry.path}</span>
                  <span
                    className={`text-[10px] uppercase tracking-wider shrink-0 px-1.5 py-0.5 rounded ${
                      entry.kind === 'added'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : entry.kind === 'removed'
                        ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {entry.kind}
                  </span>
                </div>
              ))}
              {remaining > 0 && (
                <div className="px-3 py-1.5 text-[10px] text-slate-600 dark:text-slate-400 font-sans">
                  +{remaining} more modified {remaining === 1 ? 'field' : 'fields'}
                </div>
              )}
            </div>
          )}
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            Choose to review and save now, discard back to the last saved configuration, or switch while keeping this draft in memory.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 shrink-0">
          <button
            type="button"
            data-testid="unsaved-cancel-btn"
            onClick={onCancel}
            className="px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 cursor-pointer transition-colors"
          >
            Stay
          </button>
          <button
            type="button"
            data-testid="unsaved-discard-btn"
            onClick={onDiscardAndSwitch}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-rose-800 dark:text-rose-200 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 cursor-pointer transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Discard &amp; Switch</span>
          </button>
          <button
            type="button"
            data-testid="unsaved-keep-draft-btn"
            onClick={onKeepDraftAndSwitch}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-indigo-500/40 cursor-pointer transition-colors"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            <span>Keep Draft &amp; Switch</span>
          </button>
          <button
            type="button"
            data-testid="unsaved-save-btn"
            onClick={onSaveAndSwitch}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 cursor-pointer transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save &amp; Switch</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default UnsavedChangesModal;
