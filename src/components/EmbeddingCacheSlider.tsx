import React from 'react';
import { Cpu } from 'lucide-react';
import { AgentId, MemoryBackend } from '../types';

export interface EmbeddingCacheSliderProps {
  value?: number;
  onChange: (nextSizeMb: number) => void;
  agentId: AgentId;
  memoryBackend: MemoryBackend;
  min?: number;
  max?: number;
  step?: number;
}

const CACHE_PRESETS_MB = [32, 64, 128, 256, 512, 1024];

export function getRecommendedEmbeddingCacheMb(agentId: AgentId, memoryBackend: MemoryBackend): number {
  if (agentId === 'zeroclaw') return 64;
  if (memoryBackend === 'everos') return 256;
  if (agentId === 'picoclaw') return 128;
  return 256;
}

export function formatCacheCapacityLabel(sizeMb: number): string {
  if (sizeMb >= 1024) {
    const gb = sizeMb / 1024;
    return `${Number.isInteger(gb) ? gb.toFixed(0) : gb.toFixed(2)} GB`;
  }
  return `${sizeMb} MB`;
}

export const EmbeddingCacheSlider: React.FC<EmbeddingCacheSliderProps> = ({
  value,
  onChange,
  agentId,
  memoryBackend,
  min = 16,
  max = 2048,
  step = 16,
}) => {
  const recommended = getRecommendedEmbeddingCacheMb(agentId, memoryBackend);
  const clampedValue = Math.max(
    min,
    Math.min(max, Math.round((value ?? recommended) / step) * step || recommended)
  );
  const pct = Math.max(0, Math.min(100, ((clampedValue - min) / (max - min)) * 100));

  const tierLabel =
    clampedValue <= 64
      ? 'Edge Minimal'
      : clampedValue <= 256
      ? 'Balanced HNSW'
      : clampedValue <= 768
      ? 'High Recall'
      : 'Full Index Cache';

  const contextScopeLabel =
    agentId === 'zeroclaw' && memoryBackend === 'everos'
      ? 'ZeroClaw + EverOS Vector Cache'
      : agentId === 'zeroclaw'
      ? 'ZeroClaw Vector Embedding Cache'
      : 'EverOS Vector Embedding Cache';

  return (
    <div
      data-testid="embedding-cache-slider-card"
      className="sm:col-span-2 p-4 rounded-xl bg-slate-50/90 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-800 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <label
            htmlFor="memory-embedding-cache-slider"
            className="text-xs font-semibold text-slate-900 dark:text-white truncate"
          >
            Vector Embedding Cache Size (MB)
          </label>
          <span className="text-[10px] font-mono text-slate-600 dark:text-slate-400 hidden sm:inline">
            · {contextScopeLabel}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
            {tierLabel}
          </span>
          <output
            htmlFor="memory-embedding-cache-slider"
            data-testid="embedding-cache-size-value"
            className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/35 text-xs font-mono font-semibold tabular-nums text-indigo-800 dark:text-indigo-200"
          >
            {clampedValue} MB
          </output>
        </div>
      </div>

      <div className="space-y-2">
        <div className="relative flex items-center">
          <input
            id="memory-embedding-cache-slider"
            data-testid="embedding-cache-range-input"
            type="range"
            min={min}
            max={max}
            step={step}
            value={clampedValue}
            aria-label="Vector embedding cache size in megabytes"
            aria-valuetext={`${clampedValue} megabytes`}
            onChange={(e) => {
              const parsed = parseInt(e.target.value, 10);
              if (Number.isFinite(parsed)) {
                onChange(Math.max(min, Math.min(max, parsed)));
              }
            }}
            className="w-full h-2 rounded-lg appearance-none cursor-pointer accent-indigo-500 bg-slate-100 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/60"
          />
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 tabular-nums">
          <span>{min} MB (Minimal RAM · {Math.round(pct)}%)</span>
          <span>
            {formatCacheCapacityLabel(clampedValue)} allocated (~{Math.round(clampedValue * 160).toLocaleString()} cached vectors)
          </span>
          <span>{formatCacheCapacityLabel(max)}</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
        <div className="flex items-center gap-1.5 flex-wrap">
          {CACHE_PRESETS_MB.map((presetMb) => {
            const active = clampedValue === presetMb;
            return (
              <button
                key={presetMb}
                type="button"
                data-testid={`embedding-cache-preset-${presetMb}`}
                onClick={() => onChange(presetMb)}
                className={`px-2 py-1 rounded-md text-[10px] font-mono tabular-nums transition-colors cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                }`}
              >
                {presetMb >= 1024 ? '1 GB' : `${presetMb} MB`}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="embedding-cache-recommended-btn"
          onClick={() => onChange(recommended)}
          className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:text-indigo-800 dark:hover:text-indigo-200 transition-colors cursor-pointer whitespace-nowrap"
        >
          Recommended ({recommended} MB)
        </button>
      </div>
    </div>
  );
};

export default EmbeddingCacheSlider;
