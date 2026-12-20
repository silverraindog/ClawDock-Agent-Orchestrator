import React, { useState, useEffect } from 'react';
import { 
  Server, 
  Layers, 
  Globe, 
  Cpu, 
  Check, 
  AlertTriangle, 
  RefreshCw, 
  Link2, 
  CheckCircle2, 
  Plus, 
  Trash2, 
  Sparkles, 
  ArrowRight, 
  ShieldCheck, 
  HelpCircle,
  HardDrive,
  Search,
  Database,
  Power,
  ToggleLeft,
  ToggleRight,
  Eye,
  EyeOff,
  Clock,
  Activity,
  Wifi,
  WifiOff,
  AlertCircle
} from 'lucide-react';
import { AgentFullConfig, AgentId, FallbackConfig } from '../types';
import { fetchProxyModels } from '../utils/apiBridge';

export interface ProviderAliasOption {
  id: string;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  isLocal: boolean;
  category: 'local' | 'cloud' | 'custom';
  description: string;
  badge: string;
  color: string;
}

export const PROVIDER_ALIASES: ProviderAliasOption[] = [
  {
    id: 'local-ollama',
    label: 'Local Ollama (192.168.1.49 / Local LAN)',
    defaultBaseUrl: 'http://192.168.1.49:11434',
    requiresApiKey: false,
    isLocal: true,
    category: 'local',
    description: 'Direct connection to local edge server. No API keys or external credits required.',
    badge: '🟢 Zero-Key Local LAN',
    color: 'emerald'
  },
  {
    id: 'local-vllm',
    label: 'Local vLLM / SGLang / llama.cpp',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    requiresApiKey: false,
    isLocal: true,
    category: 'local',
    description: 'High-throughput local vLLM / llama-box OpenAI-compatible server.',
    badge: '🟢 Local OpenAI-Compat',
    color: 'teal'
  },
  {
    id: 'remote-openrouter',
    label: 'OpenRouter Gateway',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Unified gateway for DeepSeek, Meta Llama, Mistral, and Claude models.',
    badge: '🔑 OPENROUTER_API_KEY',
    color: 'indigo'
  },
  {
    id: 'remote-openai',
    label: 'OpenAI Cloud (Official)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Direct connection to OpenAI GPT-4o, o3-mini, and Codex endpoints.',
    badge: '🔑 OPENAI_API_KEY',
    color: 'sky'
  },
  {
    id: 'remote-anthropic',
    label: 'Anthropic Claude API',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Claude 3.7 Sonnet, Claude 3.5 Haiku, and Claude Opus models.',
    badge: '🔑 ANTHROPIC_API_KEY',
    color: 'amber'
  },
  {
    id: 'remote-gemini',
    label: 'Google Gemini API',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Gemini 2.5 Pro, Flash, and Thinking models.',
    badge: '🔑 GEMINI_API_KEY',
    color: 'blue'
  },
  {
    id: 'remote-groq',
    label: 'Groq Cloud LPU',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Ultra low-latency inference on LPUs.',
    badge: '🔑 GROQ_API_KEY',
    color: 'orange'
  },
  {
    id: 'custom',
    label: 'Custom Private Gateway',
    defaultBaseUrl: 'http://localhost:8080/v1',
    requiresApiKey: false,
    isLocal: true,
    category: 'custom',
    description: 'Custom proxy, reverse-tunnel, or self-hosted enterprise endpoint.',
    badge: '⚙️ Custom Endpoint',
    color: 'purple'
  }
];

