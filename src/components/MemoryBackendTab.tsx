import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Brain,
  CheckCircle2,
  Database,
  FileText,
  FolderOpen,
  HardDrive,
  Layers,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Sparkles,
} from 'lucide-react';
import { AgentFullConfig, AgentId, AgentInfo, MemoryBackend, StorageConfig } from '../types';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import {
  autoConfigureEverosMemory,
  fetchMemoryBackendState,
  saveMemoryBackendConfig,
  testMemoryBackendConnection,
  fetchProxyModels,
  MemoryBackendTestResponse,
  ModelOptionItem,
} from '../utils/apiBridge';
import { ContainerHealthDot } from './ContainerHealthDot';
import {
  EmbeddingCacheSlider,
  getRecommendedEmbeddingCacheMb,
} from './EmbeddingCacheSlider';
import {
  MemoryConnectionHealthState,
  MemoryConnectionStatusIndicator,
} from './MemoryConnectionStatusIndicator';

export interface MemoryBackendPresetMeta {
  id: MemoryBackend;
  label: string;
  tagline: string;
  defaultPathPrefix: string;
  defaultUrl: string;
  requiresUrl: boolean;
  defaultEmbeddingModel: string;
  highlights: string[];
}

export const MEMORY_BACKEND_META: Record<MemoryBackend, MemoryBackendPresetMeta> = {
  everos: {
    id: 'everos',
    label: 'EverOS Hybrid mRAG',
    tagline: 'BM25 + LanceDB dense hybrid retrieval synchronized with EverOS hub',
    defaultPathPrefix: '/data/everos/memories',
    defaultUrl: 'http://everos:8888',
    requiresUrl: true,
    defaultEmbeddingModel: 'text-embedding-3-small',
    highlights: ['Cross-agent sync', 'BM25 + Dense RRF', 'Episodic consolidation'],
  },
  sqlite: {
    id: 'sqlite',
    label: 'SQLite + FTS5 / BM25',
    tagline: 'Zero-dependency embedded relational store with full-text BM25 indexing',
    defaultPathPrefix: '/data/sqlite',
    defaultUrl: '',
    requiresUrl: false,
    defaultEmbeddingModel: 'all-MiniLM-L6-v2',
    highlights: ['Single-file local DB', 'Low memory footprint', 'Instant FTS5 search'],
  },
  chroma: {
    id: 'chroma',
    label: 'ChromaDB Vector Store',
    tagline: 'Dedicated vector database collection for dense semantic recall',
    defaultPathPrefix: '/data/chroma',
    defaultUrl: 'http://chromadb:8000',
    requiresUrl: true,
    defaultEmbeddingModel: 'nomic-embed-text',
    highlights: ['Semantic similarity', 'Named collections', 'Persistent HNSW index'],
  },
  redis: {
    id: 'redis',
    label: 'Redis Memory Store',
    tagline: 'Sub-millisecond in-memory store with TTL windowing and key prefixes',
    defaultPathPrefix: '/data/redis',
    defaultUrl: 'redis://redis:6379/0',
    requiresUrl: true,
    defaultEmbeddingModel: 'all-MiniLM-L6-v2',
    highlights: ['Ultra-low latency', 'Automatic TTL expiry', 'Namespace prefixes'],
  },
  markdown: {
    id: 'markdown',
    label: 'Local Markdown Files',
    tagline: 'Human-readable daily Markdown notes and workspace memory logs',
    defaultPathPrefix: '/workspace/memory',
    defaultUrl: '',
    requiresUrl: false,
    defaultEmbeddingModel: 'none',
    highlights: ['Plaintext git-friendly', 'Zero external services', 'Inspectable notes'],
  },
};

export const MEMORY_BACKEND_ORDER: MemoryBackend[] = [
  'everos',
  'sqlite',
  'chroma',
  'redis',
  'markdown',
];

