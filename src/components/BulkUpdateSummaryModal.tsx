import React, { useId, useRef } from 'react';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { SystemUpdateItem } from '../types';
import { useModalEscape } from '../utils/useModalEscape';

interface BulkUpdateSummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  updates: SystemUpdateItem[];
}

export const BulkUpdateSummaryModal: React.FC<BulkUpdateSummaryModalProps> = ({ isOpen, onClose, updates }) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);
  if (!isOpen) return null;

  const successful = updates.filter(u => u.status === 'up_to_date');
  const failed = updates.filter(u => u.status === 'error');

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4 shadow-xl"
      >
        <div className="flex justify-between items-center">
          <h2 id={titleId} className="text-lg font-bold text-slate-900 dark:text-white">Bulk Update Summary</h2>
          <button type="button" onClick={onClose} aria-label="Close bulk update summary" className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="w-5 h-5" /> <span>{successful.length} successfully updated</span></div>
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400"><AlertCircle className="w-5 h-5" /> <span>{failed.length} failed components</span></div>
          {failed.length > 0 && (
            <div className="text-xs text-slate-600 dark:text-slate-400 mt-2 p-2 bg-slate-100 dark:bg-slate-800 rounded">
              Rollback actions have been initiated for failed components.
            </div>
          )}
        </div>
        <button type="button" onClick={onClose} className="w-full py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-500 transition-colors cursor-pointer">Close</button>
      </div>
    </div>
  );
};
