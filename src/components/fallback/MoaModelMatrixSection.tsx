import React from 'react';
import {
  HardDrive,
  Link2,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AgentFullConfig, MoAConfig } from '../../types';
import { PROVIDER_ALIASES } from './fallbackCatalog';

export interface LiveModelOption {
  value: string;
  label: string;
  tag?: string;
}

export interface MoaModelMatrixSectionProps {
  config: AgentFullConfig;
  moaConfig: MoAConfig;
  isMoaEnabled: boolean;
  currentAggregator: string;
  currentProposers: string[];
  providerMapping: Record<string, string>;
  customEndpointUrls: Record<string, string>;
  liveModelsMap: Record<string, LiveModelOption[]>;
  loadingAlias: Record<string, boolean>;
  newProposerInput: string;
  selectedNewAlias: string;
  showEndpointOverrides: boolean;
  onChangeNewProposerInput: (value: string) => void;
  onChangeSelectedNewAlias: (alias: string) => void;
  onToggleEndpointOverrides: () => void;
  onApplyPreset: (
    preset: 'all-local' | 'all-openrouter' | 'hybrid' | 'auto-detect' | 'recommended-moe'
  ) => void;
  onQueryLiveModels: (aliasId: string) => void | Promise<void>;
  onInferAliasForModel: (modelName: string) => string;
  onGetResolvedUrl: (aliasId: string) => string;
  onUpdateModelAlias: (modelName: string, alias: string) => void;
  onUpdateAggregatorModel: (newModel: string) => void;
  onAddProposerModel: (modelVal?: string, aliasVal?: string) => void;
  onRemoveProposerModel: (modelToRemove: string) => void;
  onReplaceProposerModel: (index: number, previousModel: string, nextModel: string, aliasKey: string) => void;
  onUpdateCustomEndpoint: (aliasId: string, url: string) => void;
}

