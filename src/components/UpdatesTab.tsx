import React, { useRef } from 'react';
import { VerifiedUpdatesTab } from './VerifiedUpdatesTab';
import { useModalEscape } from '../utils/useModalEscape';
import type { AgentId } from '../types';

export interface UpdatesTabProps {
  selectedAgentId: AgentId;
  isOpen?: boolean;
  onClose?: () => void;
}

export const UpdatesTab: React.FC<UpdatesTabProps> = ({ selectedAgentId, isOpen = true, onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(Boolean(isOpen && onClose), () => onClose?.(), false, dialogRef);
  if (!isOpen) return null;
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="System Updates"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
    >
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <VerifiedUpdatesTab selectedAgentId={selectedAgentId} />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="mt-4 px-4 py-2 bg-slate-200 dark:bg-slate-800 rounded-xl text-xs font-semibold"
          >
            Close
          </button>
        )}
      </div>
    </div>
  );
};

export default UpdatesTab;
