import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  X,
} from 'lucide-react';
import { getApiAuthHeaders } from '../../utils/api/core';
import { copyTextToClipboard } from '../../utils/clipboard';
import { useModalEscape } from '../../utils/useModalEscape';

export interface OpenClawDoctorReview {
  token: string;
  backup?: string | null;
  output?: unknown;
}

export interface OpenClawDoctorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  autoStartPreview?: boolean;
  isReadOnly?: boolean;
  variant?: 'inline' | 'modal';
  onAddToast?: (type: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string' && data.detail.trim()) return data.detail;
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
    if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  } catch {
    // Fall back to HTTP status text
  }
  return res.statusText ? `${fallback} (${res.status} ${res.statusText})` : `${fallback} (${res.status})`;
}

export const OpenClawDoctorDrawer: React.FC<OpenClawDoctorDrawerProps> = ({
  isOpen,
  onClose,
  autoStartPreview = false,
  isReadOnly = false,
  variant = 'inline',
  onAddToast,
}) => {
  const [review, setReview] = useState<OpenClawDoctorReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<'preview' | 'apply' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useModalEscape(isOpen && variant === 'modal', onClose, false, dialogRef);

  const runPreview = useCallback(async () => {
    setActionBusy('preview');
    setError(null);
    setResultMessage(null);
    setConfirmApply(false);
    try {
      const res = await fetch('/api/openclaw/repair/doctor/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res, 'OpenClaw doctor preview failed');
        setError(msg);
        onAddToast?.('error', 'OpenClaw Doctor Failed', msg);
        return;
      }
      const data = await res.json();
      setReview({
        token: String(data?.token || ''),
        backup: data?.backup ?? null,
        output: data?.output ?? data,
      });
      onAddToast?.('info', 'OpenClaw Doctor Preview Ready', 'Review findings before applying repairs.');
    } catch (err: any) {
      const msg = err?.message || 'Unable to reach OpenClaw doctor endpoint.';
      setError(msg);
      onAddToast?.('error', 'OpenClaw Doctor Unreachable', msg);
    } finally {
      setActionBusy(null);
    }
  }, [onAddToast]);

  const loadCurrent = useCallback(async (startPreviewIfEmpty: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/openclaw/repair/doctor/current', {
        headers: { Accept: 'application/json', ...getApiAuthHeaders() },
        cache: 'no-store',
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res, 'Unable to check pending OpenClaw doctor review');
        setError(msg);
        return;
      }
      const data = await res.json();
      const existing = data?.review;
      if (existing && typeof existing.token === 'string') {
        setReview(existing);
      } else if (startPreviewIfEmpty && !isReadOnly) {
        await runPreview();
      } else {
        setReview(null);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to reach OpenClaw doctor endpoint.');
    } finally {
      setLoading(false);
    }
  }, [isReadOnly, runPreview]);

  useEffect(() => {
    if (!isOpen) return;
    void loadCurrent(autoStartPreview);
  }, [isOpen, autoStartPreview, loadCurrent]);

  const handleApply = async () => {
    if (!review?.token || isReadOnly) return;
    setActionBusy('apply');
    setError(null);
    try {
      const res = await fetch('/api/openclaw/repair/doctor/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ token: review.token, confirmed: true }),
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res, 'OpenClaw doctor apply failed');
        setError(msg);
        onAddToast?.('error', 'Doctor Repair Failed', msg);
        return;
      }
      const data = await res.json();
      setReview(null);
      setConfirmApply(false);
      const summary =
        typeof data?.message === 'string'
          ? data.message
          : 'Approved OpenClaw doctor fixes have been applied.';
      setResultMessage(summary);
      onAddToast?.('success', 'OpenClaw Doctor Applied', summary);
    } catch (err: any) {
      const msg = err?.message || 'Failed to apply OpenClaw doctor fixes.';
      setError(msg);
      onAddToast?.('error', 'Doctor Repair Failed', msg);
    } finally {
      setActionBusy(null);
    }
  };

  const handleCancelReview = async () => {
    if (!review?.token || isReadOnly) return;
    setActionBusy('cancel');
    setError(null);
    try {
      const res = await fetch('/api/openclaw/repair/doctor/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ token: review.token }),
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res, 'OpenClaw doctor cancel failed');
        setError(msg);
        return;
      }
      setReview(null);
      setConfirmApply(false);
      setResultMessage('Pending OpenClaw doctor review cancelled.');
      onAddToast?.('info', 'Doctor Review Cancelled', 'No fixes were applied.');
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel OpenClaw doctor review.');
    } finally {
      setActionBusy(null);
    }
  };

  const formattedOutput = review
    ? typeof review.output === 'string'
      ? review.output
      : JSON.stringify(review.output ?? {}, null, 2)
    : '';

  const handleCopyReport = () => {
    if (!formattedOutput) return;
    void copyTextToClipboard(formattedOutput).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    });
  };

  if (!isOpen) return null;

  const panelContent = (
    <div
      data-testid="openclaw-doctor-drawer"
      className={`rounded-2xl border border-emerald-500/30 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden ${
        variant === 'modal' ? 'w-full max-w-2xl max-h-[90vh] flex flex-col' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-emerald-50/70 dark:bg-emerald-950/20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 shrink-0">
            <Stethoscope className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white">
              OpenClaw Doctor Diagnostics &amp; Repair
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Preview a backup-protected diagnostic report before applying fixes to the OpenClaw container.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close OpenClaw doctor drawer"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 space-y-4 overflow-y-auto flex-1">
        {isReadOnly && (
          <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>Viewer operators can inspect pending doctor reports, but cannot run previews or apply fixes.</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap">{error}</span>
          </div>
        )}

        {resultMessage && (
          <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{resultMessage}</span>
          </div>
        )}

        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <RefreshCw className="w-4 h-4 animate-spin" />
            Checking OpenClaw doctor status...
          </div>
        ) : review ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                Pending review ready for approval
              </span>
              {review.backup && (
                <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate max-w-sm" title={review.backup}>
                  Backup: {review.backup}
                </span>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Doctor Report Output</span>
                <button
                  type="button"
                  onClick={handleCopyReport}
                  className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <pre className="p-3 rounded-xl bg-slate-950 text-slate-200 border border-slate-800 text-[11px] font-mono overflow-x-auto max-h-64 whitespace-pre-wrap">
                {formattedOutput || 'No findings returned.'}
              </pre>
            </div>

            {confirmApply && !isReadOnly && (
              <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-100 space-y-2">
                <p className="font-semibold">Confirm applying approved OpenClaw doctor repairs?</p>
                <p className="text-[11px] opacity-90">
                  This sends explicit approval with the active review token and modifies the OpenClaw container state using the backup created above.
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="openclaw-doctor-confirm-apply-btn"
                    onClick={() => void handleApply()}
                    disabled={actionBusy !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {actionBusy === 'apply' ? 'Applying...' : 'Confirm & Apply Fixes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmApply(false)}
                    disabled={actionBusy !== null}
                    className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                  >
                    Back
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="py-6 text-center space-y-2">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              No pending OpenClaw doctor review is currently active.
            </p>
            <p className="text-[11px] text-slate-500">
              Running a preview snapshots OpenClaw configuration and generates a JSON diagnostic report via the orchestrator backend.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="openclaw-doctor-preview-btn"
            onClick={() => void runPreview()}
            disabled={isReadOnly || actionBusy !== null || Boolean(review)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${actionBusy === 'preview' ? 'animate-spin' : ''}`} />
            {actionBusy === 'preview' ? 'Running Preview...' : 'Run Doctor Preview'}
          </button>

          {review && !confirmApply && (
            <button
              type="button"
              data-testid="openclaw-doctor-apply-btn"
              onClick={() => setConfirmApply(true)}
              disabled={isReadOnly || actionBusy !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Apply Repairs
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {review && (
            <button
              type="button"
              data-testid="openclaw-doctor-cancel-btn"
              onClick={() => void handleCancelReview()}
              disabled={isReadOnly || actionBusy !== null}
              className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {actionBusy === 'cancel' ? 'Cancelling...' : 'Cancel Review'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );

  if (variant === 'modal') {
    return (
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={onClose}
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm"
      >
        <div onClick={(e) => e.stopPropagation()} className="w-full max-w-2xl">
          {panelContent}
        </div>
      </div>
    );
  }

  return panelContent;
};

export default OpenClawDoctorDrawer;