export const MoaModelMatrixSection: React.FC<MoaModelMatrixSectionProps> = ({
  isMoaEnabled,
  currentAggregator,
  currentProposers,
  customEndpointUrls,
  liveModelsMap,
  loadingAlias,
  newProposerInput,
  selectedNewAlias,
  showEndpointOverrides,
  onChangeNewProposerInput,
  onChangeSelectedNewAlias,
  onToggleEndpointOverrides,
  onApplyPreset,
  onQueryLiveModels,
  onInferAliasForModel,
  onGetResolvedUrl,
  onUpdateModelAlias,
  onUpdateAggregatorModel,
  onAddProposerModel,
  onRemoveProposerModel,
  onReplaceProposerModel,
  onUpdateCustomEndpoint,
}) => {
  const aggregatorAlias = onInferAliasForModel(currentAggregator);

  return (
    <div className={`space-y-6 transition-opacity ${isMoaEnabled ? 'opacity-100' : 'opacity-60 pointer-events-auto'}`}>
      {/* Header & Explanation */}
      <div className="p-5 rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-50 dark:from-indigo-950/30 via-white/80 dark:via-slate-900/80 to-slate-50/80 dark:to-slate-950/80 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-600/20 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400">
              <Link2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <span>Mixture of Agents (MoE / MoA) Live Model Matrix &amp; Provider Mapping</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                  Live Query &amp; Mixed Providers
                </span>
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Query live models directly from your chosen provider. Mix local LAN Ollama, OpenRouter, Anthropic, and OpenAI models that work well together in consensus.
              </p>
            </div>
          </div>

          {/* Quick Presets */}
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              id="moa-map-preset-recommended-btn"
              onClick={() => onApplyPreset('recommended-moe')}
              className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer shadow"
              title="Load tested MoE trio (Qwen Coder 7B, DeepSeek R1 8B, Gemma Soul) synced to Local Ollama"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>Recommended MoE Trio</span>
            </button>
            <button
              type="button"
              id="moa-map-preset-local-btn"
              onClick={() => onApplyPreset('all-local')}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 text-emerald-700 dark:text-emerald-300 hover:text-white border border-emerald-500/30 text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer"
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>All Local LAN</span>
            </button>
          </div>
        </div>
      </div>

      {/* 1. Aggregator Model Provider Mapping Card */}
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-indigo-400" />
            <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wide">
              1. Consensus Aggregator Model &amp; Provider
            </h4>
          </div>
          <button
            type="button"
            onClick={() => void onQueryLiveModels(aggregatorAlias)}
            className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 font-mono cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingAlias[aggregatorAlias] ? 'animate-spin' : ''}`} />
            <span>Query Live Models</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          <div className="md:col-span-5 space-y-1">
            <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">1. Select Provider</label>
            <select
              value={aggregatorAlias}
              onChange={(e) => {
                const newAlias = e.target.value;
                onUpdateModelAlias(currentAggregator, newAlias);
                void onQueryLiveModels(newAlias);
              }}
              className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
            >
              {PROVIDER_ALIASES.map((alias) => (
                <option key={`agg-alias-${alias.id}`} value={alias.id}>
                  {alias.label} ({alias.badge})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-7 space-y-1">
            <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>2. Select Live Model or Type Identifier</span>
              <span className="text-[10px] text-indigo-700 dark:text-indigo-300 font-mono">Synthesis Round</span>
            </label>
            <div className="flex gap-2">
              <select
                value={currentAggregator}
                onChange={(e) => onUpdateAggregatorModel(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
              >
                <option value={currentAggregator}>{currentAggregator} (Current)</option>
                {(liveModelsMap[aggregatorAlias] || []).map((m) => (
                  <option key={`live-agg-${m.value}`} value={m.value}>
                    {m.label} {m.tag ? `[${m.tag}]` : ''}
                  </option>
                ))}
                <option value="qwen2.5-coder:14b">qwen2.5-coder:14b (Recommended Synthesis)</option>
                <option value="claude-3-7-sonnet">claude-3-7-sonnet (Cloud Synthesis)</option>
                <option value="gpt-4o">gpt-4o (OpenAI Synthesis)</option>
              </select>
              <input
                type="text"
                value={currentAggregator}
                onChange={(e) => onUpdateAggregatorModel(e.target.value)}
                placeholder="Custom model..."
                className="w-36 px-2.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 2. Proposer Reference Models Provider Mapping Matrix */}
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wide">
              2. Proposer Reference Models Mapping Matrix ({currentProposers.length} Active)
            </h4>
          </div>
          <span className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">
            Diverse Draft Generation Round (Mixed Providers Supported)
          </span>
        </div>

        {/* Proposers List */}
        <div className="space-y-3">
          {currentProposers.map((proposerModel, index) => {
            const aliasKey = onInferAliasForModel(proposerModel);
            const aliasDef = PROVIDER_ALIASES.find((a) => a.id === aliasKey);
            const resolvedUrl = onGetResolvedUrl(aliasKey);
            const liveOptions = liveModelsMap[aliasKey] || [];

            return (
              <div
                key={`proposer-${proposerModel}-${index}`}
                className="p-3 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-300/70 dark:border-slate-700/70 hover:border-slate-400 dark:hover:border-slate-600 transition-colors space-y-2.5"
              >
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                  <div className="md:col-span-1 flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-mono text-[10px] flex items-center justify-center shrink-0">
                      {index + 1}
                    </span>
                  </div>

                  <div className="md:col-span-5">
                    <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mb-1 block">Provider</label>
                    <select
                      value={aliasKey}
                      onChange={(e) => {
                        const newAlias = e.target.value;
                        onUpdateModelAlias(proposerModel, newAlias);
                        void onQueryLiveModels(newAlias);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
                    >
                      {PROVIDER_ALIASES.map((alias) => (
                        <option key={`prop-${proposerModel}-${alias.id}`} value={alias.id}>
                          {alias.label} ({alias.badge})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-5">
                    <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mb-1 flex items-center justify-between">
                      <span>Model Identifier</span>
                      <button
                        type="button"
                        onClick={() => void onQueryLiveModels(aliasKey)}
                        className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                      >
                        Query Live
                      </button>
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={proposerModel}
                        onChange={(e) => onReplaceProposerModel(index, proposerModel, e.target.value, aliasKey)}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value={proposerModel}>{proposerModel}</option>
                        {liveOptions.map((m) => (
                          <option key={`live-prop-${m.value}`} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                        <option value="qwen2.5-coder:7b">qwen2.5-coder:7b</option>
                        <option value="deepseek-r1:8b">deepseek-r1:8b</option>
                        <option value="gemma4-soul:latest">gemma4-soul:latest</option>
                        <option value="claude-3-7-sonnet">claude-3-7-sonnet</option>
                      </select>
                    </div>
                  </div>

                  <div className="md:col-span-1 flex justify-end pt-4">
                    <button
                      type="button"
                      onClick={() => onRemoveProposerModel(proposerModel)}
                      className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      title="Remove proposer model"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600 dark:text-slate-400 pt-1 border-t border-slate-300/40 dark:border-slate-700/40 font-mono">
                  <div>
                    Endpoint: <span className="text-indigo-700 dark:text-indigo-300">{resolvedUrl}</span>
                  </div>
                  <div>
                    {aliasDef?.isLocal ? (
                      <span className="text-emerald-600 dark:text-emerald-400">Zero-Key LAN Ollama</span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">Cloud Gateway ({aliasDef?.id})</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Add New Proposer Model Row */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Add Compatible Proposer Model (Query Live Provider Catalog)</span>
          </label>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
            <div className="md:col-span-4">
              <select
                value={selectedNewAlias}
                onChange={(e) => {
                  const newAlias = e.target.value;
                  onChangeSelectedNewAlias(newAlias);
                  void onQueryLiveModels(newAlias);
                }}
                className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
              >
                {PROVIDER_ALIASES.map((alias) => (
                  <option key={`new-alias-${alias.id}`} value={alias.id}>
                    {alias.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-6">
              <div className="flex gap-2">
                <select
                  value={newProposerInput}
                  onChange={(e) => onChangeNewProposerInput(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value="">Select live model or type below...</option>
                  {(liveModelsMap[selectedNewAlias] || []).map((m) => (
                    <option key={`add-live-${m.value}`} value={m.value}>
                      {m.label} {m.tag ? `[${m.tag}]` : ''}
                    </option>
                  ))}
                  <option value="qwen2.5-coder:7b">qwen2.5-coder:7b (Recommended Coder)</option>
                  <option value="deepseek-r1:8b">deepseek-r1:8b (Recommended Reasoner)</option>
                  <option value="gemma4-soul:latest">gemma4-soul:latest (Recommended Persona)</option>
                  <option value="claude-3-7-sonnet">claude-3-7-sonnet (Cloud Proposer)</option>
                </select>
                <input
                  type="text"
                  value={newProposerInput}
                  onChange={(e) => onChangeNewProposerInput(e.target.value)}
                  placeholder="model name..."
                  className="w-36 px-2.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
            <div className="md:col-span-2">
              <button
                type="button"
                id="moa-add-proposer-btn"
                onClick={() => onAddProposerModel()}
                disabled={!newProposerInput.trim()}
                className="w-full px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Proposer</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Custom Provider Endpoint Overrides (Collapsible) */}
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/50 space-y-3">
        <button
          type="button"
          onClick={onToggleEndpointOverrides}
          className="w-full flex items-center justify-between text-left text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Customize Provider Alias Endpoint URLs &amp; LAN IPs</span>
          </span>
          <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-mono">
            {showEndpointOverrides ? 'Hide Overrides ▲' : 'Show Overrides ▼'}
          </span>
        </button>

        {showEndpointOverrides && (
          <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800 animate-fadeIn">
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Configure custom IP addresses, port forwardings, or reverse proxy endpoints for each provider alias:
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {PROVIDER_ALIASES.map((alias) => (
                <div key={`custom-url-${alias.id}`} className="space-y-1">
                  <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span>{alias.label}</span>
                    <span className="text-slate-500">{alias.id}</span>
                  </label>
                  <input
                    type="text"
                    value={customEndpointUrls[alias.id] || alias.defaultBaseUrl}
                    onChange={(e) => onUpdateCustomEndpoint(alias.id, e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
