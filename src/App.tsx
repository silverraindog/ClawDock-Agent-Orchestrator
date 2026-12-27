import React from 'react';
import {
  PanelBottom,
  PanelTop,
  History,
  FileJson,
  Keyboard,
  Sun,
  Moon,
  Rows3,
  Rows4,
} from 'lucide-react';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from './data/defaults';
import { saveLocalPersistence } from './utils/apiBridge';
import type { AgentId } from './types';
import { Navbar } from './components/Navbar';
import { AppTabContent } from './components/AppTabContent';
import { AppModals } from './components/AppModals';
import { MainTab, isNavItemActive } from './config/navigation';
import { AppSidebar } from './components/AppSidebar';
import { SimulationModeBanner } from './components/SimulationModeBanner';
import { GlobalAlertsPopover } from './components/navigation/GlobalAlertsPopover';
import { useClawDockController } from './hooks/useClawDockController';

function handleTabListKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  items: Array<{ id: string }>,
  currentId: MainTab,
  onSelect: (tab: MainTab) => void,
  idPrefix: string
) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
  e.preventDefault();
  const idx = Math.max(0, items.findIndex((t) => isNavItemActive(currentId, t.id)));
  let nextIdx = idx;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = items.length - 1;
  const target = items[nextIdx];
  if (target) {
    onSelect(target.id as MainTab);
    document.getElementById(`${idPrefix}${target.id}`)?.focus();
  }
}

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

        {/* Navigation Bar: Top Menu & Bottom Menu (Zero Horizontal Scrolling) */}
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white/75 dark:bg-slate-900/40 px-3 sm:px-6 lg:px-8 py-2 flex flex-col gap-1.5 transition-all">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div
              role="tablist"
              aria-label="Primary Workspace Navigation"
              className="flex items-center gap-1.5 flex-wrap"
              onKeyDown={(e) => handleTabListKeyDown(e, c.topNavItems, c.currentTab, c.setCurrentTab, 'main-tab-')}
            >
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 select-none mr-0.5 shrink-0">
                Top Menu
              </span>
              {c.topNavItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = isNavItemActive(c.currentTab, tab.id);
                return (
                  <button
                    key={tab.id}
                    id={`main-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls="clawdock-tabpanel"
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => c.setCurrentTab(tab.id as MainTab)}
                    className={`tab-btn-transition flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <span
                        className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                          isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Quick Agent Info & Docking Switch */}
            <div className="flex items-center gap-2 sm:gap-3 shrink-0 text-xs text-slate-600 dark:text-slate-400">
              {c.dirtyAgentIds.length > 0 && (
                <button
                  type="button"
                  data-testid="unsaved-changes-indicator"
                  onClick={() => {
                    if (c.isCurrentAgentDirty) {
                      void c.handleSaveConfig(true);
                    } else if (c.dirtyAgentIds[0]) {
                      c.handleRequestAgentSwitch(c.dirtyAgentIds[0], 'config');
                    }
                  }}
                  title={
                    c.isCurrentAgentDirty
                      ? `${c.currentDirtyEntries.length} unsaved change(s) on ${c.currentAgent?.name || c.selectedAgentId} — click to save (Ctrl/Cmd+S)`
                      : `Unsaved draft edits on ${c.dirtyAgentIds.join(', ')}`
                  }
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 border border-amber-500/35 transition-colors cursor-pointer"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                  <span>
                    {c.isCurrentAgentDirty
                      ? `Unsaved (${c.currentDirtyEntries.length})`
                      : `${c.dirtyAgentIds.length} Draft${c.dirtyAgentIds.length === 1 ? '' : 's'}`}
                  </span>
                  {c.isCurrentAgentDirty && (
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
                onClick={() => c.setIsSnapshotHistoryOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={`Browse snapshot history for ${c.currentAgent?.name || c.selectedAgentId}`}
              >
                <History className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span className="hidden sm:inline">History</span>
              </button>
              <button
                type="button"
                id="open-command-palette-btn"
                data-testid="open-command-palette-btn"
                onClick={() => c.setIsCommandPaletteOpen(true)}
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
                onClick={() => c.setIsConfigBundleOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title="Export or import secret-redacted JSON configuration backup (Ctrl/Cmd+Shift+B)"
              >
                <FileJson className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="hidden sm:inline">Backup</span>
              </button>
              <button
                type="button"
                data-testid="open-shortcuts-btn"
                onClick={() => c.setIsShortcutsOpen(true)}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title="Keyboard Shortcuts (?)"
                aria-label="Open keyboard shortcuts overlay"
              >
                <Keyboard className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              </button>
              <button
                type="button"
                data-testid="toggle-theme-btn"
                onClick={c.toggleTheme}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={c.isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-label={c.isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-pressed={!c.isDark}
                data-theme={c.theme}
              >
                {c.isDark ? (
                  <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                )}
              </button>
              <button
                type="button"
                data-testid="toggle-density-btn"
                onClick={c.toggleDensity}
                className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
                title={c.isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
                aria-label={c.isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
                aria-pressed={c.isCompact}
                data-density={c.density}
              >
                {c.isCompact ? (
                  <Rows4 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                ) : (
                  <Rows3 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                )}
              </button>
              <button
                type="button"
                onClick={c.handleToggleMenuLayout}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors"
                title={c.menuLayout === 'stacked' ? 'Dock Bottom Menu to screen footer' : 'Stack both menus at top'}
              >
                {c.menuLayout === 'stacked' ? (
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
                <span>Agent: <strong className="text-slate-900 dark:text-white">{c.currentAgent?.name || 'Agent'}</strong></span>
                <span className="text-slate-600">•</span>
                <span>Port: <strong className="text-indigo-600 dark:text-indigo-400 font-mono">{c.currentAgent?.defaultPort || 8080}</strong></span>
              </div>
            </div>
          </div>

          {c.menuLayout === 'stacked' && (
            <div className="animate-subtab-panel-enter flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
              <div
                role="tablist"
                aria-label="System Engine and Diagnostics Navigation"
                className="flex items-center gap-1.5 flex-wrap"
                onKeyDown={(e) => handleTabListKeyDown(e, c.bottomNavItems, c.currentTab, c.setCurrentTab, 'main-tab-')}
              >
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700/60 select-none mr-0.5 shrink-0">
                  Bottom Menu
                </span>
                {c.bottomNavItems.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = isNavItemActive(c.currentTab, tab.id);
                  return (
                    <button
                      key={tab.id}
                      id={`main-tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-controls="clawdock-tabpanel"
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => c.setCurrentTab(tab.id as MainTab)}
                      className={`tab-btn-transition flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                        isActive
                          ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                      <span>{tab.label}</span>
                      {tab.badge !== undefined && tab.badge > 0 && (
                        <span
                          className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                            isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="hidden lg:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Daemon: <span className="font-mono text-slate-700 dark:text-slate-300">{c.dockerInfo.daemonVersion.split(' ')[0]}</span>
                </span>
                <span className="text-slate-600">•</span>
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Containers: <span className="font-mono text-emerald-600 dark:text-emerald-400">{c.dockerInfo.runningContainers}/{c.dockerInfo.totalContainers}</span>
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Viewport container */}
        <main
          id="clawdock-tabpanel"
          role="tabpanel"
          aria-labelledby={`main-tab-${c.currentTab}`}
          className={`clawdock-main-viewport flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto ${c.menuLayout === 'docked_bottom' ? 'pb-24' : ''}`}
        >
          <AppTabContent
            currentTab={c.currentTab}
            currentTabLabel={c.navItems.find((item) => isNavItemActive(c.currentTab, item.id))?.label || c.currentTab}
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

        {/* Docked Bottom Menu */}
        {c.menuLayout === 'docked_bottom' && (
          <aside className="animate-dock-enter fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-3 sm:px-6 lg:px-8 py-2 flex items-center justify-between shadow-2xl flex-wrap gap-2">
            <div
              role="tablist"
              aria-label="Docked System Navigation"
              className="flex items-center gap-1.5 flex-wrap"
              onKeyDown={(e) => handleTabListKeyDown(e, c.bottomNavItems, c.currentTab, c.setCurrentTab, 'dock-tab-')}
            >
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700/60 select-none mr-0.5 shrink-0">
                Bottom Menu
              </span>
              {c.bottomNavItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = isNavItemActive(c.currentTab, tab.id);
                return (
                  <button
                    key={tab.id}
                    id={`dock-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls="clawdock-tabpanel"
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => c.setCurrentTab(tab.id as MainTab)}
                    className={`tab-btn-transition flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <span
                        className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                          isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={c.handleToggleMenuLayout}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors shrink-0"
              title="Return to stacked layout at top"
            >
              <PanelTop className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span className="hidden sm:inline">Stack Menus at Top</span>
            </button>
          </aside>
        )}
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
