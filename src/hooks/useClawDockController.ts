import { useState, useEffect, useRef, useCallback } from 'react';
import {
  LayoutDashboard,
  Sliders,
  Boxes,
  Container,
  Terminal,
  Database,
} from 'lucide-react';
import type {
  AgentId,
  AgentInfo,
  AgentFullConfig,
  ChatMessage,
  LastKnownGoodConfigSnapshot,
} from '../types';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';
import {
  apiFetch,
  saveLocalPersistence,
  getLocalAgentStates,
  type AgentExecResult,
  getLocalLastKnownGoodConfigs,
  getLocalCheckpointHistory,
} from '../utils/apiBridge';
import { WORKSPACE_HUBS, type MainTab } from '../config/navigation';
import { getLatestConfigSnapshot, unwrapConfigSnapshot } from '../utils/configDiff';
import { buildDiagnosticSupportBundle, downloadDiagnosticBundle } from '../utils/diagnosticBundle';
import { useToastQueue } from './useToastQueue';
import { useDockerStatus } from './useDockerStatus';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useUiPreferences } from './useUiPreferences';
import { useConfigHistory } from './useConfigHistory';
import { useUnsavedChanges } from './useUnsavedChanges';
import { useGatewayStatus } from './useGatewayStatus';
import { useAgentSkillsState } from './useAgentSkillsState';
import { usePresetsAndCatalog } from './usePresetsAndCatalog';
import { useUpdatesManager } from './useUpdatesManager';
import { isReadOnlyViewerSession, useOperatorSession } from './useOperatorSession';
import { useAgentConsoleAndActions } from './useAgentConsoleAndActions';
import { useAgentFleetBootstrap } from './useAgentFleetBootstrap';
import { useContainerLifecycle, type BulkOperationLog } from './useContainerLifecycle';
import { useConfigPersistence } from './useConfigPersistence';
import { buildCommandPaletteExtraActions } from '../utils/commandPaletteActions';
import { deriveFleetHealthAlerts } from '../utils/healthAlerts';
import type { InjectionStatusInfo } from '../components/ConfigInjectionAlert';
import type { VerboseLogData } from '../components/VerboseLogInspector';

function getVersionFromImage(image?: string): string | null {
  if (!image) return null;
  const parts = image.split(':');
  if (parts.length > 1) {
    const tag = parts[parts.length - 1];
    if (tag && tag !== 'latest') return tag;
  }
  return null;
}

