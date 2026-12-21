import React from 'react';
import { BookmarkCheck, ExternalLink, Play, Trash2 } from 'lucide-react';
import type { ModelPresetSnapshot } from '../../types';

export interface PresetCatalogGridProps {
  presets: ModelPresetSnapshot[];
  onApplyPreset: (preset: ModelPresetSnapshot) => void;
  onDeletePreset?: (presetId: string) => void;
}

export const PresetCatalogGrid: React.FC<PresetCatalogGridProps> = ({
  presets,
  onApplyPreset,
  onDeletePreset,
}) => {
  return (
    <div data-testid="preset-catalog-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {(presets || []).map((preset) => (
        <div
          key={preset.id}
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between gap-4 shadow-sm hover:border-indigo-500/40 transition-all"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <BookmarkCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>{preset.name}</span>
              </h4>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                {preset.config.model?.provider || 'ollama'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {preset.description || 'Optimized model configuration preset for autonomous agent workloads.'}
            </p>
            <div className="pt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
              Model: <strong className="text-slate-800 dark:text-slate-200">{preset.config.model?.model || 'default'}</strong>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            {onDeletePreset && (
              <button
                type="button"
                onClick={() => onDeletePreset(preset.id)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
                title="Delete preset"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              data-testid={`apply-preset-${preset.id}`}
              onClick={() => onApplyPreset(preset)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer ml-auto"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>Apply Preset</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

export default PresetCatalogGrid;
