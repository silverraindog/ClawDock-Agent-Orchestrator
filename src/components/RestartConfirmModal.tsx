import React, { useId, useRef } from 'react';
import { Terminal, X } from 'lucide-react';
import type { AgentId } from '../types';
import { useModalEscape } from '../utils/useModalEscape';

export interface RestartConfirmationState {
  isOpen: boolean;
  agentId: AgentId;
  agentName: string;
  containerName: string;
  command: string;
}

export interface RestartConfirmModalProps {
  state: RestartConfirmationState | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const RestartConfirmModal: React.FC<RestartConfirmModalProps> = ({
  state,
  onCancel,
  onConfirm,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const isOpen = Boolean(state?.isOpen);
  useModalEscape(isOpen, onCancel, false, dialogRef);

  if (!state?.isOpen) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onCancel}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl animate-in zoom-in-95 duration-200"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white/90 dark:bg-slate-900/90">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
              <Terminal className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white">
                Confirm Container Restart
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">Explicit verification of target container</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close restart confirmation modal"
            onClick={onCancel}
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            You are about to restart container{' '}
            <strong className="text-indigo-700 dark:text-indigo-300 font-mono">{state.agentName}</strong>. Please verify
            the exact command below before sending to the Docker daemon:
          </p>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Target Agent:</span>
              <span className="text-slate-900 dark:text-white font-semibold">{state.agentName}</span>
            </div>
            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Container Name:</span>
              <code className="text-indigo-600 dark:text-indigo-400 font-mono font-bold">{state.containerName}</code>
            </div>
            <div className="pt-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400 font-medium block mb-1">
                Docker Daemon Command:
              </span>
              <div className="bg-white dark:bg-slate-900 border border-indigo-500/30 rounded-lg p-2.5 font-mono text-xs text-indigo-700 dark:text-indigo-300 select-all">
                {state.command}
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            id="confirm-execute-restart-btn"
            onClick={onConfirm}
            className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 shadow-lg shadow-indigo-600/30 flex items-center gap-1.5 cursor-pointer transition-all"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Execute Restart</span>
          </button>
        </div>
      </div>
    </div>
  );
};
