import React, { useCallback, useEffect, useId, useState } from 'react';
import { AlertOctagon, AlertTriangle, Info, X } from 'lucide-react';

export type ConfirmDialogTone = 'default' | 'warning' | 'danger';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmDialogTone;
  onConfirm: () => void | Promise<void>;
}

export interface ConfirmActionModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmDialogTone;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  isOpen,
  title,
  message,
  details,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'warning',
  busy = false,
  onConfirm,
  onCancel,
  testId = 'confirm-action-modal',
}) => {
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busy, onCancel]);

  if (!isOpen) return null;

  const iconWrapperClass =
    tone === 'danger'
      ? 'bg-rose-500/10 border-rose-500/25 text-rose-600 dark:text-rose-400'
      : tone === 'default'
      ? 'bg-indigo-500/10 border-indigo-500/25 text-indigo-600 dark:text-indigo-400'
      : 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400';

  const confirmBtnClass =
    tone === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 border-rose-400/50 text-white shadow-rose-600/25 focus-visible:ring-rose-400'
      : tone === 'default'
      ? 'bg-indigo-600 hover:bg-indigo-500 border-indigo-400/50 text-white shadow-indigo-600/25 focus-visible:ring-indigo-400'
      : 'bg-amber-600 hover:bg-amber-500 border-amber-400/50 text-white shadow-amber-600/25 focus-visible:ring-amber-400';

  const Icon = tone === 'danger' ? AlertOctagon : tone === 'default' ? Info : AlertTriangle;

  return (
    <div
      data-testid={testId}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      onClick={() => {
        if (!busy) onCancel();
      }}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-start justify-between gap-3 p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95">
          <div className="flex items-start gap-3 min-w-0">
            <div className={`p-2 rounded-xl border shrink-0 ${iconWrapperClass}`}>
              <Icon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                {title}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-3">
          <p id={messageId} className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
            {message}
          </p>
          {details && details.length > 0 && (
            <ul className="space-y-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-3 text-[11px] text-slate-700 dark:text-slate-300 list-disc list-inside">
              {details.map((item, idx) => (
                <li key={idx} className="leading-snug">
                  {item}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 sm:px-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <button
            type="button"
            data-testid={`${testId}-cancel`}
            disabled={busy}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-testid={`${testId}-confirm`}
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 rounded-xl text-xs font-bold border shadow-lg transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 ${confirmBtnClass}`}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export function useConfirmDialog(busy = false) {
  const [pending, setPending] = useState<ConfirmDialogOptions | null>(null);

  const openConfirm = useCallback((options: ConfirmDialogOptions) => {
    setPending(options);
  }, []);

  const closeConfirm = useCallback(() => {
    setPending(null);
  }, []);

  const handleConfirm = useCallback(() => {
    if (!pending || busy) return;
    const callback = pending.onConfirm;
    setPending(null);
    void callback();
  }, [pending, busy]);

  const confirmProps: ConfirmActionModalProps = {
    isOpen: Boolean(pending),
    title: pending?.title ?? '',
    message: pending?.message ?? '',
    details: pending?.details,
    confirmLabel: pending?.confirmLabel ?? 'Confirm',
    cancelLabel: pending?.cancelLabel ?? 'Cancel',
    tone: pending?.tone ?? 'warning',
    busy,
    onConfirm: handleConfirm,
    onCancel: closeConfirm,
  };

  return { openConfirm, closeConfirm, confirmProps };
}

export default ConfirmActionModal;