export const FALLBACK_PROVIDER_OPTIONS = [
  { id: 'ollama', label: 'Local Ollama (LAN 192.168.1.49)', defaultBaseUrl: 'http://192.168.1.49:11434', requiresKey: false, badge: 'LAN Edge' },
  { id: 'openrouter', label: 'OpenRouter Gateway (DeepSeek / Claude)', defaultBaseUrl: 'https://openrouter.ai/api/v1', requiresKey: true, badge: 'Cloud Gateway' },
  { id: 'anthropic', label: 'Anthropic Claude Official', defaultBaseUrl: 'https://api.anthropic.com/v1', requiresKey: true, badge: 'Cloud Frontier' },
  { id: 'openai', label: 'OpenAI (GPT-4o / o3-mini)', defaultBaseUrl: 'https://api.openai.com/v1', requiresKey: true, badge: 'Cloud Official' },
  { id: 'gemini', label: 'Google Gemini 2.5', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresKey: true, badge: 'Cloud AI' },
  { id: 'groq', label: 'Groq LPU (Ultra Fast)', defaultBaseUrl: 'https://api.groq.com/openai/v1', requiresKey: true, badge: 'Fast Inference' },
  { id: 'custom', label: 'Custom Endpoint', defaultBaseUrl: 'http://127.0.0.1:8000/v1', requiresKey: false, badge: 'Custom Gateway' }
];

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
  className = ''
}) => {
  const [newProposerInput, setNewProposerInput] = useState('');
  const [selectedNewAlias, setSelectedNewAlias] = useState('local-ollama');
  const [showEndpointOverrides, setShowEndpointOverrides] = useState(false);
  const [liveModelsMap, setLiveModelsMap] = useState<Record<string, Array<{ value: string; label: string; tag?: string }>>>({});
  const [loadingAlias, setLoadingAlias] = useState<Record<string, boolean>>({});

  // Fallback / Failover state
  const [showFallbackApiKey, setShowFallbackApiKey] = useState(false);
  const [fallbackTesting, setFallbackTesting] = useState(false);
  const [fallbackTestResult, setFallbackTestResult] = useState<{
    status: 'untested' | 'testing' | 'connected' | 'failed';
    message?: string;
    latencyMs?: number;
    modelCount?: number;
  }>({ status: 'untested' });

  const moaConfig = config.moa || {
    enabled: true,
    proposerModels: ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'],
    aggregatorModel: config.model.model || 'qwen2.5-coder:14b',
    rounds: 2,
    temperatureSpread: 0.3,
    consensusThreshold: 0.85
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
    providerMapping: config.fallback?.providerMapping || config.providerMapping || {}
  };

  const [customEndpointUrls, setCustomEndpointUrls] = useState<Record<string, string>>({
    'local-ollama': config.model.baseUrl || 'http://192.168.1.49:11434',
    'local-vllm': 'http://127.0.0.1:8000/v1',
    'remote-openrouter': 'https://openrouter.ai/api/v1',
    'remote-openai': 'https://api.openai.com/v1',
    'remote-anthropic': 'https://api.anthropic.com/v1',
    'remote-gemini': 'https://generativelanguage.googleapis.com/v1beta',
    'remote-groq': 'https://api.groq.com/openai/v1',
    'custom': 'http://localhost:8080/v1',
    ...(config.moa?.providerEndpoints || {})
  });

  const providerMapping: Record<string, string> = {
    ...(config.moa?.providerMapping || {}),
    ...(config.providerMapping || {})
  };

  const getResolvedUrl = (aliasId: string): string => {
    if (customEndpointUrls[aliasId]) return customEndpointUrls[aliasId];
    const found = PROVIDER_ALIASES.find(a => a.id === aliasId);
    return found?.defaultBaseUrl || 'http://localhost:8080';
  };

  const queryLiveModelsForAlias = async (aliasId: string) => {
    setLoadingAlias(prev => ({ ...prev, [aliasId]: true }));
    try {
      const url = getResolvedUrl(aliasId);
      const res = await fetchProxyModels(url, aliasId, config.model.apiKey, agentId);
      if (res.success && res.models.length > 0) {
        setLiveModelsMap(prev => ({ ...prev, [aliasId]: res.models }));
      }
    } catch (err) {
      console.error('Failed to query live models for alias:', aliasId, err);
    } finally {
      setLoadingAlias(prev => ({ ...prev, [aliasId]: false }));
    }
  };

  useEffect(() => {
    // Initial fetch for default local-ollama
    queryLiveModelsForAlias('local-ollama');
  }, []);

  const inferAliasForModel = (modelName: string): string => {
    if (providerMapping[modelName]) {
      return providerMapping[modelName];
    }
    const lower = modelName.toLowerCase();
    if (lower.startsWith('ollama:') || lower.includes(':latest') || lower.includes(':8b') || lower.includes(':7b') || lower.includes(':14b') || lower.includes('qwen') || lower.includes('gemma') || lower.includes('llama3')) {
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
  const currentProposers = moaConfig.proposerModels && moaConfig.proposerModels.length > 0
    ? moaConfig.proposerModels
    : ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'];

  // Master MoA Toggle Handler
  const handleToggleMoa = (enabled: boolean) => {
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        enabled
      }
    });
  };

  // Fallback Updates Handler
  const handleUpdateFallback = (updates: Partial<FallbackConfig>) => {
    const nextFallback: FallbackConfig = {
      ...fallbackConfig,
      ...updates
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
      fallback: nextFallback
    });
  };

  // Live Failover Connection Test
  const handleTestFallbackConnection = async () => {
    setFallbackTesting(true);
    setFallbackTestResult({ status: 'testing' });
    const startTime = Date.now();
    try {
      const provider = fallbackConfig.fallbackProvider || fallbackConfig.provider || 'ollama';
      const baseUrl = fallbackConfig.baseUrl || (provider === 'ollama' ? 'http://192.168.1.49:11434' : 'https://openrouter.ai/api/v1');
      const apiKey = fallbackConfig.apiKey || '';
      
      const res = await fetchProxyModels(baseUrl, String(provider), apiKey, agentId);
      const latencyMs = Math.max(1, Date.now() - startTime);

      if (res.success && res.models && res.models.length > 0) {
        setFallbackTestResult({
          status: 'connected',
          latencyMs,
          modelCount: res.models.length,
          message: `Connected successfully (${latencyMs}ms) — ${res.models.length} models verified`
        });
      } else if (res.success) {
        setFallbackTestResult({
          status: 'connected',
          latencyMs,
          message: `Connected successfully (${latencyMs}ms) — Endpoint responsive`
        });
      } else {
        setFallbackTestResult({
          status: 'failed',
          latencyMs,
          message: res.error || 'Connection failed: Endpoint did not respond with valid catalog'
        });
      }
    } catch (err: any) {
      setFallbackTestResult({
        status: 'failed',
        message: err?.message || 'Connection failed to reach failover provider'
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
        providerEndpoints: customEndpointUrls
      },
      providerMapping: nextMapping,
      fallback: {
        ...fallbackConfig,
        providerMapping: nextMapping
      }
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
        providerMapping: nextMapping
      },
      providerMapping: nextMapping
    });
  };

  const handleAddProposerModel = (modelVal?: string, aliasVal?: string) => {
    const trimmed = (modelVal !== undefined ? modelVal : newProposerInput).trim();
    if (!trimmed) return;
    if (currentProposers.includes(trimmed)) return;

    const targetAlias = aliasVal || selectedNewAlias;
    const nextProposers = [...currentProposers, trimmed];
    const nextMapping = { ...providerMapping, [trimmed]: targetAlias };

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        proposerModels: nextProposers,
        providerMapping: nextMapping
      },
      providerMapping: nextMapping
    });

    setNewProposerInput('');
  };

  const handleRemoveProposerModel = (modelToRemove: string) => {
    const nextProposers = currentProposers.filter(m => m !== modelToRemove);
    const nextMapping = { ...providerMapping };
    delete nextMapping[modelToRemove];

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        proposerModels: nextProposers,
        providerMapping: nextMapping
      },
      providerMapping: nextMapping
    });
  };

  const handleApplyPreset = (preset: 'all-local' | 'all-openrouter' | 'hybrid' | 'auto-detect' | 'recommended-moe') => {
    const nextMapping: Record<string, string> = {};
    let nextProposers = currentProposers;
    let nextAggregator = currentAggregator;

    if (preset === 'all-local') {
      nextMapping[currentAggregator] = 'local-ollama';
      currentProposers.forEach(p => { nextMapping[p] = 'local-ollama'; });
    } else if (preset === 'all-openrouter') {
      nextMapping[currentAggregator] = 'remote-openrouter';
      currentProposers.forEach(p => { nextMapping[p] = 'remote-openrouter'; });
    } else if (preset === 'hybrid') {
      nextMapping[currentAggregator] = 'remote-anthropic';
      currentProposers.forEach(p => { nextMapping[p] = 'local-ollama'; });
    } else if (preset === 'recommended-moe') {
      nextAggregator = 'qwen2.5-coder:14b';
      nextProposers = ['qwen2.5-coder:7b', 'deepseek-r1:8b', 'gemma4-soul:latest'];
      nextMapping[nextAggregator] = 'local-ollama';
      nextProposers.forEach(p => { nextMapping[p] = 'local-ollama'; });
    } else if (preset === 'auto-detect') {
      nextMapping[currentAggregator] = inferAliasForModel(currentAggregator);
      currentProposers.forEach(p => { nextMapping[p] = inferAliasForModel(p); });
    }

    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        enabled: true,
        aggregatorModel: nextAggregator,
        proposerModels: nextProposers,
        providerMapping: nextMapping,
        providerEndpoints: customEndpointUrls
      },
      providerMapping: nextMapping,
      fallback: {
        ...fallbackConfig,
        providerMapping: nextMapping
      }
    });
  };

  const handleUpdateCustomEndpoint = (aliasId: string, url: string) => {
    const nextUrls = { ...customEndpointUrls, [aliasId]: url };
    setCustomEndpointUrls(nextUrls);
    onChangeConfig({
      ...config,
      moa: {
        ...moaConfig,
        providerEndpoints: nextUrls
      }
    });
  };

  return (
    <div className={`space-y-6 ${className}`}>
      {/* ===================================================================== */}
      {/* MASTER MOA TOGGLE & STATUS BANNER                                     */}
      {/* ===================================================================== */}
      <div className={`p-5 rounded-2xl border transition-all ${
        isMoaEnabled 
          ? 'border-indigo-500/40 bg-gradient-to-br from-indigo-50 dark:from-indigo-950/40 via-white/90 dark:via-slate-900/90 to-slate-50/90 dark:to-slate-950/90 shadow-lg shadow-indigo-950/20' 
          : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80'
      }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div className={`p-3 rounded-xl border transition-colors ${
              isMoaEnabled 
                ? 'bg-indigo-600/25 border-indigo-500/40 text-indigo-600 dark:text-indigo-400' 
                : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-500'
            }`}>
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Mixture-of-Agents (MoA) Multi-Model Consensus
                </h3>
                <span className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${
                  isMoaEnabled 
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' 
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                }`}>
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

          {/* Master MoA Switch */}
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

        {/* Warning / Notification Banner when MoA is disabled */}
        {!isMoaEnabled && (
          <div className="mt-4 p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                Single Model Mode active. Requests bypass proposer consensus and dispatch directly to <strong>{config.model.model || 'primary model'}</strong> ({config.model.provider || 'ollama'}).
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

      {/* ===================================================================== */}
      {/* FAILOVER & FALLBACK PROVIDER CONFIGURATION (User Request Fix)         */}
      {/* ===================================================================== */}
      <div className={`p-5 rounded-2xl border transition-all ${
        fallbackConfig.enabled 
          ? 'border-emerald-500/40 bg-gradient-to-br from-emerald-50 dark:from-emerald-950/20 via-white/90 dark:via-slate-900/90 to-slate-50/90 dark:to-slate-950/90 shadow-lg shadow-emerald-950/20' 
          : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70'
      }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div className={`p-3 rounded-xl border transition-colors ${
              fallbackConfig.enabled 
                ? 'bg-emerald-600/25 border-emerald-500/40 text-emerald-600 dark:text-emerald-400' 
                : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-500'
            }`}>
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Failover Provider &amp; High-Availability Fallback
                </h3>
                <span className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${
                  fallbackConfig.enabled 
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' 
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                }`}>
                  {fallbackConfig.enabled ? '● FAILOVER ACTIVE' : '○ DISABLED'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Automatically routes agent requests to a backup provider when primary LLM endpoints encounter network drops, rate limits (429), or server errors.
              </p>
            </div>
          </div>

          {/* Master Fallback Toggle */}
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                id="failover-provider-master-toggle"
                checked={fallbackConfig.enabled}
                onChange={(e) => handleUpdateFallback({ enabled: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-100 dark:bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
              <span className="ml-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                {fallbackConfig.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </label>
          </div>
        </div>

        {/* Fallback Configuration Form */}
        {fallbackConfig.enabled && (
          <div className="mt-5 pt-5 border-t border-slate-200/80 dark:border-slate-800/80 space-y-4 animate-fadeIn">
            {/* Strategy & Threshold */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-6 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Failover Trigger Strategy</span>
                </label>
                <select
                  value={fallbackConfig.strategy}
                  onChange={(e) => handleUpdateFallback({ strategy: e.target.value as any })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:border-emerald-500 font-mono"
                >
                  <option value="on_offline">Switch on Primary Offline / Timeout (Recommended)</option>
                  <option value="on_error">Switch on 4xx/5xx API Errors or Rate Limits (429)</option>
                  <option value="on_latency">Switch when Latency Exceeds Threshold</option>
                </select>
              </div>

              {fallbackConfig.strategy === 'on_latency' ? (
                <div className="md:col-span-6 space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>Latency Threshold</span>
                    </span>
                    <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">{fallbackConfig.latencyThresholdMs || 3000} ms</span>
                  </label>
                  <input
                    type="range"
                    min="500"
                    max="15000"
                    step="250"
                    value={fallbackConfig.latencyThresholdMs || 3000}
                    onChange={(e) => handleUpdateFallback({ latencyThresholdMs: Number(e.target.value) })}
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>
              ) : (
                <div className="md:col-span-6 space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Quick Failover Presets</span>
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleUpdateFallback({
                        fallbackProvider: 'ollama',
                        provider: 'ollama',
                        fallbackModel: 'qwen2.5-coder:7b',
                        model: 'qwen2.5-coder:7b',
                        baseUrl: 'http://192.168.1.49:11434',
                        apiKey: ''
                      })}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      LAN Ollama
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateFallback({
                        fallbackProvider: 'openrouter',
                        provider: 'openrouter',
                        fallbackModel: 'deepseek/deepseek-chat',
                        model: 'deepseek/deepseek-chat',
                        baseUrl: 'https://openrouter.ai/api/v1'
                      })}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      OpenRouter
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateFallback({
                        fallbackProvider: 'anthropic',
                        provider: 'anthropic',
                        fallbackModel: 'claude-3-7-sonnet',
                        model: 'claude-3-7-sonnet',
                        baseUrl: 'https://api.anthropic.com/v1'
                      })}
                      className="px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      Anthropic Claude
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Provider & Model Selectors */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
              {/* Fallback Provider */}
              <div className="md:col-span-5 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Failover Provider</span>
                  <span className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">Backup Destination</span>
                </label>
                <select
                  value={fallbackConfig.fallbackProvider || fallbackConfig.provider || 'ollama'}
                  onChange={(e) => {
                    const newProv = e.target.value;
                    const opt = FALLBACK_PROVIDER_OPTIONS.find(p => p.id === newProv);
                    handleUpdateFallback({
                      fallbackProvider: newProv,
                      provider: newProv,
                      baseUrl: opt?.defaultBaseUrl || fallbackConfig.baseUrl
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                >
                  {FALLBACK_PROVIDER_OPTIONS.map(opt => (
                    <option key={`fallback-prov-${opt.id}`} value={opt.id}>
                      {opt.label} [{opt.badge}]
                    </option>
                  ))}
                </select>
              </div>

              {/* Fallback Model */}
              <div className="md:col-span-7 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Failover Model Identifier</span>
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono">Exact Model Checkpoint</span>
                </label>
                <div className="flex gap-2">
                  <select
                    value={fallbackConfig.fallbackModel || fallbackConfig.model || 'qwen2.5-coder:7b'}
                    onChange={(e) => handleUpdateFallback({
                      fallbackModel: e.target.value,
                      model: e.target.value
                    })}
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                  >
                    <option value={fallbackConfig.fallbackModel || fallbackConfig.model}>
                      {fallbackConfig.fallbackModel || fallbackConfig.model} (Selected)
                    </option>
                    <option value="qwen2.5-coder:7b">qwen2.5-coder:7b (Local Edge Coder)</option>
                    <option value="deepseek-r1:8b">deepseek-r1:8b (Local Reasoning)</option>
                    <option value="gemma4-soul:latest">gemma4-soul:latest (Local Edge)</option>
                    <option value="claude-3-7-sonnet">claude-3-7-sonnet (Anthropic Frontier)</option>
                    <option value="claude-3-5-sonnet">claude-3-5-sonnet (Anthropic Flagship)</option>
                    <option value="gpt-4o">gpt-4o (OpenAI Flagship)</option>
                    <option value="gpt-4o-mini">gpt-4o-mini (OpenAI Fast)</option>
                    <option value="deepseek/deepseek-chat">deepseek/deepseek-chat (OpenRouter)</option>
                  </select>
                  <input
                    type="text"
                    value={fallbackConfig.fallbackModel || fallbackConfig.model || ''}
                    onChange={(e) => handleUpdateFallback({
                      fallbackModel: e.target.value,
                      model: e.target.value
                    })}
                    placeholder="Custom model..."
                    className="w-36 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>

            {/* Base URL & API Key */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
              <div className="md:col-span-6 space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Failover Endpoint Base URL
                </label>
                <input
                  type="text"
                  value={fallbackConfig.baseUrl || ''}
                  onChange={(e) => handleUpdateFallback({ baseUrl: e.target.value })}
                  placeholder="http://192.168.1.49:11434"
                  className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="md:col-span-6 space-y-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400 flex items-center justify-between">
                  <span>Failover API Key (if required)</span>
                  <button
                    type="button"
                    onClick={() => setShowFallbackApiKey(!showFallbackApiKey)}
                    className="text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showFallbackApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </label>
                <input
                  type={showFallbackApiKey ? 'text' : 'password'}
                  value={fallbackConfig.apiKey || ''}
                  onChange={(e) => handleUpdateFallback({ apiKey: e.target.value })}
                  placeholder="sk-... (Leave empty for Local LAN Ollama)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Connection Test & Health Status */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  id="test-failover-connection-btn"
                  onClick={handleTestFallbackConnection}
                  disabled={fallbackTesting}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center gap-2 cursor-pointer shadow"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${fallbackTesting ? 'animate-spin' : ''}`} />
                  <span>{fallbackTesting ? 'Testing Failover Connection...' : 'Test Failover Connection'}</span>
                </button>

                {fallbackTestResult.status === 'connected' && (
                  <span className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{fallbackTestResult.message || 'Connected'}</span>
                  </span>
                )}

                {fallbackTestResult.status === 'failed' && (
                  <span className="text-xs text-rose-700 dark:text-rose-300 flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                    <span>{fallbackTestResult.message || 'Failed to reach failover provider'}</span>
                  </span>
                )}
              </div>

              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                Fallback Target: <span className="text-emerald-600 dark:text-emerald-400">{fallbackConfig.fallbackModel || fallbackConfig.model}</span> @ <span className="text-slate-700 dark:text-slate-300">{fallbackConfig.fallbackProvider || fallbackConfig.provider}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* MIXTURE OF AGENTS (MoA) LIVE MODEL MATRIX & PROVIDERS                */}
      {/* (Interactive when MoA is enabled)                                     */}
      {/* ===================================================================== */}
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
                onClick={() => handleApplyPreset('recommended-moe')}
                className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer shadow"
                title="Load tested MoE trio (Qwen Coder 7B, DeepSeek R1 8B, Gemma Soul) synced to Local Ollama"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>Recommended MoE Trio</span>
              </button>
              <button
                type="button"
                id="moa-map-preset-local-btn"
                onClick={() => handleApplyPreset('all-local')}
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
              onClick={() => {
                const currentAlias = inferAliasForModel(currentAggregator);
                queryLiveModelsForAlias(currentAlias);
              }}
              className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 font-mono cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAlias[inferAliasForModel(currentAggregator)] ? 'animate-spin' : ''}`} />
              <span>Query Live Models</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            {/* Provider Alias Selector first */}
            <div className="md:col-span-5 space-y-1">
              <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">1. Select Provider</label>
              <select
                value={inferAliasForModel(currentAggregator)}
                onChange={(e) => {
                  const newAlias = e.target.value;
                  handleUpdateModelAlias(currentAggregator, newAlias);
                  queryLiveModelsForAlias(newAlias);
                }}
                className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
              >
                {PROVIDER_ALIASES.map(alias => (
                  <option key={`agg-alias-${alias.id}`} value={alias.id}>
                    {alias.label} ({alias.badge})
                  </option>
                ))}
              </select>
            </div>

            {/* Aggregator Model Dropdown / Input */}
            <div className="md:col-span-7 space-y-1">
              <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400 flex items-center justify-between">
                <span>2. Select Live Model or Type Identifier</span>
                <span className="text-[10px] text-indigo-700 dark:text-indigo-300 font-mono">Synthesis Round</span>
              </label>
              <div className="flex gap-2">
                <select
                  value={currentAggregator}
                  onChange={(e) => handleUpdateAggregatorModel(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value={currentAggregator}>{currentAggregator} (Current)</option>
                  {(liveModelsMap[inferAliasForModel(currentAggregator)] || []).map(m => (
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
                  onChange={(e) => handleUpdateAggregatorModel(e.target.value)}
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
              const aliasKey = inferAliasForModel(proposerModel);
              const aliasDef = PROVIDER_ALIASES.find(a => a.id === aliasKey);
              const resolvedUrl = getResolvedUrl(aliasKey);
              const liveOptions = liveModelsMap[aliasKey] || [];

              return (
                <div 
                  key={`proposer-${proposerModel}-${index}`}
                  className="p-3 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-300/70 dark:border-slate-700/70 hover:border-slate-400 dark:hover:border-slate-600 transition-colors space-y-2.5"
                >
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                    {/* Index */}
                    <div className="md:col-span-1 flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-mono text-[10px] flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>
                    </div>

                    {/* Provider Alias Selector (Mixed Provider per Proposer) */}
                    <div className="md:col-span-5">
                      <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mb-1 block">Provider</label>
                      <select
                        value={aliasKey}
                        onChange={(e) => {
                          const newAlias = e.target.value;
                          handleUpdateModelAlias(proposerModel, newAlias);
                          queryLiveModelsForAlias(newAlias);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
                      >
                        {PROVIDER_ALIASES.map(alias => (
                          <option key={`prop-${proposerModel}-${alias.id}`} value={alias.id}>
                            {alias.label} ({alias.badge})
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Model Selector / Identifier */}
                    <div className="md:col-span-5">
                      <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mb-1 flex items-center justify-between">
                        <span>Model Identifier</span>
                        <button
                          type="button"
                          onClick={() => queryLiveModelsForAlias(aliasKey)}
                          className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                        >
                          Query Live
                        </button>
                      </label>
                      <div className="flex gap-2">
                        <select
                          value={proposerModel}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            const nextProposers = currentProposers.map((m, idx) => idx === index ? nextVal : m);
                            const nextMapping = { ...providerMapping };
                            delete nextMapping[proposerModel];
                            nextMapping[nextVal] = aliasKey;
                            onChangeConfig({
                              ...config,
                              moa: { ...moaConfig, proposerModels: nextProposers, providerMapping: nextMapping },
                              providerMapping: nextMapping
                            });
                          }}
                          className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
                        >
                          <option value={proposerModel}>{proposerModel}</option>
                          {liveOptions.map(m => (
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

                    {/* Delete Button */}
                    <div className="md:col-span-1 flex justify-end pt-4">
                      <button
                        type="button"
                        onClick={() => handleRemoveProposerModel(proposerModel)}
                        className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title="Remove proposer model"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Sub-line Info */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600 dark:text-slate-400 pt-1 border-t border-slate-300/40 dark:border-slate-700/40 font-mono">
                    <div>Endpoint: <span className="text-indigo-700 dark:text-indigo-300">{resolvedUrl}</span></div>
                    <div>
                      {aliasDef?.isLocal ? (
                        <span className="text-emerald-600 dark:text-emerald-400">🟢 Zero-Key LAN Ollama</span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">🔑 Cloud Gateway ({aliasDef?.id})</span>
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
                    setSelectedNewAlias(newAlias);
                    queryLiveModelsForAlias(newAlias);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono text-xs focus:outline-none focus:border-indigo-500"
                >
                  {PROVIDER_ALIASES.map(alias => (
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
                    onChange={(e) => setNewProposerInput(e.target.value)}
                    className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                  >
                    <option value="">Select live model or type below...</option>
                    {(liveModelsMap[selectedNewAlias] || []).map(m => (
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
                    onChange={(e) => setNewProposerInput(e.target.value)}
                    placeholder="model name..."
                    className="w-36 px-2.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
              <div className="md:col-span-2">
                <button
                  type="button"
                  id="moa-add-proposer-btn"
                  onClick={() => handleAddProposerModel()}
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
            onClick={() => setShowEndpointOverrides(!showEndpointOverrides)}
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
                {PROVIDER_ALIASES.map(alias => (
                  <div key={`custom-url-${alias.id}`} className="space-y-1">
                    <label className="text-[10px] font-mono text-slate-600 dark:text-slate-400 flex items-center justify-between">
                      <span>{alias.label}</span>
                      <span className="text-slate-500">{alias.id}</span>
                    </label>
                    <input
                      type="text"
                      value={customEndpointUrls[alias.id] || alias.defaultBaseUrl}
                      onChange={(e) => handleUpdateCustomEndpoint(alias.id, e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AgentFallbackSettings;
