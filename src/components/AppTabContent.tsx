import React, { Suspense } from 'react';
import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  AgentInstalledSkill,
  ChatMessage,
  DockerSystemInfo,
  GatewayOnboardingStatus,
  LastKnownGoodConfigSnapshot,
  MCPServerConfig,
  ModelPresetSnapshot,
  SkillItem,
  StorageConfig,
} from '../types';
import type { MainTab } from '../config/navigation';
import type { AgentExecResult } from '../utils/apiBridge';
import type { ConfigDiffEntry } from '../utils/configDiff';
import type { ConfigHistoryStackInfo } from '../hooks/useConfigHistory';
import type { BulkOperationLog } from '../hooks/useContainerLifecycle';
import type { ToastKind } from '../hooks/useToastQueue';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { DashboardTab } from './DashboardTab';
import { TabLoadingFallback } from './TabLoadingFallback';
import { TabErrorBoundary } from './TabErrorBoundary';
import { FleetPreflightMatrix } from './FleetPreflightMatrix';
import { ConfigInjectionAlert, type InjectionStatusInfo } from './ConfigInjectionAlert';
import type { VerboseLogData } from './VerboseLogInspector';
import type { GatewaySetupOptions } from '../hooks/useGatewayStatus';

const FleetOverviewTab = lazyWithRetry(() =>
  import('./FleetOverviewTab').then((m) => ({ default: m.FleetOverviewTab }))
);
const ConfigTab = lazyWithRetry(() => import('./ConfigTab').then((m) => ({ default: m.ConfigTab })));
const PresetsTab = lazyWithRetry(() => import('./PresetsTab').then((m) => ({ default: m.PresetsTab })));
const MemoryHubTab = lazyWithRetry(() => import('./MemoryHubTab').then((m) => ({ default: m.MemoryHubTab })));
const SkillsHubTab = lazyWithRetry(() => import('./SkillsHubTab').then((m) => ({ default: m.SkillsHubTab })));
const MCPTab = lazyWithRetry(() => import('./MCPTab').then((m) => ({ default: m.MCPTab })));
const DockerHubTab = lazyWithRetry(() => import('./DockerHubTab').then((m) => ({ default: m.DockerHubTab })));
const ConsoleAndLogsHubTab = lazyWithRetry(() =>
  import('./ConsoleAndLogsHubTab').then((m) => ({ default: m.ConsoleAndLogsHubTab }))
);
const ExportTab = lazyWithRetry(() => import('./ExportTab').then((m) => ({ default: m.ExportTab })));
const VerifiedUpdatesTab = lazyWithRetry(() =>
  import('./VerifiedUpdatesTab').then((m) => ({ default: m.VerifiedUpdatesTab }))
);
const DiagnosticsTab = lazyWithRetry(() =>
  import('./DiagnosticsTab').then((m) => ({ default: m.DiagnosticsTab }))
);
const GatewayTab = lazyWithRetry(() => import('./GatewayTab').then((m) => ({ default: m.GatewayTab })));
const OperationsTab = lazyWithRetry(() =>
  import('./OperationsTab').then((m) => ({ default: m.OperationsTab }))
);
const PipelineBuilderTab = lazyWithRetry(() =>
  import('./PipelineBuilderTab').then((m) => ({ default: m.PipelineBuilderTab }))
);
const SecurityVaultTab = lazyWithRetry(() =>
  import('./SecurityVaultTab').then((m) => ({ default: m.SecurityVaultTab }))
);
const CustomDashboardBuilder = lazyWithRetry(() =>
  import('./dashboard/CustomDashboardBuilder').then((m) => ({ default: m.CustomDashboardBuilder }))
);

