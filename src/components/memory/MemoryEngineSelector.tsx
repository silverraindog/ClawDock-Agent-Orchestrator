import React from 'react';
import { Brain, FileText, HardDrive, Layers, RotateCcw, Server } from 'lucide-react';
import type { AgentId, MemoryBackend } from '../../types';
import { MEMORY_BACKEND_META, MEMORY_BACKEND_ORDER } from './memoryBackendCatalog';

interface MemoryEngineSelectorProps {
  agentLabel: string;
  selectedAgentId: AgentId;
  activeBackend: MemoryBackend;
  onSelectEngine: (engineId: MemoryBackend) => void;
  onResetEnginePreset: () => void;
}

export const MemoryEngineSelector: React.FC<MemoryEngineSelectorProps> = ({
  agentLabel,
  selectedAgentId,
  activeBackend,
  onSelectEngine,
  onResetEnginePreset,
}) => {
  return (
    <div className="lg:col-span-5 bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Storage Engine</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Select how {agentLabel || selectedAgentId} persists long-term context.
          </p>
        </div>
        <button
          type="button"
          data-testid="reset-memory-preset-btn"
          onClick={onResetEnginePreset}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
          title="Fill recommended path and endpoint defaults for the selected engine"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Engine Defaults</span>
        </button>
      </div>

      <div className="space-y-2 pt-1">
        {MEMORY_BACKEND_ORDER.map((engineId) => {
          const meta = MEMORY_BACKEND_META[engineId];
          const isSelected = activeBackend === engineId;
          const Icon =
            engineId === 'everos'
              ? Brain
              : engineId === 'sqlite'
                ? HardDrive
                : engineId === 'chroma'
                  ? Layers
                  : engineId === 'redis'
                    ? Server
                    : FileText;
          return (
            <button
              key={engineId}
              type="button"
              data-testid={`memory-engine-option-${engineId}`}
              onClick={() => onSelectEngine(engineId)}
              className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer space-y-1.5 ${
                isSelected
                  ? 'bg-indigo-600/15 border-indigo-500/60 text-slate-900 dark:text-white'
                  : 'bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">{meta.label}</span>
                </div>
                <code
                  className={`text-[10px] font-mono shrink-0 ${
                    isSelected ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-500'
                  }`}
                >
                  {engineId}
                </code>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">{meta.tagline}</p>
              <div className="text-[10px] text-slate-500 font-mono">{meta.highlights.join(' · ')}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
