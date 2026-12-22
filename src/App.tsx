import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import {
  LayoutDashboard,
  Sliders,
  Boxes,
  Server,
  Container,
  Terminal,
  Code2,
  Activity,
  Layers,
  ArrowUpCircle,
  BookmarkCheck,
  PanelBottom,
  PanelTop,
  History,
  FolderTree,
  Network,
  Database,
  FileJson,
  Keyboard,
  LayoutGrid,
  Sun,
  Moon,
  Rows3,
  Rows4,
  Radar,
  Workflow,
  ShieldCheck,
} from 'lucide-react';
import {
  AgentId,
  AgentInfo,
  AgentFullConfig,
  ChatMessage,
  LastKnownGoodConfigSnapshot,
} from './types';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from './data/defaults';
import {
  saveLocalPersistence,
  getLocalAgentStates,
  AgentExecResult,
  getLocalLastKnownGoodConfigs,
  getLocalCheckpointHistory,
} from './utils/apiBridge';

import { Navbar } from './components/Navbar';
import { DashboardTab } from './components/DashboardTab';
import { TabLoadingFallback } from './components/TabLoadingFallback';
import { TabErrorBoundary } from './components/TabErrorBoundary';
import { MainTab, isNavItemActive } from './config/navigation';
import { getLatestConfigSnapshot, unwrapConfigSnapshot } from './utils/configDiff';
import { FleetPreflightMatrix } from './components/FleetPreflightMatrix';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { UnsavedChangesModal } from './components/UnsavedChangesModal';
import { ConfigSnapshotHistoryModal } from './components/ConfigSnapshotHistoryModal';
import { buildDiagnosticSupportBundle, downloadDiagnosticBundle } from './utils/diagnosticBundle';

const FleetOverviewTab = lazy(() => import('./components/FleetOverviewTab').then(m => ({ default: m.FleetOverviewTab })));
const ConfigTab = lazy(() => import('./components/ConfigTab').then(m => ({ default: m.ConfigTab })));
const PresetsTab = lazy(() => import('./components/PresetsTab').then(m => ({ default: m.PresetsTab })));
const MemoryHubTab = lazy(() => import('./components/MemoryHubTab').then(m => ({ default: m.MemoryHubTab })));
const SkillsHubTab = lazy(() => import('./components/SkillsHubTab').then(m => ({ default: m.SkillsHubTab })));
const MCPTab = lazy(() => import('./components/MCPTab').then(m => ({ default: m.MCPTab })));
const DockerHubTab = lazy(() => import('./components/DockerHubTab').then(m => ({ default: m.DockerHubTab })));
const ConsoleAndLogsHubTab = lazy(() => import('./components/ConsoleAndLogsHubTab').then(m => ({ default: m.ConsoleAndLogsHubTab })));
const ExportTab = lazy(() => import('./components/ExportTab').then(m => ({ default: m.ExportTab })));
const VerifiedUpdatesTab = lazy(() => import('./components/VerifiedUpdatesTab').then(m => ({ default: m.VerifiedUpdatesTab })));
const DiagnosticsTab = lazy(() => import('./components/DiagnosticsTab').then(m => ({ default: m.DiagnosticsTab })));
const GatewayTab = lazy(() => import('./components/GatewayTab').then(m => ({ default: m.GatewayTab })));
const OperationsTab = lazy(() => import('./components/OperationsTab').then(m => ({ default: m.OperationsTab })));
const PipelineBuilderTab = lazy(() => import('./components/PipelineBuilderTab').then(m => ({ default: m.PipelineBuilderTab })));
const SecurityVaultTab = lazy(() => import('./components/SecurityVaultTab').then(m => ({ default: m.SecurityVaultTab })));
const CustomDashboardBuilder = lazy(() => import('./components/dashboard/CustomDashboardBuilder').then(m => ({ default: m.CustomDashboardBuilder })));

import { BulkUpdateSummaryModal } from './components/BulkUpdateSummaryModal';
import ToastContainer from './components/Toast';
import { AppSidebar } from './components/AppSidebar';
import { SimulationModeBanner } from './components/SimulationModeBanner';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { ConfigBundleModal } from './components/ConfigBundleModal';
import { RestartConfirmModal } from './components/RestartConfirmModal';
import { useToastQueue } from './hooks/useToastQueue';
import { useDockerStatus } from './hooks/useDockerStatus';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useUiPreferences } from './hooks/useUiPreferences';
import { useConfigHistory } from './hooks/useConfigHistory';
import { useUnsavedChanges } from './hooks/useUnsavedChanges';
import { useGatewayStatus } from './hooks/useGatewayStatus';
import { useAgentSkillsState } from './hooks/useAgentSkillsState';
import { usePresetsAndCatalog } from './hooks/usePresetsAndCatalog';
import { useUpdatesManager } from './hooks/useUpdatesManager';
import { isReadOnlyViewerSession, useOperatorSession } from './hooks/useOperatorSession';
import { useAgentConsoleAndActions } from './hooks/useAgentConsoleAndActions';
import { useAgentFleetBootstrap } from './hooks/useAgentFleetBootstrap';
import { useContainerLifecycle } from './hooks/useContainerLifecycle';
import { useConfigPersistence } from './hooks/useConfigPersistence';
import { OperatorProfileModal } from './components/auth/OperatorProfileModal';
import { buildCommandPaletteExtraActions } from './utils/commandPaletteActions';
import { GlobalAlertsPopover } from './components/navigation/GlobalAlertsPopover';
import { deriveFleetHealthAlerts } from './utils/healthAlerts';
import { ContainerDiscoveryModal } from './components/ContainerDiscoveryModal';
import { AuthorizeContainerModal } from './components/AuthorizeContainerModal';
import { PreSaveValidationModal } from './components/config/PreSaveValidationModal';
import { ConfigInjectionAlert, InjectionStatusInfo } from './components/ConfigInjectionAlert';
import { VerboseLogData } from './components/VerboseLogInspector';

