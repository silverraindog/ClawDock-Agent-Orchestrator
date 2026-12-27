import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Zap,
  Radio,
  Shield,
  Database,
  FileCode,
  Save,
  RotateCcw,
  Check,
  Sliders,
  Terminal,
  RefreshCw,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  Plus,
  Trash2,
  Layers,
  Eye,
  EyeOff,
  Key,
  BookmarkCheck,
  History,
  Upload,
  Play,
  Server
} from 'lucide-react';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';
import {
  AgentFullConfig,
  AgentId,
  LLMProvider,
  ReasoningEffort,
  SandboxMode,
  MemoryBackend,
  AgentInfo,
  LastKnownGoodConfigSnapshot
} from '../types';
import { MODEL_OPTIONS, DEFAULT_CONFIGS, DEFAULT_NATIVE_FILES } from '../data/defaults';
import { AgentFallbackSettings } from './AgentFallbackSettings';
export { AgentFallbackSettings } from './AgentFallbackSettings';
import { validateModelAgainstCatalog } from '../utils/modelValidation';
import {
  fetchAgentLiveConfig,
  fetchProxyModels,
  DEFAULT_LOCAL_MODELS,
  DEFAULT_GENERIC_MODELS,
  DEFAULT_PROVIDER_MODELS,
  ModelOptionItem
} from '../utils/apiBridge';
import { ConfigInjectionAlert, InjectionStatusInfo } from './ConfigInjectionAlert';
import { VerboseLogInspector, VerboseLogData } from './VerboseLogInspector';
import { InlineDiagnosticsEditor } from './InlineDiagnosticsEditor';
import { ZeroClawRepair } from './ZeroClawRepair';
import { ZeroClawSettings } from './ZeroClawSettings';
import { PicoClawSettings } from './PicoClawSettings';
import { HermesSettings } from './HermesSettings';
import { EnvFilesEditor } from './EnvFilesEditor';
import { HermesDiscordSetup } from './HermesDiscordSetup';
import { DiscordGatewayCard } from './DiscordGatewayCard';
import { MemoryBackendTab } from './MemoryBackendTab';
import {
  validateDeepLinkSchema,
  applySingleFix,
  validateFallbackConfiguration,
  VALID_PROVIDERS,
  VALID_SANDBOX_MODES,
  VALID_MEMORY_BACKENDS
} from '../utils/configValidator';
import {
  parseNativeConfigToSchema,
  generateHermesYaml,
  generateZeroClawToml,
  generateOpenClawJson,
  generatePicoClawJson
} from '../utils/configParser';
import {
  AgentPurpose,
  ModelCombinationSuggestion,
  suggestModelCombinations,
  suggestModelCombinationPresets,
  getSuggestedProposersForPurpose,
  getAgentDefaultPurpose,
  PURPOSE_METADATA,
  getModelKeyStatus,
  filterModelsByKeyAvailability,
  KeyContext,
  ModelKeyStatus
} from '../utils/moaSuggestions';
import { YamlEditor } from './YamlEditor';
import { ConfigHeaderToolbar } from './config/ConfigHeaderToolbar';
import { ConfigNativeSubTab } from './config/ConfigNativeSubTab';
import { ConfigChannelsSubTab } from './config/ConfigChannelsSubTab';
import { ConfigCheckpointsSubTab } from './config/ConfigCheckpointsSubTab';
import { ConfigModelProvidersSubTab } from './config/ConfigModelProvidersSubTab';
import { ConfigSystemStorageSubTab } from './config/ConfigSystemStorageSubTab';
import { ConfigDiffRollbackBar } from './config/ConfigDiffRollbackBar';
import { ConfigMcpServersSubTab } from './config/ConfigMcpServersSubTab';
import { getAgentMcpSchemaSpec } from '../utils/agentMcpSchema';

export {
  suggestModelCombinations,
  getSuggestedProposersForPurpose,
  getAgentDefaultPurpose,
  PURPOSE_METADATA,
  getModelKeyStatus,
  filterModelsByKeyAvailability
};
export type { AgentPurpose, ModelCombinationSuggestion, KeyContext, ModelKeyStatus };

