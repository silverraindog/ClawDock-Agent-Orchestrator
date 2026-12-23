import React, { useState, useEffect } from 'react';
import {
  AlertCircle,
  Layers,
  Power,
} from 'lucide-react';
import { AgentFullConfig, AgentId, FallbackConfig } from '../types';
import { fetchProxyModels } from '../utils/apiBridge';

import {
  PROVIDER_ALIASES,
  FALLBACK_PROVIDER_OPTIONS,
  type ProviderAliasOption,
} from './fallback/fallbackCatalog';
import { FailoverConfigCard, type FallbackTestResult } from './fallback/FailoverConfigCard';
import { MoaModelMatrixSection, type LiveModelOption } from './fallback/MoaModelMatrixSection';

export { PROVIDER_ALIASES, FALLBACK_PROVIDER_OPTIONS, type ProviderAliasOption };

export interface AgentFallbackSettingsProps {
  config: AgentFullConfig;
  onChangeConfig: (newConfig: AgentFullConfig) => void;
  agentId?: AgentId;
  className?: string;
}

export const AgentFallbackSettings: React.FC<AgentFallbackSettingsProps> = ({
  config,
  onChangeConfig,
  agentId = 'hermes-agent',
  className = '',
}) => {
  const [newProposerInput, setNewProposerInput] = useState('');
  const [selectedNewAlias, setSelectedNewAlias] = useState('local-ollama');
  const [showEndpointOverrides, setShowEndpointOverrides] = useState(false);
  const [liveModelsMap, setLiveModelsMap] = useState<Record<string, LiveModelOption[]>>({});
  const [loadingAlias, setLoadingAlias] = useState<Record<string, boolean>>({});

  // Fallback / Failover state
  const [showFallbackApiKey, setShowFallbackApiKey] = useState(false);
  const [fallbackTesting, setFallbackTesting] = useState(false);
  const [fallbackTestResult, setFallbackTestResult] = useState<FallbackTestResult>({ status: 'untested' });

  const moaConfig = config.moa || {
    enabled: true,
    proposerModels: ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'],
    aggregatorModel: config.model.model || 'qwen2.5-coder:14b',
    rounds: 2,
    temperatureSpread: 0.3,
    consensusThreshold: 0.85,
  };

  const isMoaEnabled = moaConfig.enabled !== false;

  const fallbackConfig: FallbackConfig = {
    enabled: config.fallback?.enabled ?? false,
    strategy: config.fallback?.strategy || 'on_offline',
    fallbackProvider: config.fallback?.fallbackProvider || config.fallback?.provider || 'ollama',
    provider: config.fallback?.provider || config.fallback?.fallbackProvider || 'ollama',
    fallbackModel: config.fallback?.fallbackModel || config.fallback?.model || 'qwen2.5-coder:7b',
    model: config.fallback?.model || config.fallback?.fallbackModel || 'qwen2.5-coder:7b',
    baseUrl: config.fallback?.baseUrl || 'http://192.168.1.49:11434',
    apiKey: config.fallback?.apiKey || '',
    latencyThresholdMs: config.fallback?.latencyThresholdMs || 3000,
    useProxy: config.fallback?.useProxy ?? true,
    providerMapping: config.fallback?.providerMapping || config.providerMapping || {},
  };

  const [customEndpointUrls, setCustomEndpointUrls] = useState<Record<string, string>>({
    'local-ollama': config.model.baseUrl || 'http://192.168.1.49:11434',
    'local-vllm': 'http://127.0.0.1:8000/v1',
    'remote-openrouter': 'https://openrouter.ai/api/v1',
    'remote-openai': 'https://api.openai.com/v1',
    'remote-anthropic': 'https://api.anthropic.com/v1',
    'remote-gemini': 'https://generativelanguage.googleapis.com/v1beta',
    'remote-groq': 'https://api.groq.com/openai/v1',
    custom: 'http://localhost:8080/v1',
    ...(config.moa?.providerEndpoints || {}),
  });

  const providerMapping: Record<string, string> = {
    ...(config.moa?.providerMapping || {}),
    ...(config.providerMapping || {}),
  };

  const getResolvedUrl = (aliasId: string): string => {
    if (customEndpointUrls[aliasId]) return customEndpointUrls[aliasId];
    const found = PROVIDER_ALIASES.find((a) => a.id === aliasId);
    return found?.defaultBaseUrl || 'http://localhost:8080';
  };

  const queryLiveModelsForAlias = async (aliasId: string) => {
    setLoadingAlias((prev) => ({ ...prev, [aliasId]: true }));
    try {
      const url = getResolvedUrl(aliasId);
      const res = await fetchProxyModels(url, aliasId, config.model.apiKey, agentId);
      if (res.success && res.models.length > 0) {
        setLiveModelsMap((prev) => ({ ...prev, [aliasId]: res.models }));
      }
    } catch (err) {
      console.error('Failed to query live models for alias:', aliasId, err);
    } finally {
      setLoadingAlias((prev) => ({ ...prev, [aliasId]: false }));
    }
  };

  useEffect(() => {
    void queryLiveModelsForAlias('local-ollama');
  }, []);

  const inferAliasForModel = (modelName: string): string => {
    if (providerMapping[modelName]) {
      return providerMapping[modelName];
    }
    const lower = modelName.toLowerCase();
    if (
      lower.startsWith('ollama:') ||
      lower.includes(':latest') ||
      lower.includes(':8b') ||
      lower.includes(':7b') ||
      lower.includes(':14b') ||
      lower.includes('qwen') ||
      lower.includes('gemma') ||
      lower.includes('llama3')
    ) {
      return 'local-ollama';
    }
    if (lower.startsWith('openrouter:') || lower.includes('deepseek/')) {
      return 'remote-openrouter';
    }
    if (lower.startsWith('openai:') || lower.includes('gpt-') || lower.includes('o3-')) {
      return 'remote-openai';
    }
    if (lower.startsWith('anthropic:') || lower.includes('claude-')) {
      return 'remote-anthropic';
    }
    if (lower.startsWith('gemini:') || lower.includes('gemini-')) {
      return 'remote-gemini';
    }
    if (lower.startsWith('groq:')) {
      return 'remote-groq';
    }
    return config.model.provider === 'ollama' ? 'local-ollama' : 'remote-openrouter';
  };

  const currentAggregator = moaConfig.aggregatorModel || config.model.model || 'qwen2.5-coder:14b';
  const currentProposers =
    moaConfig.proposerModels && moaConfig.proposerModels.length > 0
      ? moaConfig.proposerModels
      : ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'];

  const handleToggleMoa = (enabled: boolean) => {
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        enabled,
      },
    });
  };

  const handleUpdateFallback = (updates: Partial<FallbackConfig>) => {
    const nextFallback: FallbackConfig = {
      ...fallbackConfig,
      ...updates,
    };

    if (updates.fallbackProvider && !updates.provider) {
      nextFallback.provider = updates.fallbackProvider;
    } else if (updates.provider && !updates.fallbackProvider) {
      nextFallback.fallbackProvider = updates.provider;
    }

    if (updates.fallbackModel && !updates.model) {
      nextFallback.model = updates.fallbackModel;
    } else if (updates.model && !updates.fallbackModel) {
      nextFallback.fallbackModel = updates.model;
    }

    onChangeConfig({
      ...config,
      fallback: nextFallback,
    });
  };

  const handleTestFallbackConnection = async () => {
    setFallbackTesting(true);
    setFallbackTestResult({ status: 'testing' });
    const startTime = Date.now();
    try {
      const provider = fallbackConfig.fallbackProvider || fallbackConfig.provider || 'ollama';
      const baseUrl =
        fallbackConfig.baseUrl ||
        (provider === 'ollama' ? 'http://192.168.1.49:11434' : 'https://openrouter.ai/api/v1');
      const apiKey = fallbackConfig.apiKey || '';

      const res = await fetchProxyModels(baseUrl, String(provider), apiKey, agentId);
      const latencyMs = Math.max(1, Date.now() - startTime);

      if (res.success && res.models && res.models.length > 0) {
        setFallbackTestResult({
          status: 'connected',
          latencyMs,
          modelCount: res.models.length,
          message: `Connected successfully (${latencyMs}ms) — ${res.models.length} models verified`,
        });
      } else if (res.success) {
        setFallbackTestResult({
          status: 'connected',
          latencyMs,
          message: `Connected successfully (${latencyMs}ms) — Endpoint responsive`,
        });
      } else {
        setFallbackTestResult({
          status: 'failed',
          latencyMs,
          message: res.error || 'Connection failed: Endpoint did not respond with valid catalog',
        });
      }
    } catch (err) {
      setFallbackTestResult({
        status: 'failed',
        message: err instanceof Error ? err.message : 'Connection failed to reach failover provider',
      });
    } finally {
      setFallbackTesting(false);
    }
  };

  const handleUpdateModelAlias = (modelName: string, alias: string) => {
    const nextMapping = { ...providerMapping, [modelName]: alias };
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        providerMapping: nextMapping,
        providerEndpoints: customEndpointUrls,
      },
      providerMapping: nextMapping,
      fallback: {
        ...fallbackConfig,
        providerMapping: nextMapping,
      },
    });
  };

  const handleUpdateAggregatorModel = (newModel: string) => {
    const inferred = inferAliasForModel(newModel);
    const nextMapping = { ...providerMapping, [newModel]: inferred };
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        aggregatorModel: newModel,
        providerMapping: nextMapping,
      },
      providerMapping: nextMapping,
    });
  };

  const handleAddProposerModel = (modelVal?: string, aliasVal?: string) => {
    const trimmed = (modelVal !== undefined ? modelVal : newProposerInput).trim();
    if (!trimmed || currentProposers.includes(trimmed)) return;

    const targetAlias = aliasVal || selectedNewAlias;
    const nextProposers = [...currentProposers, trimmed];
    const nextMapping = { ...providerMapping, [trimmed]: targetAlias };

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        proposerModels: nextProposers,
        providerMapping: nextMapping,
      },
      providerMapping: nextMapping,
    });

    setNewProposerInput('');
  };

  const handleRemoveProposerModel = (modelToRemove: string) => {
    const nextProposers = currentProposers.filter((m) => m !== modelToRemove);
    const nextMapping = { ...providerMapping };
    delete nextMapping[modelToRemove];

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        proposerModels: nextProposers,
        providerMapping: nextMapping,
      },
      providerMapping: nextMapping,
    });
  };

  const handleReplaceProposerModel = (
    index: number,
    previousModel: string,
    nextModel: string,
    aliasKey: string
  ) => {
    const nextProposers = currentProposers.map((m, idx) => (idx === index ? nextModel : m));
    const nextMapping = { ...providerMapping };
    delete nextMapping[previousModel];
    nextMapping[nextModel] = aliasKey;
    onChangeConfig({
      ...config,
      moa: { ...moaConfig, proposerModels: nextProposers, providerMapping: nextMapping },
      providerMapping: nextMapping,
    });
  };

  const handleApplyPreset = (
    preset: 'all-local' | 'all-openrouter' | 'hybrid' | 'auto-detect' | 'recommended-moe'
  ) => {
    const nextMapping: Record<string, string> = {};
    let nextProposers = currentProposers;
    let nextAggregator = currentAggregator;

    if (preset === 'all-local') {
      nextMapping[currentAggregator] = 'local-ollama';
      currentProposers.forEach((p) => {
        nextMapping[p] = 'local-ollama';
      });
    } else if (preset === 'all-openrouter') {
      nextMapping[currentAggregator] = 'remote-openrouter';
      currentProposers.forEach((p) => {
        nextMapping[p] = 'remote-openrouter';
      });
    } else if (preset === 'hybrid') {
      nextMapping[currentAggregator] = 'remote-anthropic';
      currentProposers.forEach((p) => {
        nextMapping[p] = 'local-ollama';
      });
    } else if (preset === 'recommended-moe') {
      nextAggregator = 'qwen2.5-coder:14b';
      nextProposers = ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'];
      nextMapping[nextAggregator] = 'local-ollama';
      nextProposers.forEach((p) => {
        nextMapping[p] = 'local-ollama';
      });
    } else if (preset === 'auto-detect') {
      nextMapping[currentAggregator] = inferAliasForModel(currentAggregator);
      currentProposers.forEach((p) => {
        nextMapping[p] = inferAliasForModel(p);
      });
    }

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        enabled: true,
        aggregatorModel: nextAggregator,
        proposerModels: nextProposers,
        providerMapping: nextMapping,
        providerEndpoints: customEndpointUrls,
      },
      providerMapping: nextMapping,
      fallback: {
        ...fallbackConfig,
        providerMapping: nextMapping,
      },
    });
  };

  const handleUpdateCustomEndpoint = (aliasId: string, url: string) => {
    const nextUrls = { ...customEndpointUrls, [aliasId]: url };
    setCustomEndpointUrls(nextUrls);
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        providerEndpoints: nextUrls,
      },
    });
  };

  return (
    <div className={`space-y-6 ${className}`}>
      {/* MASTER MOA TOGGLE & STATUS BANNER */}
      <div
        className={`p-5 rounded-2xl border transition-all ${
          isMoaEnabled
            ? 'border-indigo-500/40 bg-gradient-to-br from-indigo-50 dark:from-indigo-950/40 via-white/90 dark:via-slate-900/90 to-slate-50/90 dark:to-slate-950/90 shadow-lg shadow-indigo-950/20'
            : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div
              className={`p-3 rounded-xl border transition-colors ${
                isMoaEnabled
                  ? 'bg-indigo-600/25 border-indigo-500/40 text-indigo-600 dark:text-indigo-400'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-500'
              }`}
            >
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Mixture-of-Agents (MoA) Multi-Model Consensus
                </h3>
                <span
                  className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${
                    isMoaEnabled
                      ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {isMoaEnabled ? '● ENABLED' : '○ DISABLED (Single Model Mode)'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {isMoaEnabled
                  ? `Active consensus pipeline: ${currentProposers.length} diverse proposer draft models synthesized by 1 aggregator model.`
                  : `MoA consensus is turned OFF. Agent operates in direct Single Model Mode using primary model: ${config.model.model || 'active model'}.`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 self-end sm:self-center">
            <button
              type="button"
              id="moa-master-toggle-btn"
              onClick={() => handleToggleMoa(!isMoaEnabled)}
              className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer shadow ${
                isMoaEnabled
                  ? 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-500/25'
                  : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700'
              }`}
            >
              <Power className={`w-4 h-4 ${isMoaEnabled ? 'text-amber-700 dark:text-amber-300' : 'text-slate-600 dark:text-slate-400'}`} />
              <span>{isMoaEnabled ? 'Turn MoA OFF' : 'Turn MoA ON'}</span>
            </button>
          </div>
        </div>

        {!isMoaEnabled && (
          <div className="mt-4 p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                Single Model Mode active. Requests bypass proposer consensus and dispatch directly to{' '}
                <strong>{config.model.model || 'primary model'}</strong> ({config.model.provider || 'ollama'}).
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleToggleMoa(true)}
              className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 underline shrink-0 cursor-pointer"
            >
              Enable MoA
            </button>
          </div>
        )}
      </div>

      <FailoverConfigCard
        fallbackConfig={fallbackConfig}
        showFallbackApiKey={showFallbackApiKey}
        onToggleShowFallbackApiKey={() => setShowFallbackApiKey((prev) => !prev)}
        fallbackTesting={fallbackTesting}
        fallbackTestResult={fallbackTestResult}
        onUpdateFallback={handleUpdateFallback}
        onTestFallbackConnection={handleTestFallbackConnection}
      />

      <MoaModelMatrixSection
        config={config}
        moaConfig={moaConfig}
        isMoaEnabled={isMoaEnabled}
        currentAggregator={currentAggregator}
        currentProposers={currentProposers}
        providerMapping={providerMapping}
        customEndpointUrls={customEndpointUrls}
        liveModelsMap={liveModelsMap}
        loadingAlias={loadingAlias}
        newProposerInput={newProposerInput}
        selectedNewAlias={selectedNewAlias}
        showEndpointOverrides={showEndpointOverrides}
        onChangeNewProposerInput={setNewProposerInput}
        onChangeSelectedNewAlias={setSelectedNewAlias}
        onToggleEndpointOverrides={() => setShowEndpointOverrides((prev) => !prev)}
        onApplyPreset={handleApplyPreset}
        onQueryLiveModels={queryLiveModelsForAlias}
        onInferAliasForModel={inferAliasForModel}
        onGetResolvedUrl={getResolvedUrl}
        onUpdateModelAlias={handleUpdateModelAlias}
        onUpdateAggregatorModel={handleUpdateAggregatorModel}
        onAddProposerModel={handleAddProposerModel}
        onRemoveProposerModel={handleRemoveProposerModel}
        onReplaceProposerModel={handleReplaceProposerModel}
        onUpdateCustomEndpoint={handleUpdateCustomEndpoint}
      />
    </div>
  );
};

export default AgentFallbackSettings;