export default function App() {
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
        const getVersionFromImage = (image?: string): string | null => {
          if (!image) return null;
          const parts = image.split(':');
          if (parts.length > 1) {
            const tag = parts[parts.length - 1];
            if (tag && tag !== 'latest') return tag;
          }
          return null;
        };

        return INITIAL_AGENTS.filter(a => local[a.id] !== undefined).map(a => {
          const s = local[a.id];
          const img = s.dockerImage || a.dockerImage;
          const extractedVer = getVersionFromImage(img);
          const ver = extractedVer || s.version || a.version;
          return {
            ...a,
            status: (s.status as any) || a.status,
            containerId: s.containerId !== undefined ? s.containerId : a.containerId,
            containerName: s.containerName || a.containerName,
            version: ver,
            dockerImage: img,
            uptimeHistory: s.uptimeHistory || a.uptimeHistory,
            latencyHistory: s.latencyHistory || a.latencyHistory,
            uptimePct: s.uptimePct ?? a.uptimePct,
            avgLatencyMs: s.avgLatencyMs ?? a.avgLatencyMs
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
  const [lastKnownGoodConfigs, setLastKnownGoodConfigs] = useState<Record<AgentId, LastKnownGoodConfigSnapshot>>(() => {
    return getLocalLastKnownGoodConfigs();
  });
  const [checkpointHistoryMap, setCheckpointHistoryMap] = useState<Record<AgentId, LastKnownGoodConfigSnapshot[]>>(() => {
    return getLocalCheckpointHistory() as Record<AgentId, LastKnownGoodConfigSnapshot[]>;
  });
  const currentAgent =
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
    '[Hermes Core] Ready for autonomous tasks on port 8080'
  ]);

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
      updateAgentConfigWithHistory(agentId, JSON.parse(JSON.stringify(saved)));
      const label = agentsRef.current.find((a) => a.id === agentId)?.name || agentId;
      addToast('info', 'Reset to Saved', `Reverted ${label} editor to last saved config (undoable).`);
    },
    [updateAgentConfigWithHistory, addToast]
  );

  const handleDiscardAllUnsaved = useCallback(() => {
    if (dirtyAgentIds.length === 0) return;
    const count = dirtyAgentIds.length;
    dirtyAgentIds.forEach((id) => {
      const saved = savedConfigsRef.current[id] || DEFAULT_CONFIGS[id];
      updateAgentConfigWithHistory(id, JSON.parse(JSON.stringify(saved)));
    });
    addToast('info', 'Unsaved Drafts Discarded', `Reverted unsaved edits across ${count} agent(s).`);
  }, [dirtyAgentIds, updateAgentConfigWithHistory, addToast]);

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
    setMcpServers,
    presets,
    setPresets,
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
  const [bulkOperationLogs, setBulkOperationLogs] = useState<any[]>([]);

  const addBulkLog = useCallback((log: any) => setBulkOperationLogs((prev) => [log, ...prev]), []);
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
    } catch (err: any) {
      addToast('error', 'Support Bundle Failed', err?.message || 'Could not generate diagnostic support bundle.');
    }
  }, [dockerInfo, containerLogs, addToast]);

  const handleNavigateTab = useCallback((tab: string) => setCurrentTab(tab as MainTab), []);

  const [openDoctorOnDiagnostics, setOpenDoctorOnDiagnostics] = useState(false);

  const handleFixOpenClaw = useCallback(() => {
    setOpenDoctorOnDiagnostics(true);
    setCurrentTab('diagnostics');
    addToast('info', 'OpenClaw Doctor', 'Opening live doctor preview in Diagnostics.');
  }, [addToast]);

  const hasOpenModal =
    isCommandPaletteOpen ||
    isSnapshotHistoryOpen ||
    isConfigBundleOpen ||
    isShortcutsOpen ||
    isDiscoveryOpen ||
    isBulkUpdateSummaryOpen ||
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
  const handleAddContainerLog = useCallback((log: string) => setContainerLogs(prev => [...prev.slice(-199), log]), []);

  const activeTenantId = operatorSession?.activeTenantId || 'default';
  const isViewerOperator = isReadOnlyViewerSession(operatorSession);

  const activeTenantObj = tenants.find(
    (t) => t.id === operatorSession?.activeTenantId || t.slug === operatorSession?.activeTenantId
  );
  const tenantAllowedAgentIds = Array.isArray(activeTenantObj?.allowedAgents) && activeTenantObj.allowedAgents.length > 0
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

  const topNavItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'fleet', label: 'Fleet Matrix', icon: LayoutGrid, badge: dirtyAgentIds.length > 0 ? dirtyAgentIds.length : undefined },
    { id: 'gateway', label: 'Gateway', icon: Network },
    { id: 'config', label: 'Configuration', icon: Sliders },
    { id: 'presets', label: 'Presets', icon: BookmarkCheck, badge: presets.length },
    { 
      id: 'memory-backend', 
      label: 'Memory', 
      icon: Database 
    },
    { 
      id: 'skills', 
      label: 'Skills', 
      icon: Boxes, 
      badge: currentAgentInstalledSkills.length + skills.filter(s => s.installed).length
    },
    { 
      id: 'mcp', 
      label: 'MCP Servers', 
      icon: Server, 
      badge: mcpServers.filter(m => m.enabled).length 
    },
    { id: 'docker-paths', label: 'Docker Paths', icon: FolderTree },
    { id: 'operations', label: 'Operations', icon: Radar },
    { id: 'pipelines', label: 'Pipelines', icon: Workflow }
  ];

  const bottomNavItems = [
    { id: 'docker', label: 'Docker Engine', icon: Container },
    { id: 'console', label: 'Console', icon: Terminal },
    { id: 'agent-logs', label: 'Agent Logs', icon: Layers },
    { 
      id: 'updates', 
      label: 'Updates', 
      icon: ArrowUpCircle,
      badge: 0
    },
    { id: 'export', label: 'Codebase', icon: Code2 },
    { id: 'diagnostics', label: 'API Diagnostics', icon: Activity },
    { id: 'security', label: 'Vault & RBAC', icon: ShieldCheck }
  ];

  const navItems = [...topNavItems, ...bottomNavItems];



  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 flex font-sans selection:bg-indigo-600 selection:text-white">
      <AppSidebar
        isMobileMenuOpen={isMobileMenuOpen}
        onCloseMobileMenu={() => setIsMobileMenuOpen(false)}
        currentTab={currentTab}
        onSelectTab={(tab) => setCurrentTab(tab)}
        topNavItems={topNavItems}
        bottomNavItems={bottomNavItems}
        agents={tenantVisibleAgents}
        fallbackAgents={tenantFallbackAgents}
        selectedAgentId={selectedAgentId}
        currentAgent={currentAgent}
        onSelectAgent={(id) => handleRequestAgentSwitch(id)}
        sidebarTransitionMap={sidebarTransitionMap}
        dirtyCountByAgent={dirtyCountByAgent}
        isDetecting={isDetecting}
        dockerInfo={dockerInfo}
        menuLayout={menuLayout}
        onToggleMenuLayout={handleToggleMenuLayout}
        operatorSession={operatorSession}
        tenants={tenants}
        onSwitchTenant={(tid) => void switchTenant(tid)}
        onOpenProfile={() => setIsProfileOpen(true)}
        onLogout={() => void logoutOperator()}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        {/* Header matching Sleek Interface specification */}
        <Navbar
          agents={tenantVisibleAgents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={(id) => handleRequestAgentSwitch(id)}
          dockerInfo={dockerInfo}
          onRefreshDetect={handleDetectAgents}
          onToggleContainer={() => {
            if (currentAgent.status === 'running') {
              handleStopAgent(selectedAgentId);
            } else {
              handleStartAgent(selectedAgentId);
            }
          }}
          onRestartContainer={() => handleRestartAgent(selectedAgentId)}
          isDetecting={isDetecting}
          onOpenExport={() => setCurrentTab('export')}
          onOpenDiscovery={() => setIsDiscoveryOpen(true)}
          onOpenUpdates={() => setCurrentTab('updates')}
          updates={[]}
          onOpenMobileMenu={() => setIsMobileMenuOpen(true)}
          versionErrors={versionErrors}
          onResyncVersion={refreshAgentVersions}
          operatorSession={operatorSession}
          tenants={tenants}
          onSwitchTenant={(tid) => void switchTenant(tid)}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
          alertsNode={
            <GlobalAlertsPopover
              fleetAlerts={deriveFleetHealthAlerts({
                agents: agents.length > 0 ? agents : INITIAL_AGENTS,
                configs,
                savedConfigs,
                gatewayStatus,
                isSimulatedMode,
              })}
              activeTenantId={operatorSession?.activeTenantId}
              onNavigate={(tab, agentId) => {
                if (agentId) setSelectedAgentId(agentId);
                setCurrentTab(tab);
              }}
            />
          }
          onLogout={() => void logoutOperator()}
        />

        <SimulationModeBanner
          isSimulated={isSimulatedMode}
          socketPath={dockerInfo.socketPath}
          onOpenDocker={() => setCurrentTab('docker')}
        />

        {/* Navigation Bar: Top Menu & Bottom Menu (Zero Horizontal Scrolling) */}
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white/75 dark:bg-slate-900/40 px-3 sm:px-6 lg:px-8 py-2 flex flex-col gap-1.5 transition-all">
          {/* Top Menu: Workspace & Intelligence */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 select-none mr-0.5 shrink-0">
                Top Menu
              </span>
              {topNavItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = isNavItemActive(currentTab, tab.id);
                return (
                  <button
                    key={tab.id}
                    id={`main-tab-${tab.id}`}
                    onClick={() => setCurrentTab(tab.id as MainTab)}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      isActive
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                        isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}>
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Quick Agent Info & Docking Switch */}
            <div className="flex items-center gap-2 sm:gap-3 shrink-0 text-xs text-slate-600 dark:text-slate-400">
              {dirtyAgentIds.length > 0 && (
                <button
                  type="button"
                  data-testid="unsaved-changes-indicator"
                  onClick={() => {
                    if (isCurrentAgentDirty) {
                      void handleSaveConfig(true);
                    } else if (dirtyAgentIds[0]) {
                      handleRequestAgentSwitch(dirtyAgentIds[0], 'config');
                    }
                  }}
                  title={
                    isCurrentAgentDirty
                      ? `${currentDirtyEntries.length} unsaved change(s) on ${currentAgent?.name || selectedAgentId} — click to save (Ctrl/Cmd+S)`
                      : `Unsaved draft edits on ${dirtyAgentIds.join(', ')}`
                  }
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 border border-amber-500/35 transition-colors cursor-pointer"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                  <span>
                    {isCurrentAgentDirty
                      ? `Unsaved (${currentDirtyEntries.length})`
                      : `${dirtyAgentIds.length} Draft${dirtyAgentIds.length === 1 ? '' : 's'}`}
                  </span>
                  {isCurrentAgentDirty && (
                    <kbd className="hidden sm:inline px-1 py-0.2 rounded bg-slate-50/90 dark:bg-slate-950/80 border border-amber-500/30 text-[9px] font-mono text-amber-700 dark:text-amber-300">
                      ⌘S
                    </kbd>
                  )}
                </button>
              )}
              <button
                type="button"
                id="open-snapshot-history-btn"
                data-testid="open-snapshot-history-btn"
                onClick={() => setIsSnapshotHistoryOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={`Browse snapshot history for ${currentAgent?.name || selectedAgentId}`}
              >
                <History className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span className="hidden sm:inline">History</span>
              </button>
              <button
                type="button"
                id="open-command-palette-btn"
                data-testid="open-command-palette-btn"
                onClick={() => setIsCommandPaletteOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title="Open Command Palette (Ctrl+K / Cmd+K)"
              >
                <span>Quick Jump</span>
                <kbd className="hidden sm:inline px-1.5 py-0.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-[9px] font-mono text-slate-600 dark:text-slate-400">
                  ⌘K
                </kbd>
              </button>
              <button
                type="button"
                data-testid="open-config-backup-btn"
                onClick={() => setIsConfigBundleOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title="Export or import secret-redacted JSON configuration backup (Ctrl/Cmd+Shift+B)"
              >
                <FileJson className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="hidden sm:inline">Backup</span>
              </button>
              <button
                type="button"
                data-testid="open-shortcuts-btn"
                onClick={() => setIsShortcutsOpen(true)}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title="Keyboard Shortcuts (?)"
                aria-label="Open keyboard shortcuts overlay"
              >
                <Keyboard className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              </button>
              <button
                type="button"
                data-testid="toggle-theme-btn"
                onClick={toggleTheme}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-pressed={!isDark}
                data-theme={theme}
              >
                {isDark ? (
                  <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                )}
              </button>
              <button
                type="button"
                data-testid="toggle-density-btn"
                onClick={toggleDensity}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
                aria-label={isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
                aria-pressed={isCompact}
                data-density={density}
              >
                {isCompact ? (
                  <Rows4 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                ) : (
                  <Rows3 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                )}
              </button>
              <button
                onClick={handleToggleMenuLayout}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors"
                title={menuLayout === 'stacked' ? 'Dock Bottom Menu to screen footer' : 'Stack both menus at top'}
              >
                {menuLayout === 'stacked' ? (
                  <>
                    <PanelBottom className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span className="hidden sm:inline">Dock Bottom Menu</span>
                  </>
                ) : (
                  <>
                    <PanelTop className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span className="hidden sm:inline">Stack Menus at Top</span>
                  </>
                )}
              </button>
              <span className="text-slate-700 hidden lg:inline">|</span>
              <div className="hidden lg:flex items-center gap-2">
                <span>Agent: <strong className="text-slate-900 dark:text-white">{currentAgent?.name || 'Agent'}</strong></span>
                <span className="text-slate-600">•</span>
                <span>Port: <strong className="text-indigo-600 dark:text-indigo-400 font-mono">{currentAgent?.defaultPort || 8080}</strong></span>
              </div>
            </div>
          </div>

          {/* Bottom Menu: System Engine & Diagnostics (When Stacked) */}
          {menuLayout === 'stacked' && (
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700/60 select-none mr-0.5 shrink-0">
                  Bottom Menu
                </span>
                {bottomNavItems.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = isNavItemActive(currentTab, tab.id);
                  return (
                    <button
                      key={tab.id}
                      id={`main-tab-${tab.id}`}
                      onClick={() => setCurrentTab(tab.id as MainTab)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                        isActive
                          ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                      <span>{tab.label}</span>
                      {tab.badge !== undefined && tab.badge > 0 && (
                        <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                          isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                        }`}>
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Quick Docker telemetry status */}
              <div className="hidden lg:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Daemon: <span className="font-mono text-slate-700 dark:text-slate-300">{dockerInfo.daemonVersion.split(' ')[0]}</span></span>
                <span className="text-slate-600">•</span>
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Containers: <span className="font-mono text-emerald-600 dark:text-emerald-400">{dockerInfo.runningContainers}/{dockerInfo.totalContainers}</span></span>
              </div>
            </div>
          )}
        </div>

        {/* Viewport container */}
        <main className={`clawdock-main-viewport flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto ${menuLayout === 'docked_bottom' ? 'pb-24' : ''}`}>
          {/* Show top alert banner if on non-config tab so error is always visible */}
          {currentTab !== 'config' && (
            <ConfigInjectionAlert
              info={injectionAlertsMap[selectedAgentId] || null}
              currentAgentId={selectedAgentId}
              onDismiss={() => setInjectionAlert(selectedAgentId, null)}
              onRetry={fetchAndInjectConfig}
              onRestoreLastKnownGood={handleRestoreLastKnownGoodConfig}
              hasLastKnownGood={Boolean(lastKnownGoodConfigs[selectedAgentId])}
            />
          )}

          <TabErrorBoundary
            resetKey={`${currentTab}:${selectedAgentId}`}
            tabLabel={navItems.find((item) => isNavItemActive(currentTab, item.id))?.label || currentTab}
            onGoHome={() => setCurrentTab('dashboard')}
          >
          <Suspense fallback={<TabLoadingFallback />}>
          {currentTab === 'dashboard' && (
            <DashboardTab
              agent={currentAgent}
              config={currentConfig}
              dockerInfo={dockerInfo}
              skills={skills}
              mcpServers={mcpServers}
              onNavigateTab={handleNavigateTab}
              onInstallAgent={handleInstallSelectedAgent}
              onDetectAgent={handleDetectAgents}
              onOpenDiscovery={handleOpenDiscoveryModal}
              allAgents={tenantVisibleAgents}
              onRestartAgent={handleRestartAgent}
              onSelectAgent={(id) => handleRequestAgentSwitch(id)}
              presets={presets}
              onApplyPresetToAgent={handleApplyPresetToAgent}
              onAddToast={addToast}
              onAddLog={handleAddContainerLog}
              versionErrors={versionErrors}
              onResyncVersion={refreshAgentVersions}
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
            />
          )}

          {currentTab === 'dashboard' && (
            <div className="mt-6 space-y-6">
              <CustomDashboardBuilder
                activeTenantId={operatorSession?.activeTenantId}
                runningAgents={agents.filter((a) => a.status === 'running').length}
                totalAgents={agents.length > 0 ? agents.length : INITIAL_AGENTS.length}
                onNavigateTab={handleNavigateTab}
                onAddToast={addToast}
              />
              <FleetPreflightMatrix
                agents={agents.length > 0 ? agents : INITIAL_AGENTS}
                configs={configs}
                onSelectAgentTab={(agentId, tab) => {
                  handleRequestAgentSwitch(agentId, tab as MainTab);
                }}
                onRefresh={() => {
                  void handleDetectAgents();
                  addToast('info', 'Fleet Pre-flight Refreshed', 'Checked all four agent configurations.');
                }}
              />
            </div>
          )}

          {currentTab === 'fleet' && (
            <FleetOverviewTab
              agents={agents}
              fallbackAgents={INITIAL_AGENTS}
              configs={configs}
              savedConfigs={savedConfigs}
              dirtyEntriesByAgent={dirtyEntriesByAgent}
              dockerInfo={dockerInfo}
              isSimulatedMode={isSimulatedMode}
              isReadOnly={isViewerOperator}
              onDetectAll={handleDetectAllAgents}
              onStartAgent={handleStartAgent}
              onStopAgent={handleStopAgent}
              onRestartAgent={handleRestartAgent}
              onRestartAllAgents={handleRestartAllAgents}
              onOpenAgentTab={(agentId, tab) => handleRequestAgentSwitch(agentId, tab)}
              onResetAgentToSaved={handleResetConfigToSaved}
              onDiscardAllUnsaved={handleDiscardAllUnsaved}
              onOpenConfigBackup={() => setIsConfigBundleOpen(true)}
              onDownloadSupportBundle={handleDownloadSupportBundle}
              onPreflightRefreshed={({ clean, warnings, blockers }) =>
                addToast(
                  blockers > 0 ? 'error' : warnings > 0 ? 'info' : 'success',
                  'Fleet Pre-flight Refreshed',
                  `${clean} clean, ${warnings} warning(s), ${blockers} blocker(s).`
                )
              }
            />
          )}

          {currentTab === 'gateway' && (
            <GatewayTab
              selectedAgentId={selectedAgentId}
              config={currentConfig}
              openclawConfig={configs.openclaw}
              gatewayStatus={gatewayStatus}
              onSetupGateway={handleSetupGateway}
              onRefreshGatewayCheck={() => checkGatewayOnboarding(false)}
              isSettingUp={isSettingUpGateway}
              isReadOnly={isViewerOperator}
              onAddToast={addToast}
              onUpdateConfig={(newCfg) => updateAgentConfigWithHistory(selectedAgentId, newCfg)}
              onSaveConfig={() => handleSaveConfig(true)}
            />
          )}

          {currentTab === 'config' && (
            <ConfigTab
              agentId={selectedAgentId}
              initialNative={openDoctorInConfig}
              config={currentConfig}
              onChangeConfig={(newCfg) => updateAgentConfigWithHistory(selectedAgentId, newCfg)}
              onSaveConfig={handleSaveConfig}
              onResetDefaults={handleResetDefaults}
              isSaving={isSavingConfig}
              onInjectConfig={fetchAndInjectConfig}
              injectionStatus={injectionAlertsMap[selectedAgentId] || null}
              onDismissInjectionStatus={() => setInjectionAlert(selectedAgentId, null)}
              externalVerboseLog={injectionVerboseLogsMap[selectedAgentId] || null}
              onExecuteCommand={handleExecuteAgentCommand}
              allConfigs={configs}
              allAgents={agents}
              onUpdateAgentConfig={(id, newCfg) => updateAgentConfigWithHistory(id, newCfg)}
              lastKnownGoodSnapshot={lastKnownGoodConfigs[selectedAgentId] || null}
              onRestoreLastKnownGood={handleRestoreLastKnownGoodConfig}
              onSaveLastKnownGoodCheckpoint={handleSaveLastKnownGoodCheckpoint}
              checkpointHistory={checkpointHistoryMap[selectedAgentId] || []}
              onRestoreSpecificCheckpoint={handleRestoreSpecificCheckpoint}
              onDeleteCheckpoint={(checkpointId) => handleDeleteCheckpoint(selectedAgentId, checkpointId)}
              onTestConnection={handleTestConnection}
              handleTestConnection={handleTestConnection}
              connectionStatus={connectionStatus}
              canUndo={currentHistoryInfo.canUndo}
              canRedo={currentHistoryInfo.canRedo}
              undoCount={currentHistoryInfo.undoCount}
              redoCount={currentHistoryInfo.redoCount}
              isDirty={isCurrentAgentDirty}
              dirtyCount={currentDirtyEntries.length}
              onUndo={() => handleUndoConfig(selectedAgentId)}
              onRedo={() => handleRedoConfig(selectedAgentId)}
              onResetToSaved={() => handleResetConfigToSaved(selectedAgentId)}
              isReadOnly={isViewerOperator}
            />
          )}

          {currentTab === 'presets' && (
            <PresetsTab
              currentAgent={currentAgent}
              currentConfig={currentConfig}
              allAgents={agents}
              allConfigs={configs}
              presets={presets}
              onSavePresets={handleSavePresets}
              onApplyPresetToAgent={handleApplyPresetToAgent}
              onApplyPresetToAllAgents={handleApplyPresetToAllAgents}
              onAddToast={addToast}
              onNavigateTab={(tab) => setCurrentTab(tab as MainTab)}
            />
          )}

          {(currentTab === 'everos' || currentTab === 'memory-backend') && (
            <MemoryHubTab
              activeSection={currentTab === 'everos' ? 'everos' : 'memory-backend'}
              onChangeSection={(section) => setCurrentTab(section)}
              agents={agents.length > 0 ? agents : INITIAL_AGENTS}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => handleRequestAgentSwitch(id)}
              configs={configs}
              onUpdateAgentStorage={(targetId, storage) => {
                const base = configsRef.current[targetId] || DEFAULT_CONFIGS[targetId];
                updateAgentConfigWithHistory(targetId, { ...base, storage });
              }}
              onUpdateFleetStorage={(updatedMap) => {
                (Object.keys(updatedMap) as AgentId[]).forEach((id) => {
                  const base = configsRef.current[id] || DEFAULT_CONFIGS[id];
                  if (base) {
                    updateAgentConfigWithHistory(id, { ...base, storage: updatedMap[id] });
                  }
                });
              }}
              onSaveAgentConfig={(restart) => handleSaveConfig(restart)}
              onAddToast={addToast}
              onOpenAgentConfig={(agentId) => {
                handleRequestAgentSwitch(agentId, 'config');
              }}
            />
          )}

          {(currentTab === 'agent-skills' || currentTab === 'skills') && (
            <SkillsHubTab
              activeSection={currentTab === 'agent-skills' ? 'agent-skills' : 'skills'}
              onChangeSection={(section) => setCurrentTab(section)}
              agents={agents.length > 0 ? agents : INITIAL_AGENTS}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => handleRequestAgentSwitch(id)}
              installedSkills={currentAgentInstalledSkills}
              allAgentSkillsMap={agentSkillsMap}
              isLoadingInstalled={loadingAgentSkills}
              busyAction={busySkillAction}
              operationLogs={skillOperationLogs[selectedAgentId] || []}
              onRefreshSkills={(agentId) => loadAgentInstalledSkills(agentId, true)}
              onUpgradeSkill={handleUpgradeAgentSkill}
              onUpgradeAllSkills={handleUpgradeAllAgentSkills}
              onReinstallSkill={handleReinstallAgentSkill}
              onRemoveSkill={handleRemoveAgentSkill}
              catalogSkills={skills}
              onToggleSkill={handleToggleSkill}
              onBatchToggleSkills={handleBatchToggleSkills}
              onAddCustomSkill={handleAddCustomSkill}
              onSyncOpenClawRemote={handleSyncOpenClawRemote}
              isSyncingRemote={isSyncingRemote}
              selectedAgentName={currentAgent?.name || selectedAgentId}
            />
          )}

          {currentTab === 'mcp' && (
            <MCPTab
              mcpServers={mcpServers}
              onToggleServer={handleToggleMCPServer}
              onTestServer={handleTestMCPServer}
              onAddCustomServer={handleAddCustomMCPServer}
              onDeleteServer={handleDeleteMCPServer}
              onBatchAddServers={handleBatchAddMCPServers}
              onSyncOpenClawRemote={handleSyncOpenClawRemote}
              isSyncingRemote={isSyncingRemote}
              selectedAgentId={selectedAgentId}
            />
          )}

          {(currentTab === 'docker' || currentTab === 'docker-paths') && (
            <DockerHubTab
              activeSection={currentTab === 'docker-paths' ? 'docker-paths' : 'docker'}
              onChangeSection={(section) => setCurrentTab(section)}
              agents={agents}
              selectedAgentId={selectedAgentId}
              dockerInfo={dockerInfo}
              containerLogs={containerLogs}
              onStartAgent={handleStartAgent}
              onStopAgent={handleStopAgent}
              onRestartAgent={handleRestartAgent}
              onRestartAllContainers={handleRestartAllAgents}
              onInstallAgent={handleInstallAgent}
              onRefreshDetect={handleDetectAgents}
              onOpenDiscovery={() => setIsDiscoveryOpen(true)}
              onOpenOpenClawDoctor={handleFixOpenClaw}
              onAddToast={addToast}
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
            />
          )}

          {currentTab === 'diagnostics' && (
            <DiagnosticsTab
              currentAgentId={selectedAgentId}
              agent={currentAgent}
              config={currentConfig}
              agents={agents.length > 0 ? agents : INITIAL_AGENTS}
              configs={configs}
              savedConfigs={savedConfigs}
              dockerInfo={dockerInfo}
              containerLogs={containerLogs}
              activeTenantId={operatorSession?.activeTenantId}
              onAddToast={addToast}
              onFixOpenClaw={handleFixOpenClaw}
              isReadOnly={isViewerOperator}
              autoOpenDoctor={openDoctorOnDiagnostics}
              onDoctorDrawerClosed={() => setOpenDoctorOnDiagnostics(false)}
              gatewayStatus={gatewayStatus}
              onSetupGateway={() => handleSetupGateway({ mode: 'local', port: 8082, bind: 'lan', auto: false })}
              handleSetupGateway={() => handleSetupGateway({ mode: 'local', port: 8082, bind: 'lan', auto: false })}
              isSettingUpGateway={isSettingUpGateway}
              onOpenGatewayTab={() => setCurrentTab('gateway')}
              onRefreshGatewayCheck={() => checkGatewayOnboarding(false)}
            />
          )}

          {(currentTab === 'console' || currentTab === 'agent-logs') && (
            <ConsoleAndLogsHubTab
              activeSection={currentTab === 'agent-logs' ? 'agent-logs' : 'console'}
              onChangeSection={(section) => setCurrentTab(section)}
              agent={currentAgent}
              agents={agents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => handleRequestAgentSwitch(id)}
              messages={messages}
              execHistory={execHistory}
              bulkOperationLogs={bulkOperationLogs}
              onSendMessage={handleSendMessage}
              onClearHistory={() => {
                setMessages([]);
                setExecHistory([]);
              }}
              isThinking={isThinking}
            />
          )}

          {currentTab === 'export' && (
            <ExportTab onOpenConfigBackup={() => setIsConfigBundleOpen(true)} />
          )}

          {currentTab === 'updates' && (
            <VerifiedUpdatesTab selectedAgentId={selectedAgentId} />
          )}

          {currentTab === 'operations' && (
            <OperationsTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={addToast}
            />
          )}

          {currentTab === 'pipelines' && (
            <PipelineBuilderTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={addToast}
            />
          )}

          {currentTab === 'security' && (
            <SecurityVaultTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={addToast}
              onTenantsUpdated={() => void refreshSession()}
            />
          )}
          </Suspense>
          </TabErrorBoundary>
        </main>

        {/* Docked Bottom Menu (When docked to screen bottom) */}
        {menuLayout === 'docked_bottom' && (
          <aside className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-3 sm:px-6 lg:px-8 py-2 flex items-center justify-between shadow-2xl flex-wrap gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700/60 select-none mr-0.5 shrink-0">
                Bottom Menu
              </span>
              {bottomNavItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = isNavItemActive(currentTab, tab.id);
                return (
                  <button
                    key={tab.id}
                    id={`dock-tab-${tab.id}`}
                    onClick={() => setCurrentTab(tab.id as MainTab)}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      isActive
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                        isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}>
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              onClick={handleToggleMenuLayout}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors shrink-0"
              title="Return to stacked layout at top"
            >
              <PanelTop className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span className="hidden sm:inline">Stack Menus at Top</span>
            </button>
          </aside>
        )}
      </div>

      {/* Container Discovery & Wildcard Search Modal */}
      <ContainerDiscoveryModal
        isOpen={isDiscoveryOpen}
        onClose={() => setIsDiscoveryOpen(false)}
        agents={agents}
        onBindContainer={handleBindContainer}
        onUnbindContainer={handleUnbindContainer}
        onStartAgent={handleStartAgent}
      />

      {/* Running Container Execution Authorization Confirmation Modal */}
      {saveConfirmationState?.isOpen && (
        <AuthorizeContainerModal
          state={saveConfirmationState}
          onClose={() => {
            switchAfterSaveRef.current = null;
            setSaveConfirmationState(null);
          }}
          onToggleWebhookNotifications={(enabled) =>
            setSaveConfirmationState((prev) =>
              prev ? { ...prev, webhookNotificationsEnabled: enabled } : prev
            )
          }
          onSaveFileOnly={() => {
            const state = saveConfirmationState;
            setSaveConfirmationState(null);
            if (state) {
              handleSaveConfig(false, state.manualNativeContent, true, state.webhookNotificationsEnabled);
            }
          }}
          onAuthorizeAndExecute={() => {
            const state = saveConfirmationState;
            setSaveConfirmationState(null);
            if (state) {
              const shouldRestart = Boolean(state.restartContainer && (state.isContainerRunning ?? true));
              if (shouldRestart) {
                setAgents((prev) =>
                  prev.map((ag) =>
                    ag.id === state.agentId
                      ? { ...ag, status: 'restarting', uptimeSeconds: 0 }
                      : ag
                  )
                );
              }
              handleSaveConfig(shouldRestart, state.manualNativeContent, true, state.webhookNotificationsEnabled);
            }
          }}
          onRollbackConfig={
            unwrapConfigSnapshot(lastKnownGoodConfigs[saveConfirmationState.agentId]) ||
            getLatestConfigSnapshot(saveConfirmationState.agentId)?.config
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
              : undefined
          }
          onOpenHistory={() => {
            setSaveConfirmationState(null);
            setIsSnapshotHistoryOpen(true);
          }}
        />
      )}

      <ConfigSnapshotHistoryModal
        isOpen={isSnapshotHistoryOpen}
        agentId={selectedAgentId}
        agentName={currentAgent?.name || selectedAgentId}
        currentConfig={currentConfig}
        lastKnownGood={lastKnownGoodConfigs[selectedAgentId] || null}
        onClose={() => setIsSnapshotHistoryOpen(false)}
        onRestoreSnapshot={(restoredConfig, label) => {
          updateAgentConfigWithHistory(selectedAgentId, restoredConfig);
          addToast(
            'info',
            'Snapshot Loaded into Editor',
            `Loaded "${label}" for ${currentAgent?.name || selectedAgentId}. Review and press Save (Ctrl/Cmd+S) to apply.`
          );
        }}
      />

      <PreSaveValidationModal
        isOpen={isPreSaveModalOpen}
        agentId={selectedAgentId}
        agentName={currentAgent?.name || selectedAgentId}
        nextConfig={currentConfig}
        baselineConfig={lastKnownGoodConfigs[selectedAgentId]}
        isContainerRunning={currentAgent.status === 'running'}
        restartContainer={true}
        onClose={() => setIsPreSaveModalOpen(false)}
        onSave={({ restartContainer, checkpointLabel }) => {
          if (checkpointLabel) {
            handleSaveLastKnownGoodCheckpoint(selectedAgentId, checkpointLabel);
          }
          void handleSaveConfig(restartContainer);
        }}
      />

      <UnsavedChangesModal
        isOpen={Boolean(pendingAgentSwitch)}
        currentAgentName={currentAgent?.name || selectedAgentId}
        targetAgentName={
          (agents.length > 0 ? agents : INITIAL_AGENTS).find(
            (ag) => ag.id === pendingAgentSwitch?.targetAgentId
          )?.name || pendingAgentSwitch?.targetAgentId || ''
        }
        changedEntries={currentDirtyEntries}
        onCancel={() => setPendingAgentSwitch(null)}
        onKeepDraftAndSwitch={() => {
          if (!pendingAgentSwitch) return;
          const { targetAgentId, targetTab } = pendingAgentSwitch;
          setPendingAgentSwitch(null);
          setSelectedAgentId(targetAgentId);
          if (targetTab) setCurrentTab(targetTab);
        }}
        onDiscardAndSwitch={() => {
          if (!pendingAgentSwitch) return;
          const { targetAgentId, targetTab } = pendingAgentSwitch;
          const reverted = JSON.parse(
            JSON.stringify(savedConfigs[selectedAgentId] || DEFAULT_CONFIGS[selectedAgentId])
          );
          updateAgentConfigWithHistory(selectedAgentId, reverted);
          setPendingAgentSwitch(null);
          setSelectedAgentId(targetAgentId);
          if (targetTab) setCurrentTab(targetTab);
          addToast('info', 'Draft Discarded', `Reverted unsaved edits on ${currentAgent?.name || selectedAgentId}.`);
        }}
        onSaveAndSwitch={() => {
          if (!pendingAgentSwitch) return;
          switchAfterSaveRef.current = pendingAgentSwitch;
          setPendingAgentSwitch(null);
          void handleSaveConfig(true);
        }}
      />

      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        agents={agents.length > 0 ? agents : INITIAL_AGENTS}
        selectedAgentId={selectedAgentId}
        onSelectAgent={(id) => handleRequestAgentSwitch(id)}
        onNavigateTab={(tab) => setCurrentTab(tab)}
        extraActions={buildCommandPaletteExtraActions({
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
          onToggleTheme: toggleTheme,
          onToggleCompactMode: toggleDensity,
          onToggleMenuLayout: handleToggleMenuLayout,
          onOpenProfile: () => setIsProfileOpen(true),
          onSwitchTenant: (tid) => void switchTenant(tid),
        })}
      />

      {isBulkUpdateSummaryOpen && <BulkUpdateSummaryModal isOpen={isBulkUpdateSummaryOpen} onClose={() => setIsBulkUpdateSummaryOpen(false)} updates={lastBulkUpdate} />}

      <RestartConfirmModal
        state={restartConfirmationState}
        onCancel={closeRestartConfirmation}
        onConfirm={executeConfirmedRestart}
      />

      <ConfigBundleModal
        isOpen={isConfigBundleOpen}
        onClose={() => setIsConfigBundleOpen(false)}
        configs={configs}
        presets={presets}
        onImportConfigs={(mergedAgents, bundle) => {
          const importedIds = Object.keys(mergedAgents) as AgentId[];
          if (importedIds.length === 0) return;
          importedIds.forEach((id) => {
            const merged = mergedAgents[id];
            if (merged) updateAgentConfigWithHistory(id, merged);
          });
          addToast(
            'success',
            'Backup imported into editor',
            `Loaded ${importedIds.length} agent config(s) from ${new Date(bundle.exportedAt).toLocaleDateString()}. Existing secrets were preserved; review and save to apply.`
          );
        }}
      />

      <KeyboardShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />

      <OperatorProfileModal
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        session={operatorSession}
        tenants={tenants}
        onSwitchTenant={(tid) => void switchTenant(tid)}
        onLogout={() => void logoutOperator()}
        onAddToast={addToast}
      />

      {/* Toast Notification Container */}
      <ToastContainer toasts={toasts} onDismiss={removeToast} />
    </div>
  );
}
