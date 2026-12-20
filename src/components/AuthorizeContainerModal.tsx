import React, { useEffect } from 'react';
import { AlertTriangle, Bell, BellOff, Info, Save, ShieldCheck, X } from 'lucide-react';
import { AgentId } from '../types';
import { PreflightReport } from '../utils/configPreflight';
import { ConfigDiffEntry, SaveReviewReason } from '../utils/configDiff';
import { ConfigPreflightPanel } from './ConfigPreflightPanel';
import { ConfigDiffViewer } from './ConfigDiffViewer';

export interface SaveConfirmationState {
  isOpen: boolean;
  restartContainer: boolean;
  isContainerRunning?: boolean;
  reviewReason?: SaveReviewReason;
  manualNativeContent?: string;
  agentId: AgentId;
  agentName: string;
  model: string;
  provider: string;
  containerId?: string;
  webhookNotificationsEnabled: boolean;
  preflightReport?: PreflightReport;
  configDiff?: ConfigDiffEntry[];
}

interface AuthorizeContainerModalProps {
  state: SaveConfirmationState;
  onClose: () => void;
  onToggleWebhookNotifications: (enabled: boolean) => void;
  onSaveFileOnly: () => void;
  onAuthorizeAndExecute: () => void;
  preflightReport?: PreflightReport;
  configDiff?: ConfigDiffEntry[];
  onRollbackConfig?: () => void;
  onOpenHistory?: () => void;
}

