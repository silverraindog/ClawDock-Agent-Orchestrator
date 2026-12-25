import React, { useId, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useModalEscape } from '../utils/useModalEscape';

export interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

const SHORTCUT_GROUPS: Array<{ title: string; items: ShortcutItem[] }> = [
  {
    title: 'Navigation',
    items: [
      { keys: ['Ctrl / ⌘', 'K'], description: 'Open Quick Jump command palette' },
      { keys: ['1', '–', '4'], description: 'Switch active agent (outside text inputs)' },
      { keys: ['Alt', '1 – 4'], description: 'Switch active agent from anywhere' },
      { keys: ['?'], description: 'Open keyboard shortcuts overlay' },
    ],
  },
  {
    title: 'Editing & Backups',
    items: [
      { keys: ['Ctrl / ⌘', 'S'], description: 'Run pre-flight checks and save active agent config' },
      { keys: ['Ctrl / ⌘', 'Z'], description: 'Undo last configuration edit (outside text inputs)' },
      { keys: ['Ctrl / ⌘', 'Shift', 'Z'], description: 'Redo configuration edit (or Ctrl + Y)' },
      { keys: ['Ctrl / ⌘', 'Shift', 'H'], description: 'Open snapshot history and diff viewer' },
      { keys: ['Ctrl / ⌘', 'Shift', 'B'], description: 'Open portable config export & import' },
    ],
  },
  {
    title: 'Dialogs',
    items: [
      { keys: ['Esc'], description: 'Close the active modal or overlay' },
      { keys: ['Tab'], description: 'Cycle focus forward within the open dialog' },
      { keys: ['Shift', 'Tab'], description: 'Cycle focus backward within the open dialog' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ isOpen, onClose }) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  if (!isOpen) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="keyboard-shortcuts-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
              <Keyboard className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white">
                Keyboard Shortcuts
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">Quick navigation, saves, and agent switching</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close keyboard shortcuts modal"
            onClick={onClose}
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1.5 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                {group.title}
              </h4>
              <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
                {group.items.map((item) => (
                  <div
                    key={item.description}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-slate-700 dark:text-slate-300">{item.description}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((keyLabel, idx) => (
                        <React.Fragment key={`${item.description}-${idx}`}>
                          {keyLabel === '–' ? (
                            <span className="text-slate-500 text-[10px]">–</span>
                          ) : (
                            <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[10px] font-mono text-slate-800 dark:text-slate-200 shadow-sm">
                              {keyLabel}
                            </kbd>
                          )}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