export interface AppTabContentProps {
  currentTab: MainTab;
  currentTabLabel: string;
  selectedAgentId: AgentId;
  currentAgent: AgentInfo;
  currentConfig: AgentFullConfig;
  agents: AgentInfo[];
  tenantVisibleAgents: AgentInfo[];
  configs: Record<AgentId, AgentFullConfig>;
  savedConfigs: Record<AgentId, AgentFullConfig>;
  configsRef: React.MutableRefObject<Record<AgentId, AgentFullConfig>>;
  dockerInfo: DockerSystemInfo;
  isSimulatedMode: boolean;
  skills: SkillItem[];
  mcpServers: MCPServerConfig[];
  presets: ModelPresetSnapshot[];
  containerLogs: string[];
  versionErrors: Partial<Record<AgentId, string>>;
  dirtyEntriesByAgent: Record<AgentId, ConfigDiffEntry[]>;
  stagedNativeDrafts?: Partial<Record<AgentId, string>>;
  isCurrentAgentDirty: boolean;
  currentDirtyEntries: ConfigDiffEntry[];
  currentHistoryInfo: ConfigHistoryStackInfo;
  isSavingConfig: boolean;
  connectionStatus: 'untested' | 'testing' | 'connected' | 'failed';
  injectionAlertsMap: Partial<Record<AgentId, InjectionStatusInfo>>;
  injectionVerboseLogsMap: Partial<Record<AgentId, VerboseLogData>>;
  lastKnownGoodConfigs: Record<AgentId, LastKnownGoodConfigSnapshot>;
  checkpointHistoryMap: Record<AgentId, LastKnownGoodConfigSnapshot[]>;
  gatewayStatus: GatewayOnboardingStatus;
  isSettingUpGateway: boolean;
  openDoctorInConfig: boolean;
  openDoctorOnDiagnostics: boolean;
  agentSkillsMap: Record<string, AgentInstalledSkill[]>;
  currentAgentInstalledSkills: AgentInstalledSkill[];
  loadingAgentSkills: boolean;
  busySkillAction: string | null;
  skillOperationLogs: Partial<Record<AgentId, string[]>>;
  isSyncingRemote: boolean;
  messages: ChatMessage[];
  execHistory: AgentExecResult[];
  bulkOperationLogs: BulkOperationLog[];
  isThinking: boolean;
  activeTenantId: string;
  operatorTenantId?: string;
  isViewerOperator: boolean;
  onSetCurrentTab: (tab: MainTab) => void;
  onNavigateTab: (tab: string) => void;
  onRequestAgentSwitch: (agentId: AgentId, targetTab?: MainTab) => void;
  onSetInjectionAlert: (agentId: AgentId, info: InjectionStatusInfo | null) => void;
  onFetchAndInjectConfig: () => Promise<void>;
  onRestoreLastKnownGoodConfig: () => void;
  onInstallSelectedAgent: () => Promise<void>;
  onInstallAgent: (agentId: AgentId) => Promise<void>;
  onDetectAgents: () => Promise<void>;
  onDetectAllAgents: () => Promise<void>;
  onOpenDiscoveryModal: () => void;
  onStartAgent: (agentId: AgentId) => Promise<void>;
  onStopAgent: (agentId: AgentId) => Promise<void>;
  onRestartAgent: (agentId: AgentId) => void;
  onRestartAllAgents: () => Promise<void>;
  onApplyPresetToAgent: (preset: ModelPresetSnapshot) => void;
  onApplyPresetToAllAgents: (preset: ModelPresetSnapshot) => void;
  onSavePresets: (presets: ModelPresetSnapshot[]) => void;
  onAddToast: (type: ToastKind, title: string, description?: string) => void;
  onAddContainerLog: (log: string) => void;
  onResyncVersion: () => Promise<void>;
  onResetConfigToSaved: (agentId?: AgentId) => void;
  onDiscardAllUnsaved: () => void;
  onOpenConfigBundle: () => void;
  onDownloadSupportBundle: () => Promise<void>;
  onSetupGateway: (opts: GatewaySetupOptions) => Promise<void>;
  onRefreshGatewayCheck: () => Promise<void>;
  onUpdateAgentConfigWithHistory: (agentId: AgentId, cfg: AgentFullConfig) => void;
  onChangeStagedNativeDraft?: (agentId: AgentId, content: string | null) => void;
  onSaveConfig: (restart?: boolean, manualNativeContent?: string, skipConfirm?: boolean) => Promise<void>;
  onResetDefaults: () => void;
  onExecuteAgentCommand: (
    agentId: AgentId,
    cmd: string,
    options?: { dryRun?: boolean }
  ) => Promise<AgentExecResult>;
  onSaveLastKnownGoodCheckpoint: (agentId?: AgentId, note?: string) => void;
  onRestoreSpecificCheckpoint: (snapshot: LastKnownGoodConfigSnapshot) => void;
  onDeleteCheckpoint: (agentId: AgentId, checkpointId: string) => void;
  onTestConnection: () => Promise<void>;
  onUndoConfig: (agentId?: AgentId) => void;
  onRedoConfig: (agentId?: AgentId) => void;
  onRefreshSkills: (agentId: AgentId) => Promise<void>;
  onUpgradeSkill: (agentId: AgentId, skillId: string) => Promise<void>;
  onUpgradeAllSkills: (agentId: AgentId) => Promise<void>;
  onReinstallSkill: (agentId: AgentId, skillId: string) => Promise<void>;
  onRemoveSkill: (agentId: AgentId, skillId: string) => Promise<void>;
  onToggleSkill: (skillId: string) => Promise<void>;
  onBatchToggleSkills: (skillIds: string[], install: boolean) => Promise<void>;
  onAddCustomSkill: (skill: SkillItem) => void;
  onSyncOpenClawRemote: () => Promise<void>;
  onToggleMCPServer: (serverId: string) => Promise<void>;
  onTestMCPServer: (serverId: string) => Promise<void>;
  onAddCustomMCPServer: (server: MCPServerConfig) => void;
  onDeleteMCPServer: (serverId: string) => void;
  onBatchAddMCPServers: (servers: MCPServerConfig[]) => void;
  onOpenOpenClawDoctor: () => void;
  onCloseDoctorInDiagnostics: () => void;
  onSendMessage: (text: string) => Promise<void>;
  onClearHistory: () => void;
  onRefreshSession: () => Promise<void>;
}