/**
 * Reactive hook to map the failover provider connection status into visual states.
 */
export const useFailoverVisualStatus = (
  status: 'untested' | 'testing' | 'connected' | 'failed'
) => {
  return React.useMemo(() => {
    switch (status) {
      case 'connected':
        return {
          label: 'Connected',
          className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
          dotColor: 'bg-emerald-400',
          icon: 'Check'
        };
      case 'failed':
        return {
          label: 'Disconnected',
          className: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
          dotColor: 'bg-rose-400',
          icon: 'AlertCircle'
        };
      case 'testing':
        return {
          label: 'Verifying...',
          className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35 animate-pulse',
          dotColor: 'bg-amber-400',
          icon: 'RefreshCw'
        };
      default:
        return {
          label: 'Disconnected',
          className: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300/85 dark:border-slate-700/85',
          dotColor: 'bg-slate-500',
          icon: 'AlertCircle'
        };
    }
  }, [status]);
};

export interface ConfigTabProps {
  agentId: AgentId;
  initialNative?: boolean;
  config: AgentFullConfig;
  onChangeConfig: (newConfig: AgentFullConfig) => void;
  onSaveConfig: (restartContainer?: boolean, manualNativeContent?: string, skipConfirm?: boolean) => void | Promise<void>;
  onResetDefaults: () => void;
  isSaving?: boolean;
  onInjectConfig?: (agentId: AgentId) => Promise<void> | void;
  injectionStatus?: InjectionStatusInfo | null;
  onDismissInjectionStatus?: () => void;
  externalVerboseLog?: VerboseLogData | null;
  onExecuteCommand?: (command: string) => Promise<void> | void;
  allConfigs?: Record<AgentId, AgentFullConfig>;
  allAgents?: AgentInfo[];
  onUpdateAgentConfig?: (agentId: AgentId, newCfg: AgentFullConfig) => void;
  lastKnownGoodSnapshot?: LastKnownGoodConfigSnapshot | null;
  onRestoreLastKnownGood?: (agentId?: AgentId) => void;
  onSaveLastKnownGoodCheckpoint?: (agentId?: AgentId, note?: string) => void;
  checkpointHistory?: LastKnownGoodConfigSnapshot[];
  onRestoreSpecificCheckpoint?: (snapshot: LastKnownGoodConfigSnapshot) => void;
  onDeleteCheckpoint?: (checkpointId: string) => void;
  onTestConnection?: (provider?: string, apiKey?: string, baseUrl?: string) => Promise<any>;
  handleTestConnection?: (provider?: string, apiKey?: string, baseUrl?: string) => Promise<any>;
  connectionStatus?: { status: string; message: string } | null;
  canUndo?: boolean;
  canRedo?: boolean;
  undoCount?: number;
  redoCount?: number;
  isDirty?: boolean;
  dirtyCount?: number;
  onUndo?: () => void;
  onRedo?: () => void;
  onResetToSaved?: () => void;
  stagedNativeContent?: string;
  onChangeNativeDraft?: (content: string | null) => void;
  isReadOnly?: boolean;
}

type ConfigSubTab = 'model' | 'moa' | 'channels' | 'discord' | 'mcp-servers' | 'memory-backend' | 'system' | 'native' | 'checkpoints' | 'hermes' | 'zeroclaw' | 'picoclaw' | 'env';