export const AuthorizeContainerModal: React.FC<AuthorizeContainerModalProps> = ({
  state,
  onClose,
  onToggleWebhookNotifications,
  onSaveFileOnly,
  onAuthorizeAndExecute,
  preflightReport,
  configDiff,
  onRollbackConfig,
  onOpenHistory,
}) => {
  useEffect(() => {
    if (!state?.isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [state?.isOpen, onClose]);

  if (!state?.isOpen) return null;

  const webhookEnabled = Boolean(state.webhookNotificationsEnabled);
  const activeReport = preflightReport ?? state.preflightReport;
  const activeDiff = configDiff ?? state.configDiff;
  const hasBlockers = Boolean(activeReport && !activeReport.canProceed);
  const isRunning = state.isContainerRunning ?? true;
  const willRestart = Boolean(state.restartContainer && isRunning);
  const statusLabel = isRunning ? (willRestart ? 'RUNNING' : 'SAVE ONLY') : 'STOPPED';
  const statusBadgeClass = willRestart
    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
    : isRunning
    ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25'
    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="authorize-container-modal-title"
      onClick={onClose}
    >
      <div
        id="authorize-container-config-card"
        data-testid="authorize-container-config-card"
        onClick={(event) => event.stopPropagation()}
        className="group/auth-card bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-400/60 focus-within:border-indigo-400/60 rounded-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-2xl hover:shadow-[0_0_32px_rgba(99,102,241,0.28)] hover:scale-[1.01] transition-[transform,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none motion-reduce:hover:scale-100 animate-in zoom-in-95"
      >
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white/90 dark:bg-slate-900/90 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-xl border ${
              hasBlockers
                ? 'bg-rose-500/10 border-rose-500/25'
                : willRestart
                ? 'bg-amber-500/10 border-amber-500/20'
                : 'bg-indigo-500/10 border-indigo-500/25'
            }`}>
              {willRestart || hasBlockers ? (
                <AlertTriangle className={`w-5 h-5 ${hasBlockers ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`} />
              ) : (
                <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              )}
            </div>
            <div>
              <h3 id="authorize-container-modal-title" className="text-sm font-bold text-slate-900 dark:text-white">
                {willRestart ? 'Authorize Container Configuration Change' : 'Review Configuration Before Saving'}
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                {willRestart
                  ? 'Explicit user authorization required for active container'
                  : 'Verify pre-flight checks and changes before writing to disk'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authorization modal"
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            {willRestart ? (
              <>
                The container for <strong className="text-slate-900 dark:text-white">{state.agentName}</strong> is currently{' '}
                <span
                  data-testid="authorize-container-status-badge"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border font-mono ${statusBadgeClass}`}
                >
                  {statusLabel}
                </span>
                . Applying these changes will execute container-side configuration commands and trigger a graceful restart.
              </>
            ) : !isRunning ? (
              <>
                The container for <strong className="text-slate-900 dark:text-white">{state.agentName}</strong> is currently{' '}
                <span
                  data-testid="authorize-container-status-badge"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border font-mono ${statusBadgeClass}`}
                >
                  {statusLabel}
                </span>
                . Saving writes the updated configuration to disk without starting or restarting the container.
              </>
            ) : (
              <>
                Saving <strong className="text-slate-900 dark:text-white">{state.agentName}</strong> in{' '}
                <span
                  data-testid="authorize-container-status-badge"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border font-mono ${statusBadgeClass}`}
                >
                  {statusLabel}
                </span>{' '}
                mode writes changes to disk without restarting the running container.
              </>
            )}
          </p>

          {/* Container Configuration Card */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 group-hover/auth-card:border-indigo-500/35 transition-colors duration-300 space-y-2.5">
            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Target Agent</span>
              <span className="text-indigo-700 dark:text-indigo-300 font-bold text-xs font-mono">
                {state.agentName}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Container ID</span>
              <code className="text-slate-700 dark:text-slate-300 font-mono text-[11px]">
                {state.containerId || state.agentId}
              </code>
            </div>

            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Target Model</span>
              <span className="font-mono text-slate-800 dark:text-slate-200 font-semibold">
                {state.model} <span className="text-slate-600 dark:text-slate-400">({state.provider})</span>
              </span>
            </div>

            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Execution Impact</span>
              <span className={`font-semibold text-[11px] ${willRestart ? 'text-amber-700 dark:text-amber-300' : 'text-indigo-700 dark:text-indigo-300'}`}>
                {willRestart ? 'Inject Config & Graceful Restart' : 'Save to Disk Only (No Restart)'}
              </span>
            </div>

            {/* Dedicated Webhook Notifications Toggle Switch */}
            <div className="flex items-center justify-between gap-3 pt-0.5">
              <label
                htmlFor="authorize-webhook-notifications-toggle"
                className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none"
              >
                {webhookEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
                <span>
                  <span className="font-medium text-slate-800 dark:text-slate-200 block">Webhook Notifications</span>
                  <span className="text-[11px] text-slate-600 dark:text-slate-400 block">
                    Send container &amp; agent event alerts to configured webhook channels
                  </span>
                </span>
              </label>

              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`text-[11px] font-mono font-semibold tabular-nums ${
                    webhookEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {webhookEnabled ? 'Enabled' : 'Disabled'}
                </span>
                <button
                  type="button"
                  role="switch"
                  id="authorize-webhook-notifications-toggle"
                  data-testid="authorize-webhook-notifications-toggle"
                  aria-checked={webhookEnabled}
                  aria-label="Enable or disable webhook notifications"
                  onClick={() => onToggleWebhookNotifications(!webhookEnabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-200 ease-out cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                    webhookEnabled
                      ? 'bg-indigo-600 border-indigo-400/70 shadow-[0_0_12px_rgba(99,102,241,0.45)]'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform duration-200 ease-out ${
                      webhookEnabled ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {activeReport && (
            <ConfigPreflightPanel report={activeReport} />
          )}

          {activeDiff && (
            <ConfigDiffViewer
              entries={activeDiff}
              onRollback={onRollbackConfig}
              onOpenHistory={onOpenHistory}
            />
          )}

          {willRestart && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-500/20 text-[11px] text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Active chat sessions and inference workers on this agent node may briefly reconnect during restart.
              </p>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            Cancel
          </button>
          {willRestart && (
            <button
              type="button"
              onClick={onSaveFileOnly}
              disabled={hasBlockers}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-indigo-500/40 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              title="Save configuration to disk without restarting the running container"
            >
              Save to File Only
            </button>
          )}
          <button
            type="button"
            id="confirm-authorize-container-btn"
            onClick={willRestart ? onAuthorizeAndExecute : onSaveFileOnly}
            disabled={hasBlockers}
            className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 hover:border-indigo-300 shadow-lg shadow-indigo-600/30 hover:shadow-[0_0_24px_rgba(129,140,248,0.65)] hover:scale-[1.03] active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-[transform,background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none motion-reduce:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/80"
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {hasBlockers
                ? 'Resolve Blockers First'
                : willRestart
                ? 'Authorize & Execute'
                : 'Save Configuration'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default AuthorizeContainerModal;