export function buildDefaultStorageForBackend(
  backend: MemoryBackend,
  agentId: AgentId,
  prev?: Partial<StorageConfig>
): StorageConfig {
  const meta = MEMORY_BACKEND_META[backend] || MEMORY_BACKEND_META.everos;
  const fileSuffix = backend === 'sqlite' ? `${agentId}/memory.db` : agentId;
  return {
    memoryBackend: backend,
    dbPath: `${meta.defaultPathPrefix}/${fileSuffix}`,
    autoSummarizeInterval: prev?.autoSummarizeInterval ?? 25,
    maxHistoryTurns: prev?.maxHistoryTurns ?? 100,
    vectorDbUrl: meta.defaultUrl,
    embeddingModel: meta.defaultEmbeddingModel === 'none' ? undefined : meta.defaultEmbeddingModel,
    embeddingCacheSizeMb: prev?.embeddingCacheSizeMb ?? getRecommendedEmbeddingCacheMb(agentId, backend),
    hybridAlpha: backend === 'everos' ? (prev?.hybridAlpha ?? 0.6) : prev?.hybridAlpha,
    collectionName: backend === 'chroma' ? (prev?.collectionName || `${agentId}_memory`) : prev?.collectionName,
    redisPrefix: backend === 'redis' ? (prev?.redisPrefix || `clawdock:${agentId}:`) : prev?.redisPrefix,
    ttlSeconds: backend === 'redis' ? (prev?.ttlSeconds ?? 86400) : prev?.ttlSeconds,
    syncWithEverOS: backend === 'everos' ? true : Boolean(prev?.syncWithEverOS),
    autoPrune: prev?.autoPrune !== undefined ? prev.autoPrune : true,
  };
}

export interface MemoryBackendTabProps {
  agents?: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent?: (agentId: AgentId) => void;
  configs: Record<AgentId, AgentFullConfig>;
  onUpdateAgentStorage: (agentId: AgentId, storage: StorageConfig) => void;
  onUpdateFleetStorage?: (updatedMap: Record<string, StorageConfig>) => void;
  onSaveAgentConfig?: (restartContainer?: boolean) => Promise<void> | void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onNavigateEverOS?: () => void;
  embedded?: boolean;
}