export function useClawDockController() {
  const {
    rbacStatus,
    session: operatorSession,
    tenants,
    loading: authLoading,
    authBusy,
    authError,
    refreshSession,
    bootstrapOwner,
    loginOperator,
    logoutOperator,
    switchTenant,
  } = useOperatorSession();

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isSnapshotHistoryOpen, setIsSnapshotHistoryOpen] = useState(false);
  const [isConfigBundleOpen, setIsConfigBundleOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isSetupWizardOpen, setIsSetupWizardOpen] = useState(false);
  const {
    theme,
    density,
    menuLayout,
    isCompact,
    isDark,
    toggleTheme,
    toggleDensity,
    toggleMenuLayout: handleToggleMenuLayout,
  } = useUiPreferences();
  const switchAfterSaveRef = useRef<{ targetAgentId: AgentId; targetTab?: MainTab } | null>(null);

  const [agents, setAgents] = useState<AgentInfo[]>(() => {
    try {
      const local = getLocalAgentStates();
      if (local && Object.keys(local).length > 0) {
        return INITIAL_AGENTS.filter((a) => local[a.id] !== undefined).map((a) => {
          const s = local[a.id];
          const img = s.dockerImage || a.dockerImage;
          const ver = getVersionFromImage(img) || s.version || a.version;
          return {
            ...a,
            status: s.status || a.status,
            containerId: s.containerId !== undefined ? s.containerId : a.containerId,
            containerName: s.containerName || a.containerName,
            version: ver,
            dockerImage: img,
            uptimeHistory: s.uptimeHistory || a.uptimeHistory,
            latencyHistory: s.latencyHistory || a.latencyHistory,
            uptimePct: s.uptimePct ?? a.uptimePct,
            avgLatencyMs: s.avgLatencyMs ?? a.avgLatencyMs,
          };
        });
      }
    } catch {}
    return [];
  });
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>('hermes-agent');
  const selectedAgentIdRef = useRef(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;

  const [appVersion, setAppVersion] = useState<string>(() =>
    typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : 'dev'
  );

  useEffect(() => {
    apiFetch('/api/app/version')
      .then((res) => res.json())
      .then((data) => {
        if (data && data.version) {
          setAppVersion(data.version);
        }
      })
      .catch(() => {});
  }, []);

  const [configs, setConfigs] = useState<Record<AgentId, AgentFullConfig>>(DEFAULT_CONFIGS);
  const configsRef = useRef(configs);
  configsRef.current = configs;

  const [savedConfigs, setSavedConfigs] = useState<Record<AgentId, AgentFullConfig>>(() =>
    JSON.parse(JSON.stringify(DEFAULT_CONFIGS))
  );
  const savedConfigsRef = useRef(savedConfigs);
  savedConfigsRef.current = savedConfigs;

  const {
    recordChange: recordConfigChange,
    undo: undoConfigHistory,
    redo: redoConfigHistory,
    getStackInfo: getConfigHistoryInfo,
  } = useConfigHistory();

  const updateAgentConfigWithHistory = useCallback(
    (agentId: AgentId, nextCfg: AgentFullConfig) => {
      const prevCfg = configsRef.current[agentId] || DEFAULT_CONFIGS[agentId];
      recordConfigChange(agentId, prevCfg, nextCfg);
      setConfigs((prev) => {
        const next = { ...prev, [agentId]: nextCfg };
        configsRef.current = next;
        saveLocalPersistence('configs', next);
        return next;
      });
    },
    [recordConfigChange]
  );

  const [lastKnownGoodConfigs, setLastKnownGoodConfigs] = useState<Record<AgentId, LastKnownGoodConfigSnapshot>>(() =>
    getLocalLastKnownGoodConfigs()
  );
  const [checkpointHistoryMap, setCheckpointHistoryMap] = useState<Record<AgentId, LastKnownGoodConfigSnapshot[]>>(
    () => getLocalCheckpointHistory() as Record<AgentId, LastKnownGoodConfigSnapshot[]>
  );

  const currentAgent: AgentInfo =
    agents?.find((a) => a.id === selectedAgentId) ||
    agents?.[0] || {
      id: selectedAgentId || 'zeroclaw',
      name: selectedAgentId || 'Agent',
      status: 'stopped',
      defaultPort: 8080,
      containerId: undefined,
      framework: 'Agent Framework',
      language: 'TypeScript',
      version: '1.0.0',
      description: '',
      dockerImage: '',
      cpuUsagePct: 0,
      memoryUsageMb: 0,
      uptimePct: 100,
      avgLatencyMs: 0,
    };
  const currentConfig = configs[selectedAgentId] || DEFAULT_CONFIGS[selectedAgentId];

  const [injectionAlertsMap, setInjectionAlertsMap] = useState<Partial<Record<AgentId, InjectionStatusInfo>>>({});
  const [injectionVerboseLogsMap, setInjectionVerboseLogsMap] = useState<Partial<Record<AgentId, VerboseLogData>>>({});

  const setInjectionAlert = useCallback((agentId: AgentId, info: InjectionStatusInfo | null) => {
    setInjectionAlertsMap((prev) => ({
      ...prev,
      [agentId]: info || undefined,
    }));
  }, []);

  const setInjectionVerboseLogForAgent = useCallback((agentId: AgentId, logData: VerboseLogData | null) => {
    setInjectionVerboseLogsMap((prev) => ({
      ...prev,
      [agentId]: logData || undefined,
    }));
  }, []);

  const [currentTab, setCurrentTab] = useState<MainTab>('dashboard');
  const [openDoctorInConfig, setOpenDoctorInConfig] = useState(false);
  useEffect(() => {
    if (currentTab !== 'config') setOpenDoctorInConfig(false);
  }, [currentTab]);

  const { toasts, addToast, removeToast } = useToastQueue();
  const [isThinking, setIsThinking] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isDiscoveryOpen, setIsDiscoveryOpen] = useState(false);
  const [isPreSaveModalOpen, setIsPreSaveModalOpen] = useState(false);

  const { dockerInfo, isSimulatedMode, refreshDockerStatus } = useDockerStatus();

  const [containerLogs, setContainerLogs] = useState<string[]>([
    '[Hermes Core] Initializing Nous Hermes 3.11 Runtime in Docker...',
    '[Hermes Core] Mounting workspace volume at /workspace',
    '[Hermes Core] SKILL.md specification engine loaded (9 skills active)',
    '[Hermes Core] Channel listener: Telegram polling active [@developer, @admin]',
    '[Hermes Core] Ready for autonomous tasks on port 8080',
  ]);

  const [stagedNativeDrafts, setStagedNativeDrafts] = useState<Partial<Record<AgentId, string>>>({});
  const stagedNativeDraftsRef = useRef<Partial<Record<AgentId, string>>>({});

  const setStagedNativeDraft = useCallback((agentId: AgentId, content: string | null) => {
    if (content === null) {
      if (!(agentId in stagedNativeDraftsRef.current)) return;
      const next = { ...stagedNativeDraftsRef.current };
      delete next[agentId];
      stagedNativeDraftsRef.current = next;
      setStagedNativeDrafts(next);
    } else {
      const next = { ...stagedNativeDraftsRef.current, [agentId]: content };
      stagedNativeDraftsRef.current = next;
      setStagedNativeDrafts(next);
    }
  }, []);

  const {
    dirtyEntriesByAgent,
    dirtyAgentIds,
    dirtyCountByAgent,
    currentDirtyEntries,
    isCurrentAgentDirty,
    pendingAgentSwitch,
    setPendingAgentSwitch,
    handleRequestAgentSwitch,
  } = useUnsavedChanges({
    configs,
    savedConfigs,
    stagedNativeDrafts,
    selectedAgentId,
    setSelectedAgentId,
    setCurrentTab,
  });

  const handleUndoConfig = useCallback(
    (agentId: AgentId = selectedAgentIdRef.current) => {
      const currentCfg = configsRef.current[agentId] || DEFAULT_CONFIGS[agentId];
      const restored = undoConfigHistory(agentId, currentCfg);
      if (!restored) return;
      setConfigs((prev) => {
        const next = { ...prev, [agentId]: restored };
        configsRef.current = next;
        saveLocalPersistence('configs', next);
        return next;
      });
    },
    [undoConfigHistory]
  );

  const handleRedoConfig = useCallback(
    (agentId: AgentId = selectedAgentIdRef.current) => {
      const currentCfg = configsRef.current[agentId] || DEFAULT_CONFIGS[agentId];
      const restored = redoConfigHistory(agentId, currentCfg);
      if (!restored) return;
      setConfigs((prev) => {
        const next = { ...prev, [agentId]: restored };
        configsRef.current = next;
        saveLocalPersistence('configs', next);
        return next;
      });
    },
    [redoConfigHistory]
  );

  const handleResetConfigToSaved = useCallback(
    (agentId: AgentId = selectedAgentIdRef.current) => {
      const saved = savedConfigsRef.current[agentId] || DEFAULT_CONFIGS[agentId];
      setStagedNativeDraft(agentId, null);
      updateAgentConfigWithHistory(agentId, JSON.parse(JSON.stringify(saved)));
      const label = agentsRef.current.find((a) => a.id === agentId)?.name || agentId;
      addToast('info', 'Reset to Saved', `Reverted ${label} editor to last saved config (undoable).`);
    },
    [setStagedNativeDraft, updateAgentConfigWithHistory, addToast]
  );

  const handleDiscardAllUnsaved = useCallback(() => {
    if (dirtyAgentIds.length === 0) return;
    const count = dirtyAgentIds.length;
    dirtyAgentIds.forEach((id) => {
      const saved = savedConfigsRef.current[id] || DEFAULT_CONFIGS[id];
      setStagedNativeDraft(id, null);
      updateAgentConfigWithHistory(id, JSON.parse(JSON.stringify(saved)));
    });
    addToast('info', 'Unsaved Drafts Discarded', `Reverted unsaved edits across ${count} agent(s).`);
  }, [dirtyAgentIds, setStagedNativeDraft, updateAgentConfigWithHistory, addToast]);

  const {
    gatewayStatus,
    isSettingUpGateway,
    logPersistenceStateForGatewayWrite,
    handleSetupGateway,
    checkGatewayOnboarding,
  } = useGatewayStatus({
    configsRef,
    setConfigs,
    setSavedConfigs,
    setContainerLogs,
    addToast,
  });

  const {
    agentSkillsMap,
    setAgentSkillsMap,
    loadingAgentSkills,
    busySkillAction,
    skillOperationLogs,
    loadAgentInstalledSkills,
    handleUpgradeAgentSkill,
    handleUpgradeAllAgentSkills,
    handleReinstallAgentSkill,
    handleRemoveAgentSkill,
  } = useAgentSkillsState({
    selectedAgentId,
    selectedAgentIdRef,
    currentTab,
    addToast,
  });

  const {
    skills,
    setSkills,
    mcpServers,
    presets,
    isSyncingRemote,
    handleToggleSkill,
    handleBatchToggleSkills,
    handleAddCustomSkill,
    handleToggleMCPServer,
    handleTestMCPServer,
    handleAddCustomMCPServer,
    handleDeleteMCPServer,
    handleBatchAddMCPServers,
    handleSyncOpenClawRemote,
    handleSavePresets,
    handleApplyPresetToAgent,
    handleApplyPresetToAllAgents,
  } = usePresetsAndCatalog({
    selectedAgentIdRef,
    configsRef,
    setConfigs,
    setAgentSkillsMap,
    onRecordConfigChange: recordConfigChange,
    addToast,
  });

  const {
    setUpdates,
    isBulkUpdateSummaryOpen,
    setIsBulkUpdateSummaryOpen,
    lastBulkUpdate,
  } = useUpdatesManager({
    agents,
    setAgents,
    setSkills,
    setContainerLogs,
    addToast,
  });

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [bulkOperationLogs, setBulkOperationLogs] = useState<BulkOperationLog[]>([]);

  const addBulkLog = useCallback((log: BulkOperationLog) => setBulkOperationLogs((prev) => [log, ...prev]), []);
  const updateBulkLog = useCallback(
    (id: string, status: string) =>
      setBulkOperationLogs((prev) => prev.map((l) => (l.id === id ? { ...l, status } : l))),
    []
  );

  const [execHistory, setExecHistory] = useState<AgentExecResult[]>(() => {
    try {
      const saved = localStorage.getItem('clawdock_exec_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const { versionErrors, sidebarTransitionMap, refreshAgentVersions } = useAgentFleetBootstrap({
    agents,
    agentsRef,
    configs,
    execHistory,
    setAgents,
    setConfigs,
    setSavedConfigs,
    setUpdates,
    setCheckpointHistoryMap,
    setLastKnownGoodConfigs,
    refreshDockerStatus,
  });

  const {
    isDetecting,
    restartConfirmationState,
    closeRestartConfirmation,
    handleDetectAgents,
    handleDetectAllAgents,
    handleStartAgent,
    handleStopAgent,
    handleRestartAgent,
    executeConfirmedRestart,
    handleRestartAllAgents,
    handleInstallAgent,
    handleInstallSelectedAgent,
    handleBindContainer,
    handleUnbindContainer,
  } = useContainerLifecycle({
    agents,
    agentsRef,
    selectedAgentIdRef,
    currentAgentDefaultPort: currentAgent.defaultPort,
    setAgents,
    setContainerLogs,
    addToast,
    addBulkLog,
    updateBulkLog,
  });

  const {
    isSavingConfig,
    connectionStatus,
    saveConfirmationState,
    setSaveConfirmationState,
    handleSaveConfigRef,
    fetchAndInjectConfig,
    handleTestConnection,
    handleSaveConfig,
    handleResetDefaults,
  } = useConfigPersistence({
    selectedAgentId,
    currentAgent,
    currentConfig,
    configs,
    lastKnownGoodConfigs,
    switchAfterSaveRef,
    setConfigs,
    setSavedConfigs,
    setAgents,
    setContainerLogs,
    setSelectedAgentId,
    setCurrentTab,
    setLastKnownGoodConfigs,
    setCheckpointHistoryMap,
    setInjectionAlertsMap,
    setInjectionAlert,
    setInjectionVerboseLogForAgent,
    updateAgentConfigWithHistory,
    logPersistenceStateForGatewayWrite,
    addToast,
    stagedNativeDraftsRef,
    onClearStagedNativeDraft: (agentId) => setStagedNativeDraft(agentId, null),
  });

  const {
    handleRestoreLastKnownGoodConfig,
    handleRestoreSpecificCheckpoint,
    handleDeleteCheckpoint,
    handleSaveLastKnownGoodCheckpoint,
    handleExecuteAgentCommand,
    handleSendMessage,
  } = useAgentConsoleAndActions({
    selectedAgentId,
    currentAgent,
    currentConfig,
    agents,
    configs,
    lastKnownGoodConfigs,
    checkpointHistoryMap,
    installedSkillsCount: skills.filter((s) => s.installed).length,
    updateAgentConfigWithHistory,
    setInjectionAlert,
    setInjectionAlertsMap,
    setLastKnownGoodConfigs,
    setCheckpointHistoryMap,
    setExecHistory,
    setMessages,
    setIsThinking,
    addToast,
  });

  const handleDownloadSupportBundle = useCallback(async () => {
    try {
      const result = await buildDiagnosticSupportBundle({
        agents: agentsRef.current.length > 0 ? agentsRef.current : INITIAL_AGENTS,
        configs: configsRef.current,
        savedConfigs: savedConfigsRef.current,
        dockerInfo,
        containerLogs,
      });
      downloadDiagnosticBundle(result.json, result.fileName);
      addToast(
        'success',
        'Support Bundle Downloaded',
        `Saved ${result.fileName} (${result.redactedConfigFields} secret field(s) redacted${result.serverIncluded ? ', includes server diagnostics' : ''}).`
      );
    } catch (err) {
      addToast(
        'error',
        'Support Bundle Failed',
        err instanceof Error ? err.message : 'Could not generate diagnostic support bundle.'
      );
    }
  }, [dockerInfo, containerLogs, addToast]);

  const handleNavigateTab = useCallback((tab: string) => setCurrentTab(tab as MainTab), []);
  const [openDoctorOnDiagnostics, setOpenDoctorOnDiagnostics] = useState(false);

  const handleFixOpenClaw = useCallback(() => {
    setOpenDoctorOnDiagnostics(true);
    setCurrentTab('diagnostics');
    addToast('info', 'OpenClaw Doctor', 'Opening live doctor preview in Diagnostics.');
  }, [addToast]);

  const handleDryRunActiveDiagnostic = useCallback(
    (targetAgentId: AgentId) => {
      const cmd = targetAgentId === 'openclaw' ? 'openclaw doctor --dry-run' : 'status --dry-run';
      void handleExecuteAgentCommand(targetAgentId, cmd, { dryRun: true }).then((result) => {
        setCurrentTab('console');
        if (result.success) {
          addToast('success', 'Dry-Run Complete', `Previewed "${cmd}" on ${targetAgentId}.`);
        }
      });
    },
    [addToast, handleExecuteAgentCommand]
  );

  const hasOpenModal =
    isCommandPaletteOpen ||
    isSnapshotHistoryOpen ||
    isConfigBundleOpen ||
    isShortcutsOpen ||
    isDiscoveryOpen ||
    isBulkUpdateSummaryOpen ||
    isSetupWizardOpen ||
    Boolean(saveConfirmationState?.isOpen) ||
    Boolean(restartConfirmationState?.isOpen) ||
    Boolean(pendingAgentSwitch);

  useKeyboardShortcuts({
    hasOpenModal,
    onToggleCommandPalette: () => setIsCommandPaletteOpen((prev) => !prev),
    onSaveConfig: () => void handleSaveConfigRef.current(true),
    onOpenSnapshotHistory: () => setIsSnapshotHistoryOpen(true),
    onOpenConfigBackup: () => setIsConfigBundleOpen(true),
    onToggleShortcutsHelp: () => setIsShortcutsOpen((prev) => !prev),
    onSwitchAgentByIndex: (index) => {
      const list = agents.length > 0 ? agents : INITIAL_AGENTS;
      const target = list[index];
      if (target) {
        handleRequestAgentSwitch(target.id);
      }
    },
    onUndo: () => handleUndoConfig(),
    onRedo: () => handleRedoConfig(),
  });

  const handleOpenDiscoveryModal = useCallback(() => setIsDiscoveryOpen(true), []);
  const handleAddContainerLog = useCallback((log: string) => setContainerLogs((prev) => [...prev.slice(-199), log]), []);

  const activeTenantId = operatorSession?.activeTenantId || 'default';
  const isViewerOperator = isReadOnlyViewerSession(operatorSession);

  const activeTenantObj = tenants.find(
    (t) => t.id === operatorSession?.activeTenantId || t.slug === operatorSession?.activeTenantId
  );
  const tenantAllowedAgentIds =
    Array.isArray(activeTenantObj?.allowedAgents) && activeTenantObj.allowedAgents.length > 0
      ? new Set(activeTenantObj.allowedAgents)
      : null;
  const tenantVisibleAgents = tenantAllowedAgentIds
    ? agents.filter((a) => tenantAllowedAgentIds.has(a.id))
    : agents;
  const tenantFallbackAgents = tenantAllowedAgentIds
    ? INITIAL_AGENTS.filter((a) => tenantAllowedAgentIds.has(a.id))
    : INITIAL_AGENTS;

  useEffect(() => {
    if (!tenantAllowedAgentIds) return;
    if (!tenantAllowedAgentIds.has(selectedAgentId)) {
      const next = (tenantVisibleAgents[0] || tenantFallbackAgents[0])?.id;
      if (next) setSelectedAgentId(next as AgentId);
    }
  }, [operatorSession?.activeTenantId, activeTenantObj?.allowedAgents, selectedAgentId]);

  const currentAgentInstalledSkills = agentSkillsMap[selectedAgentId] || [];
  const currentHistoryInfo = getConfigHistoryInfo(selectedAgentId);

  const hubIconMap = {
    overview: LayoutDashboard,
    agents: Sliders,
    capabilities: Boxes,
    memory: Database,
    infrastructure: Container,
    telemetry: Terminal,
  } as const;

  const fleetAlerts = deriveFleetHealthAlerts({
    agents: agents.length > 0 ? agents : INITIAL_AGENTS,
    configs,
    savedConfigs,
    gatewayStatus,
    isSimulatedMode,
  });

  const criticalAlerts = fleetAlerts.filter((a) => a.severity === 'critical').length;
  const warningAlerts = fleetAlerts.filter((a) => a.severity === 'warning').length;
  const hasEngineIssue = !dockerInfo.dockerAvailable && dockerInfo.runningContainers === 0;

  const topNavItems = WORKSPACE_HUBS.map((hub) => {
    let badge: number | undefined;
    let statusTone: 'ok' | 'warn' | 'error' | 'info' | undefined;
    if (hub.hubId === 'overview') {
      if (dirtyAgentIds.length > 0) badge = dirtyAgentIds.length;
      statusTone = criticalAlerts > 0 ? 'error' : warningAlerts > 0 || dirtyAgentIds.length > 0 ? 'warn' : 'ok';
    } else if (hub.hubId === 'agents') {
      if (dirtyAgentIds.length > 0) {
        badge = dirtyAgentIds.length;
        statusTone = 'warn';
      } else {
        statusTone = 'ok';
      }
    } else if (hub.hubId === 'capabilities') {
      badge =
        currentAgentInstalledSkills.length +
        skills.filter((s) => s.installed).length +
        mcpServers.filter((m) => m.enabled).length;
    } else if (hub.hubId === 'infrastructure') {
      statusTone = hasEngineIssue ? 'warn' : 'ok';
    } else if (hub.hubId === 'telemetry') {
      const alertCount = criticalAlerts + warningAlerts;
      if (alertCount > 0) badge = alertCount;
      statusTone = criticalAlerts > 0 ? 'error' : warningAlerts > 0 ? 'warn' : 'ok';
    }
    return {
      id: hub.defaultTab,
      hubId: hub.hubId,
      label: hub.label,
      icon: hubIconMap[hub.hubId],
      badge,
      statusTone,
      subTabs: hub.subTabs,
    };
  });

  const bottomNavItems: typeof topNavItems = [];

  const navItems = [...topNavItems];

  const commandPaletteExtraActions = buildCommandPaletteExtraActions({
    currentAgent,
    selectedAgentId,
    isDark,
    isCompact,
    menuLayout,
    operatorSession,
    tenants,
    onSaveConfig: () => void handleSaveConfig(true),
    onOpenSnapshotHistory: () => setIsSnapshotHistoryOpen(true),
    onOpenConfigBundle: () => setIsConfigBundleOpen(true),
    onOpenShortcuts: () => setIsShortcutsOpen(true),
    onNavigateTab: (tab) => setCurrentTab(tab),
    onDownloadSupportBundle: () => void handleDownloadSupportBundle(),
    onDetectAllAgents: () => void handleDetectAllAgents(),
    onStartAgent: (id) => void handleStartAgent(id),
    onStopAgent: (id) => void handleStopAgent(id),
    onRestartAgent: (id) => handleRestartAgent(id),
    onDryRunDiagnostic: handleDryRunActiveDiagnostic,
    onOpenDoctor: handleFixOpenClaw,
    onOpenSetupWizard: () => setIsSetupWizardOpen(true),
    onToggleTheme: toggleTheme,
    onToggleCompactMode: toggleDensity,
    onToggleMenuLayout: handleToggleMenuLayout,
    onOpenProfile: () => setIsProfileOpen(true),
    onSwitchTenant: (tid) => void switchTenant(tid),
  });

  const rollbackSaveConfig =
    saveConfirmationState &&
    (unwrapConfigSnapshot(lastKnownGoodConfigs[saveConfirmationState.agentId]) ||
      getLatestConfigSnapshot(saveConfirmationState.agentId)?.config)
      ? () => {
          const state = saveConfirmationState;
          if (!state) return;
          const snapshot =
            unwrapConfigSnapshot(lastKnownGoodConfigs[state.agentId]) ||
            getLatestConfigSnapshot(state.agentId)?.config;
          if (snapshot) {
            const cloned = JSON.parse(JSON.stringify(snapshot));
            setConfigs((prev) => {
              const next = { ...prev, [state.agentId]: cloned };
              saveLocalPersistence('configs', next);
              return next;
            });
            setSaveConfirmationState(null);
            addToast('info', 'Snapshot Restored', `Rolled back ${state.agentName} configuration to the previous snapshot.`);
          }
        }
      : undefined;

  return {
    rbacStatus,
    operatorSession,
    tenants,
    authLoading,
    authBusy,
    authError,
    refreshSession,
    bootstrapOwner,
    loginOperator,
    logoutOperator,
    switchTenant,
    theme,
    density,
    menuLayout,
    isCompact,
    isDark,
    toggleTheme,
    toggleDensity,
    handleToggleMenuLayout,
    agents,
    setAgents,
    selectedAgentId,
    setSelectedAgentId,
    configs,
    setConfigs,
    configsRef,
    savedConfigs,
    currentAgent,
    currentConfig,
    currentTab,
    setCurrentTab,
    handleNavigateTab,
    topNavItems,
    bottomNavItems,
    navItems,
    tenantVisibleAgents,
    tenantFallbackAgents,
    activeTenantId,
    isViewerOperator,
    dockerInfo,
    isSimulatedMode,
    refreshDockerStatus,
    isDetecting,
    versionErrors,
    sidebarTransitionMap,
    refreshAgentVersions,
    dirtyEntriesByAgent,
    dirtyAgentIds,
    dirtyCountByAgent,
    currentDirtyEntries,
    isCurrentAgentDirty,
    pendingAgentSwitch,
    setPendingAgentSwitch,
    handleRequestAgentSwitch,
    currentHistoryInfo,
    updateAgentConfigWithHistory,
    handleUndoConfig,
    handleRedoConfig,
    handleResetConfigToSaved,
    handleDiscardAllUnsaved,
    stagedNativeDrafts,
    setStagedNativeDraft,
    isSavingConfig,
    connectionStatus,
    saveConfirmationState,
    setSaveConfirmationState,
    switchAfterSaveRef,
    rollbackSaveConfig,
    fetchAndInjectConfig,
    handleTestConnection,
    handleSaveConfig,
    handleResetDefaults,
    injectionAlertsMap,
    injectionVerboseLogsMap,
    setInjectionAlert,
    lastKnownGoodConfigs,
    checkpointHistoryMap,
    handleRestoreLastKnownGoodConfig,
    handleRestoreSpecificCheckpoint,
    handleDeleteCheckpoint,
    handleSaveLastKnownGoodCheckpoint,
    handleExecuteAgentCommand,
    handleSendMessage,
    gatewayStatus,
    isSettingUpGateway,
    handleSetupGateway,
    checkGatewayOnboarding,
    skills,
    mcpServers,
    presets,
    isSyncingRemote,
    agentSkillsMap,
    currentAgentInstalledSkills,
    loadingAgentSkills,
    busySkillAction,
    skillOperationLogs,
    loadAgentInstalledSkills,
    handleUpgradeAgentSkill,
    handleUpgradeAllAgentSkills,
    handleReinstallAgentSkill,
    handleRemoveAgentSkill,
    handleToggleSkill,
    handleBatchToggleSkills,
    handleAddCustomSkill,
    handleToggleMCPServer,
    handleTestMCPServer,
    handleAddCustomMCPServer,
    handleDeleteMCPServer,
    handleBatchAddMCPServers,
    handleSyncOpenClawRemote,
    handleSavePresets,
    handleApplyPresetToAgent,
    handleApplyPresetToAllAgents,
    isBulkUpdateSummaryOpen,
    setIsBulkUpdateSummaryOpen,
    lastBulkUpdate,
    containerLogs,
    handleAddContainerLog,
    messages,
    setMessages,
    execHistory,
    setExecHistory,
    bulkOperationLogs,
    isThinking,
    restartConfirmationState,
    closeRestartConfirmation,
    handleDetectAgents,
    handleDetectAllAgents,
    handleStartAgent,
    handleStopAgent,
    handleRestartAgent,
    executeConfirmedRestart,
    handleRestartAllAgents,
    handleInstallAgent,
    handleInstallSelectedAgent,
    handleBindContainer,
    handleUnbindContainer,
    openDoctorInConfig,
    openDoctorOnDiagnostics,
    setOpenDoctorOnDiagnostics,
    handleFixOpenClaw,
    handleDownloadSupportBundle,
    fleetAlerts,
    commandPaletteExtraActions,
    toasts,
    addToast,
    removeToast,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isSnapshotHistoryOpen,
    setIsSnapshotHistoryOpen,
    isConfigBundleOpen,
    setIsConfigBundleOpen,
    isShortcutsOpen,
    setIsShortcutsOpen,
    isProfileOpen,
    setIsProfileOpen,
    isSetupWizardOpen,
    setIsSetupWizardOpen,
    isMobileMenuOpen,
    setIsMobileMenuOpen,
    isDiscoveryOpen,
    setIsDiscoveryOpen,
    handleOpenDiscoveryModal,
    isPreSaveModalOpen,
    setIsPreSaveModalOpen,
    appVersion,
  };
}
