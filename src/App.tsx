import React from 'react';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from './data/defaults';
import type { AgentId } from './types';
import { Navbar } from './components/Navbar';
import { AppTabContent } from './components/AppTabContent';
import { AppModals } from './components/AppModals';
import {
  isSubTabActive,
  resolveWorkspaceHub,
} from './config/navigation';
import { AppSidebar } from './components/AppSidebar';
import { SimulationModeBanner } from './components/SimulationModeBanner';
import { GlobalAlertsPopover } from './components/navigation/GlobalAlertsPopover';
import { WorkspaceHubTabs } from './components/navigation/WorkspaceHubTabs';
import { useClawDockController } from './hooks/useClawDockController';

export default function App() {
  const c = useClawDockController();

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 flex font-sans selection:bg-indigo-600 selection:text-white">
      <AppSidebar
        isMobileMenuOpen={c.isMobileMenuOpen}
        onCloseMobileMenu={() => c.setIsMobileMenuOpen(false)}
        currentTab={c.currentTab}
        onSelectTab={c.setCurrentTab}
        topNavItems={c.topNavItems}
        bottomNavItems={c.bottomNavItems}
        agents={c.tenantVisibleAgents}
        fallbackAgents={c.tenantFallbackAgents}
        selectedAgentId={c.selectedAgentId}
        currentAgent={c.currentAgent}
        onSelectAgent={(id) => c.handleRequestAgentSwitch(id)}
        sidebarTransitionMap={c.sidebarTransitionMap}
        dirtyCountByAgent={c.dirtyCountByAgent}
        isDetecting={c.isDetecting}
        dockerInfo={c.dockerInfo}
        menuLayout={c.menuLayout}
        onToggleMenuLayout={c.handleToggleMenuLayout}
        operatorSession={c.operatorSession}
        tenants={c.tenants}
        onSwitchTenant={(tid) => void c.switchTenant(tid)}
        onOpenProfile={() => c.setIsProfileOpen(true)}
        onOpenSetupWizard={() => c.setIsSetupWizardOpen(true)}
        onLogout={() => void c.logoutOperator()}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <Navbar
          agents={c.tenantVisibleAgents}
          selectedAgentId={c.selectedAgentId}
          onSelectAgent={(id) => c.handleRequestAgentSwitch(id)}
          dockerInfo={c.dockerInfo}
          onRefreshDetect={c.handleDetectAgents}
          onToggleContainer={() => {
            if (c.currentAgent.status === 'running') {
              c.handleStopAgent(c.selectedAgentId);
            } else {
              c.handleStartAgent(c.selectedAgentId);
            }
          }}
          onRestartContainer={() => c.handleRestartAgent(c.selectedAgentId)}
          isDetecting={c.isDetecting}
          onOpenExport={() => c.setCurrentTab('export')}
          onOpenDiscovery={() => c.setIsDiscoveryOpen(true)}
          onOpenUpdates={() => c.setCurrentTab('updates')}
          updates={[]}
          onOpenMobileMenu={() => c.setIsMobileMenuOpen(true)}
          versionErrors={c.versionErrors}
          onResyncVersion={c.refreshAgentVersions}
          operatorSession={c.operatorSession}
          tenants={c.tenants}
          onSwitchTenant={(tid) => void c.switchTenant(tid)}
          onOpenProfile={() => c.setIsProfileOpen(true)}
          onOpenCommandPalette={() => c.setIsCommandPaletteOpen(true)}
          alertsNode={
            <GlobalAlertsPopover
              fleetAlerts={c.fleetAlerts}
              activeTenantId={c.operatorSession?.activeTenantId}
              onNavigate={(tab, agentId) => {
                if (agentId) c.setSelectedAgentId(agentId);
                c.setCurrentTab(tab);
              }}
            />
          }
          onLogout={() => void c.logoutOperator()}
          appVersion={c.appVersion}
        />

        <SimulationModeBanner
          isSimulated={c.isSimulatedMode}
          socketPath={c.dockerInfo.socketPath}
          onOpenDocker={() => c.setCurrentTab('docker')}
        />

        {/* Six Task-Oriented Workspace Hubs + Contextual Sub-Tab Strip */}
        <WorkspaceHubTabs
          currentTab={c.currentTab}
          onSelectTab={c.setCurrentTab}
          topNavItems={c.topNavItems}
          dirtyAgentIds={c.dirtyAgentIds}
          isCurrentAgentDirty={c.isCurrentAgentDirty}
          currentDirtyCount={c.currentDirtyEntries.length}
          currentAgent={c.currentAgent}
          selectedAgentId={c.selectedAgentId}
          onSaveCurrentConfig={() => void c.handleSaveConfig(true)}
          onRequestAgentSwitch={(agentId, targetTab) => c.handleRequestAgentSwitch(agentId, targetTab)}
          onOpenSetupWizard={() => c.setIsSetupWizardOpen(true)}
          onOpenSnapshotHistory={() => c.setIsSnapshotHistoryOpen(true)}
          onOpenConfigBundle={() => c.setIsConfigBundleOpen(true)}
          onOpenShortcuts={() => c.setIsShortcutsOpen(true)}
          isDark={c.isDark}
          theme={c.theme}
          onToggleTheme={c.toggleTheme}
          isCompact={c.isCompact}
          density={c.density}
          onToggleDensity={c.toggleDensity}
          dockerInfo={c.dockerInfo}
        />

        {/* Viewport container */}
        <main
          id="clawdock-tabpanel"
          role="tabpanel"
          aria-labelledby={`main-tab-${resolveWorkspaceHub(c.currentTab).defaultTab}`}
          className="clawdock-main-viewport flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto"
        >
          <AppTabContent
            currentTab={c.currentTab}
            currentTabLabel={resolveWorkspaceHub(c.currentTab).subTabs.find((s) => isSubTabActive(c.currentTab, s))?.label || c.currentTab}
            selectedAgentId={c.selectedAgentId}
            currentAgent={c.currentAgent}
            currentConfig={c.currentConfig}
            agents={c.agents}
            tenantVisibleAgents={c.tenantVisibleAgents}
            configs={c.configs}
            savedConfigs={c.savedConfigs}
            configsRef={c.configsRef}
            dockerInfo={c.dockerInfo}
            isSimulatedMode={c.isSimulatedMode}
            skills={c.skills}
            mcpServers={c.mcpServers}
            presets={c.presets}
            containerLogs={c.containerLogs}
            versionErrors={c.versionErrors}
            dirtyEntriesByAgent={c.dirtyEntriesByAgent}
            stagedNativeDrafts={c.stagedNativeDrafts}
            isCurrentAgentDirty={c.isCurrentAgentDirty}
            currentDirtyEntries={c.currentDirtyEntries}
            currentHistoryInfo={c.currentHistoryInfo}
            isSavingConfig={c.isSavingConfig}
            connectionStatus={c.connectionStatus}
            injectionAlertsMap={c.injectionAlertsMap}
            injectionVerboseLogsMap={c.injectionVerboseLogsMap}
            lastKnownGoodConfigs={c.lastKnownGoodConfigs}
            checkpointHistoryMap={c.checkpointHistoryMap}
            gatewayStatus={c.gatewayStatus}
            isSettingUpGateway={c.isSettingUpGateway}
            openDoctorInConfig={c.openDoctorInConfig}
            openDoctorOnDiagnostics={c.openDoctorOnDiagnostics}
            agentSkillsMap={c.agentSkillsMap}
            currentAgentInstalledSkills={c.currentAgentInstalledSkills}
            loadingAgentSkills={c.loadingAgentSkills}
            busySkillAction={c.busySkillAction}
            skillOperationLogs={c.skillOperationLogs}
            isSyncingRemote={c.isSyncingRemote}
            messages={c.messages}
            execHistory={c.execHistory}
            bulkOperationLogs={c.bulkOperationLogs}
            isThinking={c.isThinking}
            activeTenantId={c.activeTenantId}
            operatorTenantId={c.operatorSession?.activeTenantId}
            isViewerOperator={c.isViewerOperator}
            onSetCurrentTab={c.setCurrentTab}
            onNavigateTab={c.handleNavigateTab}
            onRequestAgentSwitch={c.handleRequestAgentSwitch}
            onSetInjectionAlert={c.setInjectionAlert}
            onFetchAndInjectConfig={c.fetchAndInjectConfig}
            onRestoreLastKnownGoodConfig={c.handleRestoreLastKnownGoodConfig}
            onInstallSelectedAgent={c.handleInstallSelectedAgent}
            onInstallAgent={c.handleInstallAgent}
            onDetectAgents={c.handleDetectAgents}
            onDetectAllAgents={c.handleDetectAllAgents}
            onOpenDiscoveryModal={c.handleOpenDiscoveryModal}
            onStartAgent={c.handleStartAgent}
            onStopAgent={c.handleStopAgent}
            onRestartAgent={c.handleRestartAgent}
            onRestartAllAgents={c.handleRestartAllAgents}
            onApplyPresetToAgent={c.handleApplyPresetToAgent}
            onApplyPresetToAllAgents={c.handleApplyPresetToAllAgents}
            onSavePresets={c.handleSavePresets}
            onAddToast={c.addToast}
            onAddContainerLog={c.handleAddContainerLog}
            onResyncVersion={c.refreshAgentVersions}
            onResetConfigToSaved={c.handleResetConfigToSaved}
            onDiscardAllUnsaved={c.handleDiscardAllUnsaved}
            onOpenConfigBundle={() => c.setIsConfigBundleOpen(true)}
            onDownloadSupportBundle={c.handleDownloadSupportBundle}
            onSetupGateway={c.handleSetupGateway}
            onRefreshGatewayCheck={() => c.checkGatewayOnboarding(false)}
            onUpdateAgentConfigWithHistory={c.updateAgentConfigWithHistory}
            onChangeStagedNativeDraft={c.setStagedNativeDraft}
            onSaveConfig={c.handleSaveConfig}
            onResetDefaults={c.handleResetDefaults}
            onExecuteAgentCommand={c.handleExecuteAgentCommand}
            onSaveLastKnownGoodCheckpoint={c.handleSaveLastKnownGoodCheckpoint}
            onRestoreSpecificCheckpoint={c.handleRestoreSpecificCheckpoint}
            onDeleteCheckpoint={c.handleDeleteCheckpoint}
            onTestConnection={c.handleTestConnection}
            onUndoConfig={c.handleUndoConfig}
            onRedoConfig={c.handleRedoConfig}
            onRefreshSkills={(agentId) => c.loadAgentInstalledSkills(agentId, true)}
            onUpgradeSkill={c.handleUpgradeAgentSkill}
            onUpgradeAllSkills={c.handleUpgradeAllAgentSkills}
            onReinstallSkill={c.handleReinstallAgentSkill}
            onRemoveSkill={c.handleRemoveAgentSkill}
            onToggleSkill={c.handleToggleSkill}
            onBatchToggleSkills={c.handleBatchToggleSkills}
            onAddCustomSkill={c.handleAddCustomSkill}
            onSyncOpenClawRemote={c.handleSyncOpenClawRemote}
            onToggleMCPServer={c.handleToggleMCPServer}
            onTestMCPServer={c.handleTestMCPServer}
            onAddCustomMCPServer={c.handleAddCustomMCPServer}
            onDeleteMCPServer={c.handleDeleteMCPServer}
            onBatchAddMCPServers={c.handleBatchAddMCPServers}
            onOpenOpenClawDoctor={c.handleFixOpenClaw}
            onCloseDoctorInDiagnostics={() => c.setOpenDoctorOnDiagnostics(false)}
            onSendMessage={c.handleSendMessage}
            onClearHistory={() => {
              c.setMessages([]);
              c.setExecHistory([]);
            }}
            onRefreshSession={c.refreshSession}
          />
        </main>
      </div>

      <AppModals
        isCommandPaletteOpen={c.isCommandPaletteOpen}
        onCloseCommandPalette={() => c.setIsCommandPaletteOpen(false)}
        isSnapshotHistoryOpen={c.isSnapshotHistoryOpen}
        onOpenSnapshotHistory={() => c.setIsSnapshotHistoryOpen(true)}
        onCloseSnapshotHistory={() => c.setIsSnapshotHistoryOpen(false)}
        isPreSaveModalOpen={c.isPreSaveModalOpen}
        onClosePreSaveModal={() => c.setIsPreSaveModalOpen(false)}
        isConfigBundleOpen={c.isConfigBundleOpen}
        onCloseConfigBundle={() => c.setIsConfigBundleOpen(false)}
        isShortcutsOpen={c.isShortcutsOpen}
        onCloseShortcuts={() => c.setIsShortcutsOpen(false)}
        isDiscoveryOpen={c.isDiscoveryOpen}
        onCloseDiscovery={() => c.setIsDiscoveryOpen(false)}
        isBulkUpdateSummaryOpen={c.isBulkUpdateSummaryOpen}
        onCloseBulkUpdateSummary={() => c.setIsBulkUpdateSummaryOpen(false)}
        isProfileOpen={c.isProfileOpen}
        onCloseProfile={() => c.setIsProfileOpen(false)}
        isSetupWizardOpen={c.isSetupWizardOpen}
        onCloseSetupWizard={() => c.setIsSetupWizardOpen(false)}
        onRefreshDetect={c.handleDetectAgents}
        saveConfirmationState={c.saveConfirmationState}
        onCloseSaveConfirmation={() => {
          c.switchAfterSaveRef.current = null;
          c.setSaveConfirmationState(null);
        }}
        onToggleWebhookNotifications={(enabled) =>
          c.setSaveConfirmationState((prev) => (prev ? { ...prev, webhookNotificationsEnabled: enabled } : prev))
        }
        onSaveFileOnly={() => {
          const state = c.saveConfirmationState;
          c.setSaveConfirmationState(null);
          if (state) {
            c.handleSaveConfig(false, state.manualNativeContent, true, state.webhookNotificationsEnabled);
          }
        }}
        onAuthorizeAndExecute={() => {
          const state = c.saveConfirmationState;
          c.setSaveConfirmationState(null);
          if (state) {
            const shouldRestart = Boolean(state.restartContainer && (state.isContainerRunning ?? true));
            if (shouldRestart) {
              c.setAgents((prev) =>
                prev.map((ag) => (ag.id === state.agentId ? { ...ag, status: 'restarting', uptimeSeconds: 0 } : ag))
              );
            }
            c.handleSaveConfig(shouldRestart, state.manualNativeContent, true, state.webhookNotificationsEnabled);
          }
        }}
        onRollbackSaveConfig={c.rollbackSaveConfig}
        restartConfirmationState={c.restartConfirmationState}
        onCancelRestart={c.closeRestartConfirmation}
        onConfirmRestart={c.executeConfirmedRestart}
        pendingAgentSwitch={c.pendingAgentSwitch}
        changedEntries={c.currentDirtyEntries}
        onCancelAgentSwitch={() => c.setPendingAgentSwitch(null)}
        onKeepDraftAndSwitch={() => {
          if (!c.pendingAgentSwitch) return;
          const { targetAgentId, targetTab } = c.pendingAgentSwitch;
          c.setPendingAgentSwitch(null);
          c.setSelectedAgentId(targetAgentId);
          if (targetTab) c.setCurrentTab(targetTab);
        }}
        onDiscardAndSwitch={() => {
          if (!c.pendingAgentSwitch) return;
          const { targetAgentId, targetTab } = c.pendingAgentSwitch;
          const reverted = JSON.parse(
            JSON.stringify(c.savedConfigs[c.selectedAgentId] || DEFAULT_CONFIGS[c.selectedAgentId])
          );
          c.updateAgentConfigWithHistory(c.selectedAgentId, reverted);
          c.setStagedNativeDraft(c.selectedAgentId, null);
          c.setPendingAgentSwitch(null);
          c.setSelectedAgentId(targetAgentId);
          if (targetTab) c.setCurrentTab(targetTab);
          c.addToast('info', 'Draft Discarded', `Reverted unsaved edits on ${c.currentAgent?.name || c.selectedAgentId}.`);
        }}
        onSaveAndSwitch={() => {
          if (!c.pendingAgentSwitch) return;
          c.switchAfterSaveRef.current = c.pendingAgentSwitch;
          c.setPendingAgentSwitch(null);
          void c.handleSaveConfig(true);
        }}
        agents={c.agents}
        commandPaletteAgents={c.agents.length > 0 ? c.agents : INITIAL_AGENTS}
        selectedAgentId={c.selectedAgentId}
        currentAgent={c.currentAgent}
        currentConfig={c.currentConfig}
        lastKnownGoodConfigs={c.lastKnownGoodConfigs}
        configs={c.configs}
        presets={c.presets}
        lastBulkUpdate={c.lastBulkUpdate}
        commandPaletteExtraActions={c.commandPaletteExtraActions}
        onSelectAgent={(id) => c.handleRequestAgentSwitch(id)}
        onNavigateTab={(tab) => c.setCurrentTab(tab)}
        onSaveConfig={(restart) => void c.handleSaveConfig(restart)}
        onSaveCheckpoint={c.handleSaveLastKnownGoodCheckpoint}
        onRestoreSnapshot={(restoredConfig, label) => {
          c.updateAgentConfigWithHistory(c.selectedAgentId, restoredConfig);
          c.addToast(
            'info',
            'Snapshot Loaded into Editor',
            `Loaded "${label}" for ${c.currentAgent?.name || c.selectedAgentId}. Review and press Save (Ctrl/Cmd+S) to apply.`
          );
        }}
        onImportConfigs={(mergedAgents, bundle) => {
          const importedIds = Object.keys(mergedAgents) as AgentId[];
          if (importedIds.length === 0) return;
          importedIds.forEach((id) => {
            const merged = mergedAgents[id];
            if (merged) c.updateAgentConfigWithHistory(id, merged);
          });
          c.addToast(
            'success',
            'Backup imported into editor',
            `Loaded ${importedIds.length} agent config(s) from ${new Date(bundle.exportedAt).toLocaleDateString()}. Existing secrets were preserved; review and save to apply.`
          );
        }}
        onBindContainer={c.handleBindContainer}
        onUnbindContainer={c.handleUnbindContainer}
        onStartAgent={c.handleStartAgent}
        operatorSession={c.operatorSession}
        tenants={c.tenants}
        onSwitchTenant={(tid) => void c.switchTenant(tid)}
        onLogout={() => void c.logoutOperator()}
        onAddToast={c.addToast}
        toasts={c.toasts}
        onDismissToast={c.removeToast}
      />
    </div>
  );
}
