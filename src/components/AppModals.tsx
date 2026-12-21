import React, { Suspense, lazy } from 'react';
import type { AgentId, AgentInfo, LastKnownGoodConfigSnapshot } from '../types';
import { SaveConfirmationState } from './AuthorizeContainerModal';

const ConfigBundleModal = lazy(() => import('./ConfigBundleModal').then(m => ({ default: m.ConfigBundleModal })));
const KeyboardShortcutsModal = lazy(() => import('./KeyboardShortcutsModal').then(m => ({ default: m.KeyboardShortcutsModal })));
const RestartConfirmModal = lazy(() => import('./RestartConfirmModal').then(m => ({ default: m.RestartConfirmModal })));
const ConfigSnapshotHistoryModal = lazy(() => import('./ConfigSnapshotHistoryModal').then(m => ({ default: m.ConfigSnapshotHistoryModal })));
const AuthorizeContainerModal = lazy(() => import('./AuthorizeContainerModal').then(m => ({ default: m.AuthorizeContainerModal })));
const PreSaveValidationModal = lazy(() => import('./config/PreSaveValidationModal').then(m => ({ default: m.PreSaveValidationModal })));
const ContainerDiscoveryModal = lazy(() => import('./ContainerDiscoveryModal').then(m => ({ default: m.ContainerDiscoveryModal })));
const UnsavedChangesModal = lazy(() => import('./UnsavedChangesModal').then(m => ({ default: m.UnsavedChangesModal })));
const CommandPaletteModal = lazy(() => import('./CommandPaletteModal').then(m => ({ default: m.CommandPaletteModal })));
const BulkUpdateSummaryModal = lazy(() => import('./BulkUpdateSummaryModal').then(m => ({ default: m.BulkUpdateSummaryModal })));

export interface AppModalsProps {
  isCommandPaletteOpen: boolean;
  onCloseCommandPalette: () => void;
  isSnapshotHistoryOpen: boolean;
  onCloseSnapshotHistory: () => void;
  isConfigBundleOpen: boolean;
  onCloseConfigBundle: () => void;
  isShortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  isDiscoveryOpen: boolean;
  onCloseDiscovery: () => void;
  isBulkUpdateSummaryOpen: boolean;
  onCloseBulkUpdateSummary: () => void;
  saveConfirmationState: SaveConfirmationState | null;
  onCloseSaveConfirmation: () => void;
  onToggleWebhookNotifications: (enabled: boolean) => void;
  onSaveFileOnly: () => void;
  onAuthorizeAndExecute: () => void;
  restartConfirmationState: {
    isOpen: boolean;
    agentId: AgentId;
    agentName: string;
    containerName: string;
    command: string;
  } | null;
  onCancelRestart: () => void;
  onConfirmRestart: () => void;
  pendingAgentSwitch: { targetAgentId: AgentId; targetTab?: any } | null;
  onCancelAgentSwitch: () => void;
  onKeepDraftAndSwitch: () => void;
  onDiscardAndSwitch: () => void;
  onSaveAndSwitch: () => void;
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  currentAgent: AgentInfo;
  currentConfig: any;
  lastKnownGoodConfigs: Record<AgentId, LastKnownGoodConfigSnapshot>;
  configs: any;
  presets: any[];
  lastBulkUpdate: any;
  onSelectAgent: (id: AgentId) => void;
  onNavigateTab: (tab: any) => void;
  onSaveConfig: (restart: boolean) => void;
  onDownloadSupportBundle: () => Promise<void>;
  onDetectAll: () => Promise<void>;
  onToggleTheme: () => void;
  onToggleDensity: () => void;
  onToggleMenuLayout: () => void;
  isDark: boolean;
  isCompact: boolean;
  menuLayout: string;
  onRestoreSnapshot: (cfg: any, label: string) => void;
  onImportConfigs: (merged: any, bundle: any) => void;
  onBindContainer: (agentId: AgentId, container: any) => Promise<void>;
  onUnbindContainer: (agentId: AgentId) => Promise<void>;
  onStartAgent: (agentId: AgentId) => Promise<void>;
}