const GenericConfigTab: React.FC<ConfigTabProps> = ({
  agentId,
  initialNative = false,
  config,
  onChangeConfig,
  onSaveConfig,
  onResetDefaults,
  isSaving = false,
  onInjectConfig,
  injectionStatus = null,
  onDismissInjectionStatus,
  externalVerboseLog = null,
  onExecuteCommand,
  allConfigs,
  allAgents = [],
  onUpdateAgentConfig,
  lastKnownGoodSnapshot = null,
  onRestoreLastKnownGood,
  onSaveLastKnownGoodCheckpoint,
  checkpointHistory = [],
  onRestoreSpecificCheckpoint,
  onDeleteCheckpoint,
  onTestConnection,
  handleTestConnection,
  connectionStatus = null,
  canUndo = false,
  canRedo = false,
  undoCount = 0,
  redoCount = 0,
  isDirty = false,
  dirtyCount = 0,
  onUndo,
  onRedo,
  onResetToSaved,
  stagedNativeContent,
  onChangeNativeDraft,
  isReadOnly = false,
}) => {
  const safeConfig: AgentFullConfig = config || DEFAULT_CONFIGS[agentId] || DEFAULT_CONFIGS['hermes-agent'];
  const activeAgent = allAgents.find(a => a.id === agentId);
  const nativeMeta = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
  const nativeFormat = (nativeMeta?.format === 'toml' ? 'toml' : nativeMeta?.format === 'json' ? 'json' : 'yaml') as 'yaml' | 'toml' | 'json';

  const [subTab, setSubTab] = useState<ConfigSubTab>(initialNative ? 'native' : agentId === 'hermes-agent' ? 'hermes' : 'model');
  const [showApiKey, setShowApiKey] = useState(false);
  const [showVerboseLog, setShowVerboseLog] = useState(false);
  const [probedModels, setProbedModels] = useState<ModelOptionItem[]>([]);
  const [isProbingModels, setIsProbingModels] = useState(false);
  const [modelAdvisory, setModelAdvisory] = useState<string | null>(null);
  const [customEnvKey, setCustomEnvKey] = useState('');
  const [customEnvVal, setCustomEnvVal] = useState('');
  const [cliCommandInput, setCliCommandInput] = useState('');

  const buildNativeText = (cfg: AgentFullConfig, existingNative?: string): string => {
    try {
      if (agentId === 'hermes-agent') return generateHermesYaml(cfg, existingNative);
      if (agentId === 'zeroclaw') return generateZeroClawToml(cfg, existingNative);
      if (agentId === 'openclaw') return generateOpenClawJson(cfg, existingNative);
      if (agentId === 'picoclaw') return generatePicoClawJson(cfg, existingNative);
      return JSON.stringify(cfg, null, 2);
    } catch {
      if (agentId === 'openclaw') {
        try {
          return generateOpenClawJson(cfg);
        } catch {
          try {
            return generateOpenClawJson({
              ...cfg,
              channels: {
                ...(cfg.channels || {}),
                discord: {
                  ...(cfg.channels?.discord || {}),
                  guildIds: ''
                }
              }
            });
          } catch {}
        }
      }
      return existingNative || JSON.stringify(cfg, null, 2);
    }
  };

  const hasInitialStagedNative =
    typeof stagedNativeContent === 'string' && stagedNativeContent.trim().length > 0;
  const liveNativeBaselineRef = useRef<string | null>(
    lastKnownGoodSnapshot?.nativeContent && lastKnownGoodSnapshot.nativeContent.trim().length > 0
      ? lastKnownGoodSnapshot.nativeContent
      : null
  );
  const prevSnapshotIdRef = useRef<string | undefined>(lastKnownGoodSnapshot?.id);
  const prevStagedNativeRef = useRef<string | undefined>(stagedNativeContent);
  const [savedAckRevision, setSavedAckRevision] = useState(0);

  const [nativeContent, setNativeContent] = useState<string>(() => {
    if (hasInitialStagedNative) return stagedNativeContent as string;
    if (lastKnownGoodSnapshot?.nativeContent && lastKnownGoodSnapshot.nativeContent.trim().length > 0) {
      return lastKnownGoodSnapshot.nativeContent;
    }
    return buildNativeText(safeConfig);
  });
  const [isNativeDraftDirty, setIsNativeDraftDirty] = useState(hasInitialStagedNative);
  const hasManualNativeEditRef = useRef(hasInitialStagedNative);
  const uiSyncKey = JSON.stringify([
    agentId,
    safeConfig.model?.model,
    safeConfig.model?.provider,
    safeConfig.model?.baseUrl,
    safeConfig.channels?.discord,
    safeConfig.storage
  ]);
  const lastUiSyncKeyRef = useRef(uiSyncKey);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;
    void fetchAgentLiveConfig(agentId).then(live => {
      if (active && live?.success && typeof live.nativeContent === 'string' && live.nativeContent.trim()) {
        liveNativeBaselineRef.current = live.nativeContent;
        if (!hasManualNativeEditRef.current) {
          setNativeContent(isDirty ? buildNativeText(safeConfig, live.nativeContent) : live.nativeContent);
        }
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [agentId]);

  useEffect(() => {
    if (lastUiSyncKeyRef.current === uiSyncKey) return;
    lastUiSyncKeyRef.current = uiSyncKey;
    if (hasManualNativeEditRef.current) return;
    if (!isDirty && liveNativeBaselineRef.current) {
      setNativeContent(liveNativeBaselineRef.current);
      return;
    }
    setNativeContent(prev => buildNativeText(safeConfig, prev));
  }, [uiSyncKey, safeConfig, isDirty]);

  useEffect(() => {
    const nextId = lastKnownGoodSnapshot?.id;
    if (nextId && nextId !== prevSnapshotIdRef.current) {
      prevSnapshotIdRef.current = nextId;
      if (lastKnownGoodSnapshot?.nativeContent && lastKnownGoodSnapshot.nativeContent.trim()) {
        liveNativeBaselineRef.current = lastKnownGoodSnapshot.nativeContent;
        setNativeContent(lastKnownGoodSnapshot.nativeContent);
      }
      hasManualNativeEditRef.current = false;
      setIsNativeDraftDirty(false);
      setSavedAckRevision(v => v + 1);
    } else {
      prevSnapshotIdRef.current = nextId;
    }
  }, [lastKnownGoodSnapshot?.id, lastKnownGoodSnapshot?.nativeContent]);

  useEffect(() => {
    const prev = prevStagedNativeRef.current;
    prevStagedNativeRef.current = stagedNativeContent;
    if (typeof prev === 'string' && stagedNativeContent === undefined) {
      hasManualNativeEditRef.current = false;
      setIsNativeDraftDirty(false);
      if (lastKnownGoodSnapshot?.nativeContent && lastKnownGoodSnapshot.nativeContent.trim()) {
        liveNativeBaselineRef.current = lastKnownGoodSnapshot.nativeContent;
        setNativeContent(lastKnownGoodSnapshot.nativeContent);
      } else if (liveNativeBaselineRef.current) {
        setNativeContent(liveNativeBaselineRef.current);
      } else {
        setNativeContent(buildNativeText(safeConfig));
      }
      setSavedAckRevision(v => v + 1);
    }
  }, [stagedNativeContent, lastKnownGoodSnapshot?.nativeContent]);

  const diagnostics = useMemo(() => {
    return validateDeepLinkSchema(nativeContent, safeConfig, nativeFormat, agentId);
  }, [nativeContent, safeConfig, nativeFormat, agentId]);

  const fallbackValidation = useMemo(() => {
    return validateFallbackConfiguration(safeConfig);
  }, [safeConfig]);

  const availableModels: ModelOptionItem[] = useMemo(() => {
    if (probedModels.length > 0) return probedModels;
    const prov = safeConfig.model?.provider || 'ollama';
    return DEFAULT_PROVIDER_MODELS[prov] || MODEL_OPTIONS[prov] || DEFAULT_LOCAL_MODELS || DEFAULT_GENERIC_MODELS;
  }, [probedModels, safeConfig.model?.provider]);

  const moaPresets = useMemo(() => {
    const purpose = getAgentDefaultPurpose(agentId);
    return suggestModelCombinationPresets(purpose, {
      provider: safeConfig.model?.provider,
      keyContext: {
        primaryProvider: safeConfig.model?.provider,
        primaryApiKey: safeConfig.model?.apiKey,
        fallbackProvider: safeConfig.fallback?.provider || safeConfig.fallback?.fallbackProvider,
        fallbackApiKey: safeConfig.fallback?.apiKey,
        fallbackEnabled: safeConfig.fallback?.enabled
      }
    });
  }, [agentId, safeConfig.model?.provider, safeConfig.model?.apiKey, safeConfig.fallback]);

  const updateModelField = <K extends keyof AgentFullConfig['model']>(
    field: K,
    value: AgentFullConfig['model'][K]
  ) => {
    onChangeConfig({
      ...safeConfig,
      model: {
        ...safeConfig.model,
        [field]: value
      }
    });
  };

  const handleProbeLiveModels = async () => {
    setIsProbingModels(true);
    try {
      const res = await fetchProxyModels(
        safeConfig.model?.baseUrl,
        safeConfig.model?.provider,
        safeConfig.model?.apiKey,
        agentId
      );
      if (res.models && res.models.length > 0) {
        setProbedModels(res.models);
      }
      const valRes = await validateModelAgainstCatalog(
        safeConfig.model?.model || '',
        safeConfig.model?.baseUrl,
        safeConfig.model?.provider
      );
      setModelAdvisory(valRes.message || null);
    } finally {
      setIsProbingModels(false);
    }
  };

  const handleSyncFromLiveFile = async () => {
    const live = await fetchAgentLiveConfig(agentId);
    if (live.success && live.nativeContent) {
      hasManualNativeEditRef.current = false;
      setIsNativeDraftDirty(false);
      onChangeNativeDraft?.(null);
      liveNativeBaselineRef.current = live.nativeContent;
      setNativeContent(live.nativeContent);
      setSavedAckRevision(v => v + 1);
    }
    if (live.success && live.configSchema) {
      onChangeConfig(live.configSchema);
    }
  };

  const handleResetToSaved = () => {
    hasManualNativeEditRef.current = false;
    setIsNativeDraftDirty(false);
    onChangeNativeDraft?.(null);
    const baseline =
      (lastKnownGoodSnapshot?.nativeContent && lastKnownGoodSnapshot.nativeContent.trim()
        ? lastKnownGoodSnapshot.nativeContent
        : null) ||
      liveNativeBaselineRef.current ||
      buildNativeText(safeConfig);
    setNativeContent(baseline);
    setSavedAckRevision(v => v + 1);
    onResetToSaved?.();
  };

  const testConnFn = onTestConnection || handleTestConnection;

  const mcpSchemaSpec = useMemo(() => getAgentMcpSchemaSpec(agentId), [agentId]);

  const subTabs: { id: ConfigSubTab; label: string; icon: React.ComponentType<any>; badge?: number }[] = [
    ...(agentId === 'hermes-agent'
      ? [
          { id: 'hermes' as const, label: 'Hermes Settings', icon: Sliders },
          { id: 'discord' as const, label: 'Discord Setup', icon: Radio },
        ]
      : []),
    ...(agentId === 'zeroclaw'
      ? [
          { id: 'zeroclaw' as const, label: 'Runtime Profile', icon: Sliders },
        ]
      : []),
    ...(agentId === 'picoclaw'
      ? [
          { id: 'picoclaw' as const, label: 'Launcher Settings', icon: Sliders },
        ]
      : []),
    { id: 'env', label: 'Environment Files', icon: FileCode },
    { id: 'model', label: 'Model & Providers', icon: Zap },
    { id: 'moa', label: 'MoA & Failover', icon: Layers },
    { id: 'channels', label: 'Channels', icon: Radio },
    ...(mcpSchemaSpec
      ? [
          { id: 'mcp-servers' as const, label: 'MCP Servers', icon: Server },
        ]
      : []),
    { id: 'memory-backend', label: 'Memory Backend', icon: Database },
    { id: 'system', label: 'System & Security', icon: Shield },
    {
      id: 'native',
      label: `Native (${nativeMeta?.fileName || 'config'})`,
      icon: FileCode,
      badge: diagnostics.issues.length > 0 ? diagnostics.issues.length : undefined
    },
    {
      id: 'checkpoints',
      label: 'Checkpoints',
      icon: History,
      badge: checkpointHistory.length > 0 ? checkpointHistory.length : undefined
    }
  ];

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <ConfigHeaderToolbar
        agentId={agentId}
        agentName={activeAgent?.name || agentId}
        fileName={nativeMeta?.fileName || 'config.yaml'}
        isSaving={isSaving}
        isReadOnly={isReadOnly}
        saveDisabled={
          isReadOnly ||
          isSaving ||
          ((subTab === 'hermes' || subTab === 'zeroclaw' || subTab === 'picoclaw' || subTab === 'env') &&
            !isDirty &&
            !isNativeDraftDirty) ||
          (agentId === 'zeroclaw' && (subTab === 'native' || subTab === 'mcp-servers'))
        }
        canUndo={canUndo}
        canRedo={canRedo}
        undoCount={undoCount}
        redoCount={redoCount}
        isDirty={isDirty || isNativeDraftDirty}
        dirtyCount={isNativeDraftDirty ? Math.max(1, dirtyCount) : dirtyCount}
        onUndo={onUndo}
        onRedo={onRedo}
        onResetToSaved={onResetToSaved ? handleResetToSaved : undefined}
        onInjectConfig={onInjectConfig}
        onSaveLastKnownGoodCheckpoint={onSaveLastKnownGoodCheckpoint}
        onResetDefaults={onResetDefaults}
        onSaveFile={() => onSaveConfig(false, (subTab === 'native' || subTab === 'mcp-servers' || isNativeDraftDirty) && agentId !== 'zeroclaw' ? nativeContent : undefined)}
        onSaveAndApply={() => onSaveConfig(true, (subTab === 'native' || subTab === 'mcp-servers' || isNativeDraftDirty) && agentId !== 'zeroclaw' ? nativeContent : undefined)}
      />

      {/* Pre-apply diff preview & one-click rollback */}
      <ConfigDiffRollbackBar
        agentId={agentId}
        currentConfig={safeConfig}
        lastKnownGoodSnapshot={lastKnownGoodSnapshot}
        isDirty={isDirty || isNativeDraftDirty}
        isReadOnly={isReadOnly}
        onResetToSaved={onResetToSaved ? handleResetToSaved : undefined}
        onRestoreConfig={(snapshotCfg) => onChangeConfig(snapshotCfg)}
      />

      {/* Injection Alert & Optional Verbose Log Toggle */}
      {injectionStatus && onDismissInjectionStatus && (
        <div className="space-y-2">
          <ConfigInjectionAlert
            info={injectionStatus}
            currentAgentId={agentId}
            onDismiss={onDismissInjectionStatus}
            onRetry={onInjectConfig}
            onRestoreLastKnownGood={onRestoreLastKnownGood}
            hasLastKnownGood={Boolean(lastKnownGoodSnapshot)}
          />
          {externalVerboseLog && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowVerboseLog(v => !v)}
                className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 underline cursor-pointer"
              >
                {showVerboseLog ? 'Hide Verbose Execution Log' : 'Inspect Verbose Execution Log'}
              </button>
            </div>
          )}
          {showVerboseLog && externalVerboseLog && (
            <VerboseLogInspector
              data={externalVerboseLog}
              onClose={() => setShowVerboseLog(false)}
            />
          )}
        </div>
      )}

      {/* Sub-Tabs */}
      <div
        role="tablist"
        aria-label="Agent configuration sections"
        onKeyDown={(e) =>
          handleAriaTabListKeyDown(
            e,
            subTabs.map((tab) => tab.id),
            subTab,
            setSubTab
          )
        }
        className="flex items-center gap-1.5 flex-wrap border-b border-slate-200 dark:border-slate-800 pb-3"
      >
        {subTabs.map(tab => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                  : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                    active ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {subTab === 'hermes' && <HermesSettings />}

      {subTab === 'zeroclaw' && agentId === 'zeroclaw' && (
        <ZeroClawSettings
          embedded
          config={safeConfig}
          allAgents={allAgents}
          allConfigs={allConfigs}
          onChangeConfig={onChangeConfig}
          onUpdateAgentConfig={onUpdateAgentConfig}
          onOpenMemoryBackendTab={() => setSubTab('memory-backend')}
        />
      )}

      {subTab === 'picoclaw' && agentId === 'picoclaw' && (
        <PicoClawSettings
          embedded
          config={safeConfig}
          allAgents={allAgents}
          allConfigs={allConfigs}
          onChangeConfig={onChangeConfig}
          onUpdateAgentConfig={onUpdateAgentConfig}
          onOpenMemoryBackendTab={() => setSubTab('memory-backend')}
        />
      )}

      {subTab === 'discord' && agentId === 'hermes-agent' && (
        <HermesDiscordSetup
          config={safeConfig}
          onChangeConfig={onChangeConfig}
          onSaveConfig={(restart) => onSaveConfig(restart)}
        />
      )}

      {subTab === 'env' && <EnvFilesEditor agentId={agentId} />}

      {subTab === 'memory-backend' && (
        <MemoryBackendTab
          embedded
          agents={allAgents}
          selectedAgentId={agentId}
          configs={{
            ...DEFAULT_CONFIGS,
            ...(allConfigs || {}),
            [agentId]: safeConfig,
          }}
          onUpdateAgentStorage={(targetId, storage) => {
            if (targetId === agentId) {
              onChangeConfig({ ...safeConfig, storage });
            } else if (onUpdateAgentConfig) {
              const prevTarget = allConfigs?.[targetId] || DEFAULT_CONFIGS[targetId];
              onUpdateAgentConfig(targetId, { ...prevTarget, storage });
            }
          }}
          onUpdateFleetStorage={(updatedMap) => {
            if (updatedMap[agentId]) {
              onChangeConfig({ ...safeConfig, storage: updatedMap[agentId] });
            }
            if (onUpdateAgentConfig) {
              (Object.keys(updatedMap) as AgentId[]).forEach((id) => {
                if (id !== agentId) {
                  const prevTarget = allConfigs?.[id] || DEFAULT_CONFIGS[id];
                  onUpdateAgentConfig(id, { ...prevTarget, storage: updatedMap[id] });
                }
              });
            }
          }}
          onSaveAgentConfig={(restart) => onSaveConfig(restart)}
        />
      )}

      {/* 1. MODEL & PROVIDERS */}
      {subTab === 'model' && (
        <ConfigModelProvidersSubTab
          agentId={agentId}
          safeConfig={safeConfig}
          availableModels={availableModels}
          modelAdvisory={modelAdvisory}
          isProbingModels={isProbingModels}
          showApiKey={showApiKey}
          cliCommandInput={cliCommandInput}
          connectionStatus={connectionStatus}
          onChangeConfig={onChangeConfig}
          updateModelField={updateModelField}
          onProbeLiveModels={handleProbeLiveModels}
          onTestConnection={testConnFn}
          onClearProbedModels={() => setProbedModels([])}
          onToggleShowApiKey={() => setShowApiKey((s) => !s)}
          onChangeCliCommandInput={setCliCommandInput}
          onExecuteCommand={onExecuteCommand}
        />
      )}

      {/* 2. MOA & FAILOVER */}
      {subTab === 'moa' && (
        <div className="space-y-6">
          {!fallbackValidation.isValid || fallbackValidation.warnings.length > 0 ? (
            <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 space-y-1">
              {[...fallbackValidation.errors, ...fallbackValidation.warnings].map((msg, i) => (
                <div key={i} className="flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>{msg}</span>
                </div>
              ))}
            </div>
          ) : null}

          {/* Quick Purpose MoA Combination Suggestions */}
          <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                Recommended Mixture-of-Agents Presets
              </h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {moaPresets.slice(0, 3).map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    onChangeConfig({
                      ...safeConfig,
                      moa: {
                        ...safeConfig.moa,
                        enabled: true,
                        proposerModels: preset.proposers,
                        aggregatorModel: preset.aggregator,
                        rounds: preset.rounds
                      }
                    });
                  }}
                  className="text-left p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/50 transition-all cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">{preset.name}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono">
                      {preset.rounds}R
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">{preset.description}</p>
                  <div className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 truncate">
                    Agg: {preset.aggregator}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <AgentFallbackSettings
            config={safeConfig}
            onChangeConfig={onChangeConfig}
            agentId={agentId}
          />
        </div>
      )}

      {/* 3. CHANNELS */}
      {subTab === 'channels' && (
        <ConfigChannelsSubTab
          agentId={agentId}
          safeConfig={safeConfig}
          onChangeConfig={onChangeConfig}
          onSaveConfig={(restart) => onSaveConfig(restart)}
        />
      )}

      {/* 3b. SCHEMA-DEPENDENT MCP SERVERS */}
      {subTab === 'mcp-servers' && mcpSchemaSpec && (
        agentId === 'zeroclaw' ? (
          <ZeroClawSettings
            key="zeroclaw-mcp"
            embedded
            initialConfigSubTab="mcp"
            config={safeConfig}
            allAgents={allAgents}
            allConfigs={allConfigs}
            onChangeConfig={onChangeConfig}
            onUpdateAgentConfig={onUpdateAgentConfig}
            onOpenMemoryBackendTab={() => setSubTab('memory-backend')}
          />
        ) : (
          <ConfigMcpServersSubTab
            agentId={agentId}
            spec={mcpSchemaSpec}
            nativeContent={nativeContent}
            fileName={nativeMeta?.fileName || 'config'}
            isReadOnly={isReadOnly}
            savedRevision={savedAckRevision}
            onUpdateNativeContent={(next) => {
              hasManualNativeEditRef.current = true;
              setIsNativeDraftDirty(true);
              setNativeContent(next);
              onChangeNativeDraft?.(next);
            }}
            onOpenZeroClawSafeForm={() => setSubTab('zeroclaw')}
            onOpenNativeTab={() => setSubTab('native')}
          />
        )
      )}

      {/* 4. SYSTEM, SECURITY, STORAGE & ENV */}
      {subTab === 'system' && (
        <ConfigSystemStorageSubTab
          agentId={agentId}
          safeConfig={safeConfig}
          customEnvKey={customEnvKey}
          customEnvVal={customEnvVal}
          onChangeConfig={onChangeConfig}
          onOpenMemoryBackend={() => setSubTab('memory-backend')}
          onChangeCustomEnvKey={setCustomEnvKey}
          onChangeCustomEnvVal={setCustomEnvVal}
        />
      )}

      {/* 5. NATIVE CONFIG & DIAGNOSTICS */}
      {subTab === 'native' && (
        <ConfigNativeSubTab
          agentId={agentId}
          safeConfig={safeConfig}
          fileName={nativeMeta?.fileName || 'config'}
          nativeFormat={nativeFormat}
          nativeContent={nativeContent}
          diagnostics={diagnostics}
          lastKnownGoodSnapshot={lastKnownGoodSnapshot}
          onManualContentChange={(val) => {
            hasManualNativeEditRef.current = true;
            setIsNativeDraftDirty(true);
            setNativeContent(val);
            onChangeNativeDraft?.(val);
          }}
          onSyncFromLiveFile={handleSyncFromLiveFile}
          onRefreshTomlPreview={() => setNativeContent(buildNativeText(safeConfig))}
          onRegenerateFromUi={() => {
            hasManualNativeEditRef.current = false;
            setIsNativeDraftDirty(false);
            onChangeNativeDraft?.(null);
            setNativeContent((prev) => buildNativeText(safeConfig, prev));
            setSavedAckRevision(v => v + 1);
          }}
          onChangeConfig={onChangeConfig}
          onRestoreLastKnownGood={onRestoreLastKnownGood}
        />
      )}

      {/* 6. CHECKPOINTS & LAST KNOWN GOOD */}
      {subTab === 'checkpoints' && (
        <ConfigCheckpointsSubTab
          agentId={agentId}
          lastKnownGoodSnapshot={lastKnownGoodSnapshot}
          checkpointHistory={checkpointHistory}
          onRestoreLastKnownGood={onRestoreLastKnownGood}
          onRestoreSpecificCheckpoint={onRestoreSpecificCheckpoint}
          onDeleteCheckpoint={onDeleteCheckpoint}
        />
      )}
    </div>
  );
};

export const ConfigTab: React.FC<ConfigTabProps> = props =>
  <GenericConfigTab key={props.agentId} {...props} />;

export default ConfigTab;