export const MemoryBackendTab: React.FC<MemoryBackendTabProps> = ({
  agents = INITIAL_AGENTS,
  selectedAgentId,
  onSelectAgent,
  configs,
  onUpdateAgentStorage,
  onUpdateFleetStorage,
  onAddToast,
  onNavigateEverOS,
  embedded = false,
}) => {
  const activeList = agents.length > 0 ? agents : INITIAL_AGENTS;
  const currentAgent = useMemo(
    () => activeList.find((a) => a.id === selectedAgentId) || activeList[0],
    [activeList, selectedAgentId]
  );

  const rawStorage: StorageConfig = useMemo(() => {
    const base =
      configs[selectedAgentId]?.storage ||
      DEFAULT_CONFIGS[selectedAgentId]?.storage ||
      DEFAULT_CONFIGS['hermes-agent'].storage;
    return {
      ...base,
      memoryBackend: base.memoryBackend || 'everos',
      dbPath: base.dbPath || `/data/everos/memories/${selectedAgentId}`,
      autoSummarizeInterval: base.autoSummarizeInterval ?? 25,
      maxHistoryTurns: base.maxHistoryTurns ?? 100,
      vectorDbUrl: base.vectorDbUrl ?? (MEMORY_BACKEND_META[base.memoryBackend || 'everos'] || MEMORY_BACKEND_META.everos).defaultUrl,
      embeddingCacheSizeMb:
        base.embeddingCacheSizeMb ??
        getRecommendedEmbeddingCacheMb(selectedAgentId, base.memoryBackend || 'everos'),
      syncWithEverOS: base.syncWithEverOS ?? base.memoryBackend === 'everos',
      autoPrune: base.autoPrune !== undefined ? base.autoPrune : true,
    };
  }, [configs, selectedAgentId]);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isAutoConfiguring, setIsAutoConfiguring] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isApplyingAll, setIsApplyingAll] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [detectedEverosUrl, setDetectedEverosUrl] = useState<string>(MEMORY_BACKEND_META.everos.defaultUrl);
  const [testResult, setTestResult] = useState<MemoryBackendTestResponse | null>(null);
  const [saveNotice, setSaveNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [connectionState, setConnectionState] = useState<MemoryConnectionHealthState>('standby');
  const [liveLatencyMs, setLiveLatencyMs] = useState<number | null>(null);
  const [pingCount, setPingCount] = useState(0);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [probedEmbeddingModels, setProbedEmbeddingModels] = useState<ModelOptionItem[]>([]);
  const [isProbingEmbeddings, setIsProbingEmbeddings] = useState(false);
  const [embeddingModelQuery, setEmbeddingModelQuery] = useState('');

  const handleProbeEmbeddingModels = async () => {
    setIsProbingEmbeddings(true);
    try {
      const res = await fetchProxyModels(
        rawStorage.embeddingBaseUrl || rawStorage.vectorDbUrl,
        rawStorage.embeddingProvider || 'ollama',
        rawStorage.embeddingApiKey,
        selectedAgentId
      );
      if (res.models && res.models.length > 0) {
        setProbedEmbeddingModels(res.models);
      }
    } finally {
      setIsProbingEmbeddings(false);
    }
  };

  useEffect(() => {
    setTestResult(null);
    setSaveNotice(null);
  }, [selectedAgentId]);

  const runLivePing = async (silent: boolean) => {
    if (!silent) {
      setIsTesting(true);
      setTestResult(null);
    }
    setConnectionState('probing');
    const clientStart = Date.now();
    try {
      const res = await testMemoryBackendConnection(selectedAgentId, rawStorage);
      const measuredMs =
        typeof res.latencyMs === 'number' && res.latencyMs > 0
          ? res.latencyMs
          : Math.max(1, Date.now() - clientStart);
      setLiveLatencyMs(measuredMs);
      setPingCount((prev) => prev + 1);
      setLastCheckedAt(res.checkedAt || new Date().toISOString());
      if (res.success && res.reachable) {
        setConnectionState('connected');
      } else if (res.success) {
        setConnectionState('standby');
      } else {
        setConnectionState('unreachable');
      }
      if (!silent) {
        setTestResult({ ...res, latencyMs: measuredMs });
        if (res.success && res.reachable) {
          onAddToast?.('success', 'Memory Backend Verified', res.message || 'Connection test succeeded.');
        } else if (res.success) {
          onAddToast?.('info', 'Memory Config Validated', res.message || 'Configuration validated.');
        } else {
          onAddToast?.('error', 'Memory Probe Failed', res.error || res.message || 'Endpoint check failed.');
        }
      }
    } finally {
      if (!silent) {
        setIsTesting(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    const pingIfMounted = async () => {
      if (!active) return;
      await runLivePing(true);
    };
    const initialTimer = window.setTimeout(() => {
      void pingIfMounted();
    }, 150);
    const interval = window.setInterval(() => {
      void pingIfMounted();
    }, 10000);
    return () => {
      active = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgentId, rawStorage.memoryBackend, rawStorage.vectorDbUrl, rawStorage.dbPath]);

  const syncFromBackend = async () => {
    setIsRefreshing(true);
    try {
      const overview = await fetchMemoryBackendState();
      if (overview?.everos?.serverUrl) {
        setDetectedEverosUrl(overview.everos.serverUrl);
      }
      if (overview?.success && overview.agents) {
        if (onUpdateFleetStorage) {
          onUpdateFleetStorage(overview.agents);
        } else if (overview.agents[selectedAgentId]) {
          onUpdateAgentStorage(selectedAgentId, overview.agents[selectedAgentId]);
        }
        onAddToast?.('info', 'Memory Backends Synced', 'Loaded latest storage settings from persistence.');
      }
      await runLivePing(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void fetchMemoryBackendState().then((overview) => {
      const resolvedUrl = overview?.everos?.serverUrl;
      if (resolvedUrl) {
        setDetectedEverosUrl(resolvedUrl);
      }
      if (overview?.success && overview.agents) {
        if (!embedded && onUpdateFleetStorage) {
          onUpdateFleetStorage(overview.agents);
        } else if (
          embedded &&
          resolvedUrl &&
          rawStorage.memoryBackend === 'everos' &&
          (!rawStorage.vectorDbUrl || rawStorage.vectorDbUrl === 'http://everos:8080')
        ) {
          onUpdateAgentStorage(selectedAgentId, { ...rawStorage, vectorDbUrl: resolvedUrl });
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, selectedAgentId]);

  const handleAutoConfigureEveros = async (applyAll: boolean) => {
    setIsAutoConfiguring(true);
    setSaveNotice(null);
    try {
      const res = await autoConfigureEverosMemory(applyAll ? {} : { agentId: selectedAgentId });
      if (!res.success) {
        const err = res.error || 'Failed to auto-configure bundled EverOS.';
        setSaveNotice({ ok: false, text: err });
        onAddToast?.('error', 'Auto-Configure Failed', err);
        return;
      }
      if (res.serverUrl) {
        setDetectedEverosUrl(res.serverUrl);
      }
      if (applyAll && res.agents && onUpdateFleetStorage) {
        onUpdateFleetStorage(res.agents);
      } else if (res.agents?.[selectedAgentId]) {
        onUpdateAgentStorage(selectedAgentId, res.agents[selectedAgentId]);
      } else if (res.serverUrl) {
        onUpdateAgentStorage(selectedAgentId, {
          ...buildDefaultStorageForBackend('everos', selectedAgentId, rawStorage),
          vectorDbUrl: res.serverUrl,
        });
      }
      if (res.probe) {
        if (typeof res.probe.latencyMs === 'number') setLiveLatencyMs(res.probe.latencyMs);
        setPingCount((prev) => prev + 1);
        setLastCheckedAt(res.probe.checkedAt || new Date().toISOString());
        setConnectionState(res.probe.reachable ? 'connected' : 'standby');
        setTestResult({
          success: true,
          reachable: res.probe.reachable,
          pathWritable: true,
          latencyMs: res.probe.latencyMs,
          checkedAt: res.probe.checkedAt,
          backend: 'everos',
          target: res.probe.target || res.serverUrl,
          probedUrl: res.probe.probedUrl,
          httpStatus: res.probe.httpStatus,
          errorDetail: res.probe.errorDetail || undefined,
          message: res.message,
        });
      }
      const msg = res.message || `Configured bundled EverOS (${res.serverUrl || detectedEverosUrl}).`;
      setSaveNotice({ ok: true, text: msg });
      onAddToast?.(res.probe?.reachable ? 'success' : 'info', 'EverOS Auto-Configured', msg);
    } finally {
      setIsAutoConfiguring(false);
    }
  };

  const updateField = <K extends keyof StorageConfig>(key: K, value: StorageConfig[K]) => {
    setSaveNotice(null);
    onUpdateAgentStorage(selectedAgentId, {
      ...rawStorage,
      [key]: value,
    });
  };

  const handleSelectEngine = (backend: MemoryBackend) => {
    setTestResult(null);
    setSaveNotice(null);
    const meta = MEMORY_BACKEND_META[backend] || MEMORY_BACKEND_META.everos;
    const isAutoPrefix = Object.values(MEMORY_BACKEND_META).some((m) =>
      (rawStorage.dbPath || '').startsWith(m.defaultPathPrefix)
    );
    const nextDbPath =
      !rawStorage.dbPath || isAutoPrefix
        ? `${meta.defaultPathPrefix}/${backend === 'sqlite' ? `${selectedAgentId}/memory.db` : selectedAgentId}`
        : rawStorage.dbPath;
    const isAutoUrl =
      !rawStorage.vectorDbUrl ||
      rawStorage.vectorDbUrl === 'http://everos:8080' ||
      rawStorage.vectorDbUrl === detectedEverosUrl ||
      Object.values(MEMORY_BACKEND_META).some((m) => m.defaultUrl && rawStorage.vectorDbUrl === m.defaultUrl);
    const targetDefaultUrl = backend === 'everos' ? detectedEverosUrl : meta.defaultUrl;
    const nextUrl = isAutoUrl ? targetDefaultUrl : rawStorage.vectorDbUrl;

    onUpdateAgentStorage(selectedAgentId, {
      ...rawStorage,
      memoryBackend: backend,
      dbPath: nextDbPath,
      vectorDbUrl: nextUrl,
      embeddingCacheSizeMb:
        rawStorage.embeddingCacheSizeMb ??
        getRecommendedEmbeddingCacheMb(selectedAgentId, backend),
      ...(backend === 'everos' && rawStorage.hybridAlpha === undefined ? { hybridAlpha: 0.6 } : {}),
      ...(backend === 'chroma' && !rawStorage.collectionName ? { collectionName: `${selectedAgentId}_memory` } : {}),
      ...(backend === 'redis' && !rawStorage.redisPrefix ? { redisPrefix: `clawdock:${selectedAgentId}:` } : {}),
      ...(backend === 'redis' && rawStorage.ttlSeconds === undefined ? { ttlSeconds: 86400 } : {}),
      syncWithEverOS: backend === 'everos' ? true : rawStorage.syncWithEverOS,
    });
  };

  const handleResetEnginePreset = () => {
    const presetBackend: MemoryBackend = MEMORY_BACKEND_META[rawStorage.memoryBackend]
      ? rawStorage.memoryBackend
      : 'everos';
    const preset = buildDefaultStorageForBackend(presetBackend, selectedAgentId, rawStorage);
    onUpdateAgentStorage(selectedAgentId, preset);
    setTestResult(null);
    setSaveNotice({ ok: true, text: `Applied recommended ${MEMORY_BACKEND_META[presetBackend].label} defaults.` });
  };

  const handleTest = async () => {
    await runLivePing(false);
  };

  const handleSave = async (applyToAll: boolean) => {
    if (applyToAll) setIsApplyingAll(true);
    else setIsSaving(true);
    setSaveNotice(null);
    try {
      const res = await saveMemoryBackendConfig(selectedAgentId, rawStorage, applyToAll);
      if (!res.success) {
        const err = res.error || 'Failed to save memory backend configuration.';
        setSaveNotice({ ok: false, text: err });
        onAddToast?.('error', 'Save Failed', err);
        return;
      }
      if (applyToAll && res.agents && onUpdateFleetStorage) {
        onUpdateFleetStorage(res.agents);
      } else if (res.storage) {
        onUpdateAgentStorage(selectedAgentId, res.storage);
      }
      const msg = res.message || 'Memory backend configuration saved.';
      setSaveNotice({ ok: true, text: msg });
      onAddToast?.('success', applyToAll ? 'Fleet Memory Updated' : 'Memory Backend Saved', msg);
    } finally {
      setIsSaving(false);
      setIsApplyingAll(false);
    }
  };

  const activeMeta = MEMORY_BACKEND_META[rawStorage.memoryBackend || 'everos'] || MEMORY_BACKEND_META.everos;

  return (
    <div className="space-y-6 animate-in fade-in duration-300" data-testid="memory-backend-tab">
      {!embedded && (
        <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <Database className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
                  Memory Backend Architecture
                </h2>
                <span className="text-xs font-mono text-slate-600 dark:text-slate-400">
                  {activeMeta.label} · {currentAgent?.name || selectedAgentId}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Configure per-agent episodic &amp; vector storage engines, database mount paths, summarization cadence, and connection health.
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                data-testid="auto-configure-everos-btn"
                onClick={() => void handleAutoConfigureEveros(true)}
                disabled={isAutoConfiguring}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-50 text-emerald-800 dark:text-emerald-200 border border-emerald-500/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title={`Configure all 4 agents to use bundled EverOS at ${detectedEverosUrl} and sync .env files`}
              >
                <Sparkles className={`w-3.5 h-3.5 ${isAutoConfiguring ? 'animate-spin' : ''}`} />
                <span>{isAutoConfiguring ? 'Configuring EverOS...' : 'Auto-Configure EverOS'}</span>
              </button>

              <button
                type="button"
                data-testid="refresh-memory-backend-btn"
                onClick={() => void syncFromBackend()}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>

              {onNavigateEverOS && (
                <button
                  type="button"
                  data-testid="open-everos-hub-btn"
                  onClick={onNavigateEverOS}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Brain className="w-3.5 h-3.5" />
                  <span>Open EverOS Hub</span>
                </button>
              )}
            </div>
          </div>

          {onSelectAgent && (
            <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
              {activeList.map((ag) => {
                const isSelected = ag.id === selectedAgentId;
                const agEngine = configs[ag.id]?.storage?.memoryBackend || 'everos';
                return (
                  <button
                    key={ag.id}
                    type="button"
                    data-testid={`memory-agent-tab-${ag.id}`}
                    onClick={() => onSelectAgent(ag.id)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/20'
                        : 'bg-slate-50/90 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <ContainerHealthDot status={ag.status} size="xs" />
                    <span>{ag.name}</span>
                    <span className={`font-mono text-[10px] ${isSelected ? 'text-indigo-100' : 'text-slate-500'}`}>
                      {agEngine}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Main Editor Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Engine Selector */}
        <div className="lg:col-span-5 bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Storage Engine</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Select how {currentAgent?.name || selectedAgentId} persists long-term context.
              </p>
            </div>
            <button
              type="button"
              data-testid="reset-memory-preset-btn"
              onClick={handleResetEnginePreset}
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
              const isSelected = rawStorage.memoryBackend === engineId;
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
                  onClick={() => handleSelectEngine(engineId)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer space-y-1.5 ${
                    isSelected
                      ? 'bg-indigo-600/15 border-indigo-500/60 text-slate-900 dark:text-white'
                      : 'bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-600 dark:text-slate-400'}`} />
                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">{meta.label}</span>
                    </div>
                    <code className={`text-[10px] font-mono shrink-0 ${isSelected ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-500'}`}>
                      {engineId}
                    </code>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">{meta.tagline}</p>
                  <div className="text-[10px] text-slate-500 font-mono">
                    {meta.highlights.join(' · ')}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Parameters & Verification */}
        <div className="lg:col-span-7 bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span>{activeMeta.label} Parameters</span>
                </h3>
                <MemoryConnectionStatusIndicator
                  status={connectionState}
                  latencyMs={liveLatencyMs}
                  pingCount={pingCount}
                  lastCheckedAt={lastCheckedAt}
                  backendLabel={activeMeta.label}
                  onPingNow={() => void handleTest()}
                />
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 font-mono truncate">
                {selectedAgentId} · {rawStorage.dbPath}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                data-testid="test-memory-backend-btn"
                onClick={() => void handleTest()}
                disabled={isTesting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-50 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Activity className={`w-3.5 h-3.5 ${isTesting ? 'animate-pulse' : ''}`} />
                <span>{isTesting ? 'Testing...' : 'Test Connection'}</span>
              </button>
              <button
                type="button"
                data-testid="save-memory-backend-btn"
                onClick={() => void handleSave(false)}
                disabled={isSaving || isApplyingAll}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{isSaving ? 'Saving...' : 'Save Backend'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="memory-db-path"
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                <span>Database / Memory Directory Path</span>
              </label>
              <input
                id="memory-db-path"
                data-testid="memory-db-path-input"
                type="text"
                value={rawStorage.dbPath}
                onChange={(e) => updateField('dbPath', e.target.value)}
                placeholder={`${activeMeta.defaultPathPrefix}/${selectedAgentId}`}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="memory-vector-url"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                {rawStorage.memoryBackend === 'redis'
                  ? 'Redis Connection URI'
                  : rawStorage.memoryBackend === 'chroma'
                  ? 'ChromaDB Server Endpoint URL'
                  : rawStorage.memoryBackend === 'everos'
                  ? 'EverOS Server Endpoint URL'
                  : 'Optional Remote Sync / Vector Endpoint'}
              </label>
              <input
                id="memory-vector-url"
                data-testid="memory-vector-url-input"
                type="text"
                value={rawStorage.vectorDbUrl || ''}
                onChange={(e) => updateField('vectorDbUrl', e.target.value)}
                placeholder={
                  rawStorage.memoryBackend === 'everos'
                    ? detectedEverosUrl
                    : activeMeta.defaultUrl || `${detectedEverosUrl} (optional for local-only)`
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {rawStorage.memoryBackend === 'everos' && (
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                  <span>
                    Bundled Docker EverOS: <code className="font-mono text-slate-700 dark:text-slate-300">{detectedEverosUrl}</code>
                  </span>
                  <button
                    type="button"
                    data-testid="use-bundled-everos-btn"
                    onClick={() => void handleAutoConfigureEveros(false)}
                    disabled={isAutoConfiguring}
                    className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 disabled:opacity-50 font-medium cursor-pointer"
                  >
                    {isAutoConfiguring ? 'Syncing...' : 'Use bundled URL & sync .env'}
                  </button>
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="memory-summarize-interval"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Auto-Summarize Interval (Turns)
              </label>
              <input
                id="memory-summarize-interval"
                data-testid="memory-summarize-input"
                type="number"
                min={1}
                max={500}
                value={rawStorage.autoSummarizeInterval}
                onChange={(e) =>
                  updateField(
                    'autoSummarizeInterval',
                    Math.max(1, parseInt(e.target.value, 10) || 25)
                  )
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label
                htmlFor="memory-max-turns"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Max Active History Turns
              </label>
              <input
                id="memory-max-turns"
                data-testid="memory-max-turns-input"
                type="number"
                min={1}
                max={2000}
                value={rawStorage.maxHistoryTurns}
                onChange={(e) =>
                  updateField('maxHistoryTurns', Math.max(1, parseInt(e.target.value, 10) || 100))
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {rawStorage.memoryBackend === 'everos' && (
              <div className="sm:col-span-2 p-4 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800/80 space-y-3">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span className="text-xs font-bold text-slate-900 dark:text-white tracking-wide uppercase">
                    EverOS LLM &amp; Embedding Provider Configuration
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Embedding Provider Base URL
                    </label>
                    <input
                      type="text"
                      value={rawStorage.embeddingBaseUrl || ''}
                      onChange={(e) => updateField('embeddingBaseUrl', e.target.value)}
                      placeholder="http://192.168.1.49:11434/v1"
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Embedding Provider API Key
                    </label>
                    <input
                      type="password"
                      value={rawStorage.embeddingApiKey || ''}
                      onChange={(e) => updateField('embeddingApiKey', e.target.value)}
                      placeholder="env:PICOCLAW_MODEL_API_KEY or secret"
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>
            )}

            {rawStorage.memoryBackend !== 'markdown' && (
              <div className="sm:col-span-2 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Embedding Provider
                    </label>
                    <select
                      value={rawStorage.embeddingProvider || 'ollama'}
                      onChange={(e) => updateField('embeddingProvider', e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="ollama">Ollama (Local / Proxy)</option>
                      <option value="openai">OpenAI API</option>
                      <option value="openrouter">OpenRouter</option>
                      <option value="custom">Custom Endpoint</option>
                    </select>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="memory-embedding-model" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Embedding Model
                      </label>
                      <button
                        type="button"
                        onClick={handleProbeEmbeddingModels}
                        disabled={isProbingEmbeddings}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 font-mono transition-colors disabled:opacity-50"
                        title="Probe provider for available embedding models"
                      >
                        <RefreshCw className={`w-3 h-3 ${isProbingEmbeddings ? 'animate-spin' : ''}`} />
                        {isProbingEmbeddings ? 'Probing...' : 'Probe Models'}
                      </button>
                    </div>
                    <input
                      id="memory-embedding-model"
                      data-testid="memory-embedding-model-input"
                      type="text"
                      value={rawStorage.embeddingModel || ''}
                      onChange={(e) => updateField('embeddingModel', e.target.value)}
                      placeholder={activeMeta.defaultEmbeddingModel}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
                {probedEmbeddingModels.length > 0 && (
                  <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                        Search Probed Models ({probedEmbeddingModels.length} available)
                      </div>
                      <input
                        type="text"
                        value={embeddingModelQuery}
                        onChange={(e) => setEmbeddingModelQuery(e.target.value)}
                        placeholder="Filter embedding models..."
                        className="px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 w-48"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                      {probedEmbeddingModels
                        .filter(m => !embeddingModelQuery || m.value.toLowerCase().includes(embeddingModelQuery.toLowerCase()) || (m.label && m.label.toLowerCase().includes(embeddingModelQuery.toLowerCase())))
                        .map((m) => {
                          const isEmbed = /embed|nomic|bge|mxbai|text-embedding/i.test(m.value);
                          return (
                            <button
                              key={m.value}
                              type="button"
                              onClick={() => updateField('embeddingModel', m.value)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-mono transition-colors flex items-center gap-1.5 ${
                                rawStorage.embeddingModel === m.value
                                  ? 'bg-indigo-600 text-white font-semibold'
                                  : isEmbed
                                  ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-50 dark:hover:bg-indigo-900/60'
                                  : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                              }`}
                            >
                              <span>{m.label || m.value}</span>
                              {isEmbed && (
                                <span className="text-[9px] px-1 py-0.5 rounded bg-indigo-500/20 text-indigo-800 dark:text-indigo-200">
                                  Embedding
                                </span>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {rawStorage.memoryBackend === 'everos' && (
              <div>
                <label
                  htmlFor="memory-hybrid-alpha"
                  className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  <span>Hybrid mRAG Weight (Alpha)</span>
                  <span className="font-mono tabular-nums text-indigo-700 dark:text-indigo-300">
                    {(rawStorage.hybridAlpha ?? 0.6).toFixed(2)}
                  </span>
                </label>
                <input
                  id="memory-hybrid-alpha"
                  data-testid="memory-hybrid-alpha-input"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={rawStorage.hybridAlpha ?? 0.6}
                  onChange={(e) => updateField('hybridAlpha', parseFloat(e.target.value))}
                  className="w-full accent-indigo-500 mt-1.5"
                />
                <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                  <span>BM25 Lexical</span>
                  <span>Dense Vector</span>
                </div>
              </div>
            )}

            {(rawStorage.memoryBackend === 'everos' || selectedAgentId === 'zeroclaw') && (
              <EmbeddingCacheSlider
                value={rawStorage.embeddingCacheSizeMb}
                onChange={(nextSizeMb) => updateField('embeddingCacheSizeMb', nextSizeMb)}
                agentId={selectedAgentId}
                memoryBackend={rawStorage.memoryBackend}
              />
            )}

            {rawStorage.memoryBackend === 'chroma' && (
              <div>
                <label
                  htmlFor="memory-collection-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Chroma Collection Name
                </label>
                <input
                  id="memory-collection-name"
                  data-testid="memory-collection-name-input"
                  type="text"
                  value={rawStorage.collectionName || ''}
                  onChange={(e) => updateField('collectionName', e.target.value)}
                  placeholder={`${selectedAgentId}_memory`}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {rawStorage.memoryBackend === 'redis' && (
              <>
                <div>
                  <label
                    htmlFor="memory-redis-prefix"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Redis Key Namespace Prefix
                  </label>
                  <input
                    id="memory-redis-prefix"
                    data-testid="memory-redis-prefix-input"
                    type="text"
                    value={rawStorage.redisPrefix || ''}
                    onChange={(e) => updateField('redisPrefix', e.target.value)}
                    placeholder={`clawdock:${selectedAgentId}:`}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="memory-ttl-seconds"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Key TTL (Seconds, 0 = Permanent)
                  </label>
                  <input
                    id="memory-ttl-seconds"
                    data-testid="memory-ttl-seconds-input"
                    type="number"
                    min={0}
                    value={rawStorage.ttlSeconds ?? 86400}
                    onChange={(e) =>
                      updateField('ttlSeconds', Math.max(0, parseInt(e.target.value, 10) || 0))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-900 dark:text-white">Sync Memories to EverOS Hub</div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">Mirror episodic summaries into shared graph</div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(rawStorage.syncWithEverOS)}
                onChange={(e) => updateField('syncWithEverOS', e.target.checked)}
                className="h-4 w-4 accent-indigo-500 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-900 dark:text-white">Auto-Prune Expired Context</div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">Compact history beyond max turns limit</div>
              </div>
              <input
                type="checkbox"
                checked={rawStorage.autoPrune !== false}
                onChange={(e) => updateField('autoPrune', e.target.checked)}
                className="h-4 w-4 accent-indigo-500 shrink-0"
              />
            </label>
          </div>

          {(testResult || saveNotice) && (
            <div className="space-y-2">
              {testResult && (
                <div
                  role={testResult.success ? 'status' : 'alert'}
                  data-testid="memory-backend-test-result"
                  className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                    testResult.success && testResult.reachable
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-700/50 text-emerald-800 dark:text-emerald-200'
                      : testResult.success
                      ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-700/50 text-amber-800 dark:text-amber-200'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-700/50 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    {testResult.success && testResult.reachable ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <div>{testResult.message || testResult.error}</div>
                      {testResult.probedUrl && (
                        <div className="font-mono text-[10px] opacity-80 truncate">
                          Probed: {testResult.probedUrl}
                          {typeof testResult.httpStatus === 'number' ? ` (HTTP ${testResult.httpStatus})` : ''}
                        </div>
                      )}
                    </div>
                  </div>
                  {typeof testResult.latencyMs === 'number' && (
                    <span className="font-mono tabular-nums text-[11px] shrink-0">
                      {testResult.latencyMs}ms
                    </span>
                  )}
                </div>
              )}

              {saveNotice && (
                <div
                  role={saveNotice.ok ? 'status' : 'alert'}
                  data-testid="memory-backend-save-notice"
                  className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                    saveNotice.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-700/50 text-emerald-800 dark:text-emerald-200'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-700/50 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  {saveNotice.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{saveNotice.text}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-600 dark:text-slate-400">
              {selectedAgentId === 'picoclaw'
                ? 'Syncs summarize_message_threshold cleanly into picoclaw.json.'
                : selectedAgentId === 'zeroclaw'
                ? 'Writes [storage] section directly into zeroclaw.toml.'
                : 'Persists into agent runtime config and ClawDock persistence store.'}
            </span>

            <button
              type="button"
              data-testid="apply-memory-all-btn"
              onClick={() => void handleSave(true)}
              disabled={isSaving || isApplyingAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>{isApplyingAll ? 'Applying to Fleet...' : 'Apply Engine to All 4 Agents'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Fleet Memory Overview Table (Standalone Mode) */}
      {!embedded && (
        <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Fleet Memory Matrix</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Live memory backend configuration across every orchestrated agent container.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">Agent</th>
                  <th className="px-4 py-3 font-medium">Backend Engine</th>
                  <th className="px-4 py-3 font-medium">Storage Path</th>
                  <th className="px-4 py-3 font-medium">Endpoint URI</th>
                  <th className="px-4 py-3 font-medium text-right">Cache (MB)</th>
                  <th className="px-4 py-3 font-medium text-right">Summarize</th>
                  <th className="px-4 py-3 font-medium text-right">Max Turns</th>
                  <th className="px-5 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {activeList.map((ag) => {
                  const st = configs[ag.id]?.storage || DEFAULT_CONFIGS[ag.id]?.storage;
                  const meta = MEMORY_BACKEND_META[st?.memoryBackend || 'everos'] || MEMORY_BACKEND_META.everos;
                  const isCurrent = ag.id === selectedAgentId;
                  return (
                    <tr
                      key={ag.id}
                      className={`transition-colors ${
                        isCurrent ? 'bg-indigo-600/10' : 'hover:bg-slate-100/80 dark:hover:bg-slate-900/80'
                      }`}
                    >
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          <ContainerHealthDot status={ag.status} size="xs" />
                          <span>{ag.name}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-indigo-700 dark:text-indigo-300 font-medium whitespace-nowrap">
                        {meta.label}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-300">{st?.dbPath || '—'}</td>
                      <td className="px-4 py-3 font-mono text-slate-600 dark:text-slate-400">{st?.vectorDbUrl || 'local'}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-indigo-700 dark:text-indigo-300 text-right">
                        {st?.embeddingCacheSizeMb ?? getRecommendedEmbeddingCacheMb(ag.id, st?.memoryBackend || 'everos')} MB
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 text-right">
                        {st?.autoSummarizeInterval ?? 25}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 text-right">
                        {st?.maxHistoryTurns ?? 100}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {onSelectAgent && (
                          <button
                            type="button"
                            onClick={() => onSelectAgent(ag.id)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                              isCurrent
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {isCurrent ? 'Editing' : 'Configure'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default MemoryBackendTab;