export const AppModals: React.FC<AppModalsProps> = ({
  isCommandPaletteOpen,
  onCloseCommandPalette,
  isSnapshotHistoryOpen,
  onCloseSnapshotHistory,
  isConfigBundleOpen,
  onCloseConfigBundle,
  isShortcutsOpen,
  onCloseShortcuts,
  isDiscoveryOpen,
  onCloseDiscovery,
  isBulkUpdateSummaryOpen,
  onCloseBulkUpdateSummary,
  saveConfirmationState,
  onCloseSaveConfirmation,
  onToggleWebhookNotifications,
  onSaveFileOnly,
  onAuthorizeAndExecute,
  restartConfirmationState,
  onCancelRestart,
  onConfirmRestart,
  pendingAgentSwitch,
  onCancelAgentSwitch,
  onKeepDraftAndSwitch,
  onDiscardAndSwitch,
  onSaveAndSwitch,
  agents,
  selectedAgentId,
  currentAgent,
  currentConfig,
  lastKnownGoodConfigs,
  configs,
  presets,
  lastBulkUpdate,
  onSelectAgent,
  onNavigateTab,
  onSaveConfig,
  onDownloadSupportBundle,
  onDetectAll,
  onToggleTheme,
  onToggleDensity,
  onToggleMenuLayout,
  isDark,
  isCompact,
  menuLayout,
  onRestoreSnapshot,
  onImportConfigs,
  onBindContainer,
  onUnbindContainer,
  onStartAgent,
}) => {
  return (
    <Suspense fallback={null}>
      <ContainerDiscoveryModal
        isOpen={isDiscoveryOpen}
        onClose={onCloseDiscovery}
        agents={agents}
        onBindContainer={onBindContainer}
        onUnbindContainer={onUnbindContainer}
        onStartAgent={onStartAgent}
      />

      {saveConfirmationState?.isOpen && (
        <AuthorizeContainerModal
          state={saveConfirmationState}
          onClose={onCloseSaveConfirmation}
          onToggleWebhookNotifications={onToggleWebhookNotifications}
          onSaveFileOnly={onSaveFileOnly}
          onAuthorizeAndExecute={onAuthorizeAndExecute}
          onOpenHistory={onCloseSnapshotHistory}
        />
      )}

      <ConfigSnapshotHistoryModal
        isOpen={isSnapshotHistoryOpen}
        agentId={selectedAgentId}
        agentName={currentAgent?.name || selectedAgentId}
        currentConfig={currentConfig}
        lastKnownGood={lastKnownGoodConfigs[selectedAgentId] || null}
        onClose={onCloseSnapshotHistory}
        onRestoreSnapshot={onRestoreSnapshot}
      />

      <UnsavedChangesModal
        isOpen={Boolean(pendingAgentSwitch)}
        currentAgentName={currentAgent?.name || selectedAgentId}
        targetAgentName={
          agents.find((ag) => ag.id === pendingAgentSwitch?.targetAgentId)?.name ||
          pendingAgentSwitch?.targetAgentId ||
          ''
        }
        changedEntries={[]}
        onCancel={onCancelAgentSwitch}
        onKeepDraftAndSwitch={onKeepDraftAndSwitch}
        onDiscardAndSwitch={onDiscardAndSwitch}
        onSaveAndSwitch={onSaveAndSwitch}
      />

      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={onCloseCommandPalette}
        agents={agents}
        selectedAgentId={selectedAgentId}
        onSelectAgent={onSelectAgent}
        onNavigateTab={onNavigateTab}
        extraActions={[
          {
            id: 'action-save-active-config',
            label: `Save ${currentAgent?.name || 'Agent'} Configuration`,
            subtitle: 'Run pre-flight checks and review diff (Ctrl/Cmd+S)',
            group: 'Actions',
            keywords: 'save apply commit shortcut diff',
            onSelect: () => onSaveConfig(true),
          },
          {
            id: 'action-snapshot-history',
            label: 'Open Snapshot History',
            subtitle: `Browse & diff saved snapshots for ${currentAgent?.name || selectedAgentId}`,
            group: 'Actions',
            keywords: 'history rollback snapshot restore diff',
            onSelect: onCloseSnapshotHistory,
          },
          {
            id: 'action-config-backup',
            label: 'Export / Import Config Backup',
            subtitle: 'Secret-redacted JSON bundle for all agents (Ctrl/Cmd+Shift+B)',
            group: 'Actions',
            keywords: 'backup export import json bundle redact',
            onSelect: onCloseConfigBundle,
          },
          {
            id: 'action-keyboard-shortcuts',
            label: 'Keyboard Shortcuts',
            subtitle: 'View quick agent switching and editing shortcuts (?)',
            group: 'Actions',
            keywords: 'shortcuts keyboard hotkeys help',
            onSelect: onCloseShortcuts,
          },
          {
            id: 'action-open-fleet-matrix',
            label: 'Open Fleet Matrix',
            subtitle: 'Compare health, pre-flight status, and unsaved drift across all agents',
            group: 'Actions',
            keywords: 'fleet matrix health drift bulk overview',
            onSelect: () => onNavigateTab('fleet'),
          },
          {
            id: 'action-download-support-bundle',
            label: 'Download Support Bundle',
            subtitle: 'Redacted diagnostic JSON bundle with configs, drift, and logs',
            group: 'Actions',
            keywords: 'diagnostic support bundle export logs redact',
            onSelect: () => void onDownloadSupportBundle(),
          },
          {
            id: 'action-refresh-fleet',
            label: 'Refresh Agent Detection',
            subtitle: 'Re-probe all four containers',
            group: 'Actions',
            keywords: 'detect status docker fleet',
            onSelect: () => void onDetectAll(),
          },
          {
            id: 'action-toggle-theme',
            label: 'Toggle Theme',
            subtitle: isDark ? 'Switch to light theme' : 'Switch to dark theme',
            group: 'Actions',
            keywords: 'theme dark light appearance color mode',
            onSelect: onToggleTheme,
          },
          {
            id: 'action-toggle-compact-mode',
            label: 'Toggle Compact Mode',
            subtitle: isCompact ? 'Switch to comfortable density' : 'Switch to compact spacing',
            group: 'Actions',
            keywords: 'compact density spacing mode layout',
            onSelect: onToggleDensity,
          },
          {
            id: 'action-toggle-menu-layout',
            label: 'Toggle Menu Layout',
            subtitle: menuLayout === 'stacked' ? 'Dock bottom menu' : 'Stack menus at top',
            group: 'Actions',
            keywords: 'dock stack layout menu',
            onSelect: onToggleMenuLayout,
          },
        ]}
      />

      {isBulkUpdateSummaryOpen && (
        <BulkUpdateSummaryModal
          isOpen={isBulkUpdateSummaryOpen}
          onClose={onCloseBulkUpdateSummary}
          updates={lastBulkUpdate}
        />
      )}

      <RestartConfirmModal
        state={restartConfirmationState}
        onCancel={onCancelRestart}
        onConfirm={onConfirmRestart}
      />

      <ConfigBundleModal
        isOpen={isConfigBundleOpen}
        onClose={onCloseConfigBundle}
        configs={configs}
        presets={presets}
        onImportConfigs={onImportConfigs}
      />

      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={onCloseShortcuts} />
    </Suspense>
  );
};

export default AppModals;
