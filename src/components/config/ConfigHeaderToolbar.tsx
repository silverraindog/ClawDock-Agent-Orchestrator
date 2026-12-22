import React from 'react';
import {
  BookmarkCheck,
  History,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Sliders,
  Undo2,
  Upload,
} from 'lucide-react';
import type { AgentId } from '../../types';

export interface ConfigHeaderToolbarProps {
  agentId: AgentId;
  agentName: string;
  fileName: string;
  isSaving: boolean;
  saveDisabled: boolean;
  isReadOnly?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  undoCount?: number;
  redoCount?: number;
  isDirty?: boolean;
  dirtyCount?: number;
  onUndo?: () => void;
  onRedo?: () => void;
  onResetToSaved?: () => void;
  onInjectConfig?: (agentId: AgentId) => Promise<void> | void;
  onSaveLastKnownGoodCheckpoint?: (agentId?: AgentId, note?: string) => void;
  onResetDefaults: () => void;
  onSaveFile: () => void;
  onSaveAndApply: () => void;
}

export const ConfigHeaderToolbar: React.FC<ConfigHeaderToolbarProps> = ({
  agentId,
  agentName,
  fileName,
  isSaving,
  saveDisabled,
  isReadOnly = false,
  canUndo = false,
  canRedo = false,
  undoCount = 0,
  redoCount = 0,
  isDirty = false,
  dirtyCount = 0,
  onUndo,
  onRedo,
  onResetToSaved,
  onInjectConfig,
  onSaveLastKnownGoodCheckpoint,
  onResetDefaults,
  onSaveFile,
  onSaveAndApply,
}) => {
  return (
    <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Sliders className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <h2 className="text-lg font-bold text-slate-900 dark:text-white truncate">
            {agentName} Configuration
          </h2>
          <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700">
            {fileName}
          </span>
          {isDirty && (
            <span
              data-testid="config-dirty-indicator"
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300 tabular-nums"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
              <span>{dirtyCount > 0 ? `${dirtyCount} unsaved` : 'Unsaved'}</span>
            </span>
          )}
          {isReadOnly && (
            <span
              data-testid="config-readonly-badge"
              className="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
            >
              Read-Only Viewer
            </span>
          )}
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
          Configure LLM provider, Mixture-of-Agents routing, chat channels, sandbox security, and native files.
        </p>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {(onUndo || onRedo) && (
          <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 overflow-hidden shrink-0">
            {onUndo && (
              <button
                type="button"
                data-testid="config-undo-btn"
                onClick={onUndo}
                disabled={!canUndo}
                title={canUndo ? `Undo last change (${undoCount} available) — Ctrl/Cmd+Z` : 'Nothing to undo'}
                aria-label="Undo configuration edit"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Undo</span>
                {undoCount > 0 && (
                  <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {undoCount}
                  </span>
                )}
              </button>
            )}
            {onUndo && onRedo && (
              <span className="w-px h-5 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
            )}
            {onRedo && (
              <button
                type="button"
                data-testid="config-redo-btn"
                onClick={onRedo}
                disabled={!canRedo}
                title={canRedo ? `Redo change (${redoCount} available) — Ctrl/Cmd+Shift+Z` : 'Nothing to redo'}
                aria-label="Redo configuration edit"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Redo</span>
                {redoCount > 0 && (
                  <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {redoCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}

        {onResetToSaved && (
          <button
            type="button"
            data-testid="config-reset-saved-btn"
            onClick={onResetToSaved}
            disabled={!isDirty}
            title={isDirty ? 'Revert editor to last saved config (undoable)' : 'Editor matches saved config'}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white dark:bg-slate-800 hover:bg-amber-50 dark:hover:bg-slate-700 text-amber-700 dark:text-amber-300 border border-amber-300/70 dark:border-amber-500/35 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            <span>Reset to Saved</span>
          </button>
        )}

        {onInjectConfig && (
          <button
            type="button"
            onClick={() => onInjectConfig(agentId)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-cyan-700 dark:text-cyan-300 border border-cyan-300 dark:border-cyan-500/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Inject from Container</span>
          </button>
        )}

        {onSaveLastKnownGoodCheckpoint && (
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => onSaveLastKnownGoodCheckpoint(agentId, 'Pinned from ConfigTab')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookmarkCheck className="w-3.5 h-3.5" />
            <span>Pin Checkpoint</span>
          </button>
        )}

        <button
          type="button"
          disabled={isReadOnly}
          onClick={onResetDefaults}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Defaults</span>
        </button>

        <button
          type="button"
          onClick={onSaveFile}
          disabled={saveDisabled}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-indigo-400/60 dark:border-indigo-500/40 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Save File</span>
        </button>

        <button
          type="button"
          id="save-and-apply-config-btn"
          onClick={onSaveAndApply}
          disabled={saveDisabled}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-600/25 disabled:opacity-50 transition-all whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isSaving ? 'Saving...' : 'Save & Apply to Agent'}</span>
        </button>
      </div>
    </div>
  );
};