export const AppTabContent: React.FC<AppTabContentProps> = ({
  currentTab,
  currentTabLabel,
  selectedAgentId,
  currentAgent,
  currentConfig,
  agents,
  tenantVisibleAgents,
  configs,
  savedConfigs,
  configsRef,
  dockerInfo,
  isSimulatedMode,
  skills,
  mcpServers,
  presets,
  containerLogs,
  versionErrors,
  dirtyEntriesByAgent,
  stagedNativeDrafts,
  isCurrentAgentDirty,
  currentDirtyEntries,
  currentHistoryInfo,
  isSavingConfig,
  connectionStatus,
  injectionAlertsMap,
  injectionVerboseLogsMap,
  lastKnownGoodConfigs,
  checkpointHistoryMap,
  gatewayStatus,
  isSettingUpGateway,
  openDoctorInConfig,
  openDoctorOnDiagnostics,
  agentSkillsMap,
  currentAgentInstalledSkills,
  loadingAgentSkills,
  busySkillAction,
  skillOperationLogs,
  isSyncingRemote,
  messages,
  execHistory,
  bulkOperationLogs,
  isThinking,
  activeTenantId,
  operatorTenantId,
  isViewerOperator,
  onSetCurrentTab,
  onNavigateTab,
  onRequestAgentSwitch,
  onSetInjectionAlert,
  onFetchAndInjectConfig,
  onRestoreLastKnownGoodConfig,
  onInstallSelectedAgent,
  onInstallAgent,
  onDetectAgents,
  onDetectAllAgents,
  onOpenDiscoveryModal,
  onStartAgent,
  onStopAgent,
  onRestartAgent,
  onRestartAllAgents,
  onApplyPresetToAgent,
  onApplyPresetToAllAgents,
  onSavePresets,
  onAddToast,
  onAddContainerLog,
  onResyncVersion,
  onResetConfigToSaved,
  onDiscardAllUnsaved,
  onOpenConfigBundle,
  onDownloadSupportBundle,
  onSetupGateway,
  onRefreshGatewayCheck,
  onUpdateAgentConfigWithHistory,
  onChangeStagedNativeDraft,
  onSaveConfig,
  onResetDefaults,
  onExecuteAgentCommand,
  onSaveLastKnownGoodCheckpoint,
  onRestoreSpecificCheckpoint,
  onDeleteCheckpoint,
  onTestConnection,
  onUndoConfig,
  onRedoConfig,
  onRefreshSkills,
  onUpgradeSkill,
  onUpgradeAllSkills,
  onReinstallSkill,
  onRemoveSkill,
  onToggleSkill,
  onBatchToggleSkills,
  onAddCustomSkill,
  onSyncOpenClawRemote,
  onToggleMCPServer,
  onTestMCPServer,
  onAddCustomMCPServer,
  onDeleteMCPServer,
  onBatchAddMCPServers,
  onOpenOpenClawDoctor,
  onCloseDoctorInDiagnostics,
  onSendMessage,
  onClearHistory,
  onRefreshSession,
}) => {
  return (
    <>
      {currentTab !== 'config' && (
        <ConfigInjectionAlert
          info={injectionAlertsMap[selectedAgentId] || null}
          currentAgentId={selectedAgentId}
          onDismiss={() => onSetInjectionAlert(selectedAgentId, null)}
          onRetry={onFetchAndInjectConfig}
          onRestoreLastKnownGood={onRestoreLastKnownGoodConfig}
          hasLastKnownGood={Boolean(lastKnownGoodConfigs[selectedAgentId])}
        />
      )}

      <TabErrorBoundary
        resetKey={`${currentTab}:${selectedAgentId}`}
        tabLabel={currentTabLabel}
        onGoHome={() => onSetCurrentTab('dashboard')}
      >
        <Suspense fallback={<TabLoadingFallback />}>
          <div key={currentTab} className="animate-tab-panel-enter">
          {currentTab === 'dashboard' && (
            <DashboardTab
              agent={currentAgent}
              config={currentConfig}
              dockerInfo={dockerInfo}
              skills={skills}
              mcpServers={mcpServers}
              onNavigateTab={onNavigateTab}
              onInstallAgent={onInstallSelectedAgent}
              onDetectAgent={onDetectAgents}
              onOpenDiscovery={onOpenDiscoveryModal}
              allAgents={tenantVisibleAgents}
              onRestartAgent={onRestartAgent}
              onSelectAgent={(id) => onRequestAgentSwitch(id)}
              presets={presets}
              onApplyPresetToAgent={onApplyPresetToAgent}
              onAddToast={onAddToast}
              onAddLog={onAddContainerLog}
              versionErrors={versionErrors}
              onResyncVersion={onResyncVersion}
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              configs={configs}
            />
          )}

          {currentTab === 'dashboard' && (
            <details className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <summary className="cursor-pointer select-none text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center justify-between">
                <span>Custom Telemetry Workspace &amp; Fleet Pre-flight Matrix</span>
                <span className="text-[11px] font-normal normal-case text-slate-500">Click to expand builder &amp; matrix</span>
              </summary>
              <div className="mt-4 space-y-6">
                <CustomDashboardBuilder
                  activeTenantId={operatorTenantId}
                  runningAgents={agents.filter((a) => a.status === 'running').length}
                  totalAgents={agents.length > 0 ? agents.length : INITIAL_AGENTS.length}
                  onNavigateTab={onNavigateTab}
                  onAddToast={onAddToast}
                />
                <FleetPreflightMatrix
                  agents={agents.length > 0 ? agents : INITIAL_AGENTS}
                  configs={configs}
                  onSelectAgentTab={(agentId, tab) => {
                    onRequestAgentSwitch(agentId, tab as MainTab);
                  }}
                  onRefresh={() => {
                    void onDetectAgents();
                    onAddToast('info', 'Fleet Pre-flight Refreshed', 'Checked all four agent configurations.');
                  }}
                />
              </div>
            </details>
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
              onDetectAll={onDetectAllAgents}
              onStartAgent={onStartAgent}
              onStopAgent={onStopAgent}
              onRestartAgent={onRestartAgent}
              onRestartAllAgents={onRestartAllAgents}
              onOpenAgentTab={(agentId, tab) => onRequestAgentSwitch(agentId, tab)}
              onNavigateTab={onNavigateTab}
              onResetAgentToSaved={onResetConfigToSaved}
              onDiscardAllUnsaved={onDiscardAllUnsaved}
              onUpdateAgentConfig={onUpdateAgentConfigWithHistory}
              onOpenConfigBackup={onOpenConfigBundle}
              onDownloadSupportBundle={onDownloadSupportBundle}
              onPreflightRefreshed={({ clean, warnings, blockers }) =>
                onAddToast(
                  blockers > 0 ? 'error' : warnings > 0 ? 'info' : 'success',
                  'Fleet Pre-flight Refreshed',
                  `${clean} clean, ${warnings} warning(s), ${blockers} blocker(s).`
                )
              }
              onBulkPreflightRepaired={({ totalFixes, touchedAgents }) =>
                onAddToast(
                  'success',
                  'Fleet Auto-Fix Applied',
                  `Applied ${totalFixes} safe fix(es) across ${touchedAgents.join(', ')}. Review diffs and Save to persist.`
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
              onSetupGateway={onSetupGateway}
              onRefreshGatewayCheck={onRefreshGatewayCheck}
              isSettingUp={isSettingUpGateway}
              isReadOnly={isViewerOperator}
              onAddToast={onAddToast}
              onUpdateConfig={(newCfg) => onUpdateAgentConfigWithHistory(selectedAgentId, newCfg)}
              onSaveConfig={() => void onSaveConfig(true)}
            />
          )}

          {currentTab === 'config' && (
            <ConfigTab
              agentId={selectedAgentId}
              initialNative={openDoctorInConfig}
              config={currentConfig}
              onChangeConfig={(newCfg) => onUpdateAgentConfigWithHistory(selectedAgentId, newCfg)}
              onSaveConfig={onSaveConfig}
              stagedNativeContent={stagedNativeDrafts?.[selectedAgentId]}
              onChangeNativeDraft={(content) => onChangeStagedNativeDraft?.(selectedAgentId, content)}
              onResetDefaults={onResetDefaults}
              isSaving={isSavingConfig}
              onInjectConfig={onFetchAndInjectConfig}
              injectionStatus={injectionAlertsMap[selectedAgentId] || null}
              onDismissInjectionStatus={() => onSetInjectionAlert(selectedAgentId, null)}
              externalVerboseLog={injectionVerboseLogsMap[selectedAgentId] || null}
              onExecuteCommand={onExecuteAgentCommand}
              allConfigs={configs}
              allAgents={agents}
              onUpdateAgentConfig={(id, newCfg) => onUpdateAgentConfigWithHistory(id, newCfg)}
              lastKnownGoodSnapshot={lastKnownGoodConfigs[selectedAgentId] || null}
              onRestoreLastKnownGood={onRestoreLastKnownGoodConfig}
              onSaveLastKnownGoodCheckpoint={onSaveLastKnownGoodCheckpoint}
              checkpointHistory={checkpointHistoryMap[selectedAgentId] || []}
              onRestoreSpecificCheckpoint={onRestoreSpecificCheckpoint}
              onDeleteCheckpoint={(checkpointId) => onDeleteCheckpoint(selectedAgentId, checkpointId)}
              onTestConnection={onTestConnection}
              handleTestConnection={onTestConnection}
              connectionStatus={connectionStatus}
              canUndo={currentHistoryInfo.canUndo}
              canRedo={currentHistoryInfo.canRedo}
              undoCount={currentHistoryInfo.undoCount}
              redoCount={currentHistoryInfo.redoCount}
              isDirty={isCurrentAgentDirty}
              dirtyCount={currentDirtyEntries.length}
              onUndo={() => onUndoConfig(selectedAgentId)}
              onRedo={() => onRedoConfig(selectedAgentId)}
              onResetToSaved={() => onResetConfigToSaved(selectedAgentId)}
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
              onSavePresets={onSavePresets}
              onApplyPresetToAgent={onApplyPresetToAgent}
              onApplyPresetToAllAgents={onApplyPresetToAllAgents}
              onAddToast={onAddToast}
              onNavigateTab={(tab) => onSetCurrentTab(tab as MainTab)}
            />
          )}

          {(currentTab === 'everos' || currentTab === 'memory-backend') && (
            <MemoryHubTab
              activeSection={currentTab === 'everos' ? 'everos' : 'memory-backend'}
              onChangeSection={(section) => onSetCurrentTab(section)}
              agents={agents.length > 0 ? agents : INITIAL_AGENTS}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => onRequestAgentSwitch(id)}
              configs={configs}
              onUpdateAgentStorage={(targetId, storage: StorageConfig) => {
                const base = configsRef.current[targetId] || DEFAULT_CONFIGS[targetId];
                onUpdateAgentConfigWithHistory(targetId, { ...base, storage });
              }}
              onUpdateFleetStorage={(updatedMap) => {
                (Object.keys(updatedMap) as AgentId[]).forEach((id) => {
                  const base = configsRef.current[id] || DEFAULT_CONFIGS[id];
                  if (base) {
                    onUpdateAgentConfigWithHistory(id, { ...base, storage: updatedMap[id] });
                  }
                });
              }}
              onSaveAgentConfig={(restart) => void onSaveConfig(restart)}
              onAddToast={onAddToast}
              onOpenAgentConfig={(agentId) => onRequestAgentSwitch(agentId, 'config')}
            />
          )}

          {(currentTab === 'agent-skills' || currentTab === 'skills') && (
            <SkillsHubTab
              activeSection={currentTab === 'agent-skills' ? 'agent-skills' : 'skills'}
              onChangeSection={(section) => onSetCurrentTab(section)}
              agents={agents.length > 0 ? agents : INITIAL_AGENTS}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => onRequestAgentSwitch(id)}
              installedSkills={currentAgentInstalledSkills}
              allAgentSkillsMap={agentSkillsMap}
              isLoadingInstalled={loadingAgentSkills}
              busyAction={busySkillAction}
              operationLogs={skillOperationLogs[selectedAgentId] || []}
              onRefreshSkills={(agentId) => onRefreshSkills(agentId)}
              onUpgradeSkill={onUpgradeSkill}
              onUpgradeAllSkills={onUpgradeAllSkills}
              onReinstallSkill={onReinstallSkill}
              onRemoveSkill={onRemoveSkill}
              catalogSkills={skills}
              onToggleSkill={onToggleSkill}
              onBatchToggleSkills={onBatchToggleSkills}
              onAddCustomSkill={onAddCustomSkill}
              onSyncOpenClawRemote={onSyncOpenClawRemote}
              isSyncingRemote={isSyncingRemote}
              selectedAgentName={currentAgent?.name || selectedAgentId}
            />
          )}

          {currentTab === 'mcp' && (
            <MCPTab
              mcpServers={mcpServers}
              onToggleServer={onToggleMCPServer}
              onTestServer={onTestMCPServer}
              onAddCustomServer={onAddCustomMCPServer}
              onDeleteServer={onDeleteMCPServer}
              onBatchAddServers={onBatchAddMCPServers}
              onSyncOpenClawRemote={onSyncOpenClawRemote}
              isSyncingRemote={isSyncingRemote}
              selectedAgentId={selectedAgentId}
            />
          )}

          {(currentTab === 'docker' || currentTab === 'docker-paths') && (
            <DockerHubTab
              activeSection={currentTab === 'docker-paths' ? 'docker-paths' : 'docker'}
              onChangeSection={(section) => onSetCurrentTab(section)}
              agents={agents}
              selectedAgentId={selectedAgentId}
              dockerInfo={dockerInfo}
              containerLogs={containerLogs}
              onStartAgent={onStartAgent}
              onStopAgent={onStopAgent}
              onRestartAgent={onRestartAgent}
              onRestartAllContainers={onRestartAllAgents}
              onInstallAgent={onInstallAgent}
              onRefreshDetect={onDetectAgents}
              onOpenDiscovery={onOpenDiscoveryModal}
              onOpenOpenClawDoctor={onOpenOpenClawDoctor}
              onAddToast={onAddToast}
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
              activeTenantId={operatorTenantId}
              onAddToast={onAddToast}
              onFixOpenClaw={onOpenOpenClawDoctor}
              isReadOnly={isViewerOperator}
              autoOpenDoctor={openDoctorOnDiagnostics}
              onDoctorDrawerClosed={onCloseDoctorInDiagnostics}
              gatewayStatus={gatewayStatus}
              onSetupGateway={() => void onSetupGateway({ mode: 'local', port: 8082, bind: 'lan', auto: false })}
              handleSetupGateway={() => void onSetupGateway({ mode: 'local', port: 8082, bind: 'lan', auto: false })}
              isSettingUpGateway={isSettingUpGateway}
              onOpenGatewayTab={() => onSetCurrentTab('gateway')}
              onRefreshGatewayCheck={onRefreshGatewayCheck}
            />
          )}

          {(currentTab === 'console' || currentTab === 'agent-logs') && (
            <ConsoleAndLogsHubTab
              activeSection={currentTab === 'agent-logs' ? 'agent-logs' : 'console'}
              onChangeSection={(section) => onSetCurrentTab(section)}
              agent={currentAgent}
              agents={agents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={(id) => onRequestAgentSwitch(id)}
              messages={messages}
              execHistory={execHistory}
              bulkOperationLogs={bulkOperationLogs}
              onSendMessage={(text) => void onSendMessage(text)}
              onClearHistory={onClearHistory}
              isThinking={isThinking}
            />
          )}

          {currentTab === 'export' && <ExportTab onOpenConfigBackup={onOpenConfigBundle} />}

          {currentTab === 'updates' && <VerifiedUpdatesTab selectedAgentId={selectedAgentId} />}

          {currentTab === 'operations' && (
            <OperationsTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={onAddToast}
            />
          )}

          {currentTab === 'pipelines' && (
            <PipelineBuilderTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={onAddToast}
            />
          )}

          {currentTab === 'security' && (
            <SecurityVaultTab
              activeTenantId={activeTenantId}
              isReadOnly={isViewerOperator}
              onAddToast={onAddToast}
              onTenantsUpdated={() => void onRefreshSession()}
            />
          )}
          </div>
        </Suspense>
      </TabErrorBoundary>
    </>
  );
};

export default AppTabContent;
