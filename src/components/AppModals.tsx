import React, { Suspense } from 'react';
import type {
  AgentFullConfig,
  AgentId,
  AgentInfo,
  DiscoveredContainer,
  LastKnownGoodConfigSnapshot,
  ModelPresetSnapshot,
  SystemUpdateItem,
} from '../types';
import type { MainTab } from '../config/navigation';
import type { ConfigDiffEntry } from '../utils/configDiff';
import type { ClawDockConfigBundle } from '../utils/configBundle';
import type { RestartConfirmationState } from '../hooks/useContainerLifecycle';
import type { OperatorSessionInfo, TenantWorkspace } from '../hooks/useOperatorSession';
import type { ToastKind } from '../hooks/useToastQueue';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import type { SaveConfirmationState } from './AuthorizeContainerModal';
import type { CommandPaletteAction } from './CommandPaletteModal';
import { TabErrorBoundary } from './TabErrorBoundary';
import type { ToastMessage } from './Toast';
import ToastContainer from './Toast';

const ConfigBundleModal = lazyWithRetry(() =>
  import('./ConfigBundleModal').then((m) => ({ default: m.ConfigBundleModal }))
);
const KeyboardShortcutsModal = lazyWithRetry(() =>
  import('./KeyboardShortcutsModal').then((m) => ({ default: m.KeyboardShortcutsModal }))
);
const RestartConfirmModal = lazyWithRetry(() =>
  import('./RestartConfirmModal').then((m) => ({ default: m.RestartConfirmModal }))
);
const ConfigSnapshotHistoryModal = lazyWithRetry(() =>
  import('./ConfigSnapshotHistoryModal').then((m) => ({ default: m.ConfigSnapshotHistoryModal }))
);
const AuthorizeContainerModal = lazyWithRetry(() =>
  import('./AuthorizeContainerModal').then((m) => ({ default: m.AuthorizeContainerModal }))
);
const PreSaveValidationModal = lazyWithRetry(() =>
  import('./config/PreSaveValidationModal').then((m) => ({ default: m.PreSaveValidationModal }))
);
const ContainerDiscoveryModal = lazyWithRetry(() =>
  import('./ContainerDiscoveryModal').then((m) => ({ default: m.ContainerDiscoveryModal }))
);
const UnsavedChangesModal = lazyWithRetry(() =>
  import('./UnsavedChangesModal').then((m) => ({ default: m.UnsavedChangesModal }))
);
const CommandPaletteModal = lazyWithRetry(() =>
  import('./CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal }))
);
const BulkUpdateSummaryModal = lazyWithRetry(() =>
  import('./BulkUpdateSummaryModal').then((m) => ({ default: m.BulkUpdateSummaryModal }))
);
const OperatorProfileModal = lazyWithRetry(() =>
  import('./auth/OperatorProfileModal').then((m) => ({ default: m.OperatorProfileModal }))
);
const HostSetupWizardModal = lazyWithRetry(() =>
  import('./onboarding/HostSetupWizardModal').then((m) => ({ default: m.HostSetupWizardModal }))
);

export interface AppModalsProps {
  isCommandPaletteOpen: boolean;
  onCloseCommandPalette: () => void;
  isSnapshotHistoryOpen: boolean;
  onOpenSnapshotHistory: () => void;
  onCloseSnapshotHistory: () => void;
  isPreSaveModalOpen: boolean;
  onClosePreSaveModal: () => void;
  isConfigBundleOpen: boolean;
  onCloseConfigBundle: () => void;
  isShortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  isDiscoveryOpen: boolean;
  onCloseDiscovery: () => void;
  isBulkUpdateSummaryOpen: boolean;
  onCloseBulkUpdateSummary: () => void;
  isProfileOpen: boolean;
  onCloseProfile: () => void;
  isSetupWizardOpen?: boolean;
  onCloseSetupWizard?: () => void;
  onRefreshDetect?: () => void;
  saveConfirmationState: SaveConfirmationState | null;
  onCloseSaveConfirmation: () => void;
  onToggleWebhookNotifications: (enabled: boolean) => void;
  onSaveFileOnly: () => void;
  onAuthorizeAndExecute: () => void;
  onRollbackSaveConfig?: () => void;
  restartConfirmationState: RestartConfirmationState | null;
  onCancelRestart: () => void;
  onConfirmRestart: () => void;
  pendingAgentSwitch: { targetAgentId: AgentId; targetTab?: MainTab } | null;
  changedEntries: ConfigDiffEntry[];
  onCancelAgentSwitch: () => void;
  onKeepDraftAndSwitch: () => void;
  onDiscardAndSwitch: () => void;
  onSaveAndSwitch: () => void;
  agents: AgentInfo[];
  commandPaletteAgents: AgentInfo[];
  selectedAgentId: AgentId;
  currentAgent: AgentInfo;
  currentConfig: AgentFullConfig;
  lastKnownGoodConfigs: Record<AgentId, LastKnownGoodConfigSnapshot>;
  configs: Record<AgentId, AgentFullConfig>;
  presets: ModelPresetSnapshot[];
  lastBulkUpdate: SystemUpdateItem[];
  commandPaletteExtraActions: CommandPaletteAction[];
  onSelectAgent: (id: AgentId) => void;
  onNavigateTab: (tab: MainTab) => void;
  onSaveConfig: (restart: boolean) => void;
  onSaveCheckpoint?: (agentId: AgentId, label: string) => void;
  onRestoreSnapshot: (cfg: AgentFullConfig, label: string) => void;
  onImportConfigs: (
    mergedAgents: Partial<Record<AgentId, AgentFullConfig>>,
    bundle: ClawDockConfigBundle
  ) => void;
  onBindContainer: (agentId: AgentId, container: DiscoveredContainer) => Promise<void>;
  onUnbindContainer: (agentId: AgentId) => Promise<void>;
  onStartAgent: (agentId: AgentId) => Promise<void>;
  operatorSession: OperatorSessionInfo | null;
  tenants: TenantWorkspace[];
  onSwitchTenant: (tenantId: string) => void;
  onLogout: () => void;
  onAddToast: (type: ToastKind, title: string, description?: string) => void;
  toasts: ToastMessage[];
  onDismissToast: (id: string) => void;
}

export const AppModals: React.FC<AppModalsProps> = ({
  isCommandPaletteOpen,
  onCloseCommandPalette,
  isSnapshotHistoryOpen,
  onOpenSnapshotHistory,
  onCloseSnapshotHistory,
  isPreSaveModalOpen,
  onClosePreSaveModal,
  isConfigBundleOpen,
  onCloseConfigBundle,
  isShortcutsOpen,
  onCloseShortcuts,
  isDiscoveryOpen,
  onCloseDiscovery,
  isBulkUpdateSummaryOpen,
  onCloseBulkUpdateSummary,
  isProfileOpen,
  onCloseProfile,
  isSetupWizardOpen = false,
  onCloseSetupWizard,
  onRefreshDetect,
  saveConfirmationState,
  onCloseSaveConfirmation,
  onToggleWebhookNotifications,
  onSaveFileOnly,
  onAuthorizeAndExecute,
  onRollbackSaveConfig,
  restartConfirmationState,
  onCancelRestart,
  onConfirmRestart,
  pendingAgentSwitch,
  changedEntries,
  onCancelAgentSwitch,
  onKeepDraftAndSwitch,
  onDiscardAndSwitch,
  onSaveAndSwitch,
  agents,
  commandPaletteAgents,
  selectedAgentId,
  currentAgent,
  currentConfig,
  lastKnownGoodConfigs,
  configs,
  presets,
  lastBulkUpdate,
  commandPaletteExtraActions,
  onSelectAgent,
  onNavigateTab,
  onSaveConfig,
  onSaveCheckpoint,
  onRestoreSnapshot,
  onImportConfigs,
  onBindContainer,
  onUnbindContainer,
  onStartAgent,
  operatorSession,
  tenants,
  onSwitchTenant,
  onLogout,
  onAddToast,
  toasts,
  onDismissToast,
}) => {
  const openModalKey = [
    isDiscoveryOpen && 'discovery',
    saveConfirmationState?.isOpen && 'auth',
    isSnapshotHistoryOpen && 'history',
    isPreSaveModalOpen && 'presave',
    pendingAgentSwitch && 'unsaved',
    isCommandPaletteOpen && 'palette',
    isBulkUpdateSummaryOpen && 'bulk',
    restartConfirmationState?.isOpen && 'restart',
    isConfigBundleOpen && 'bundle',
    isShortcutsOpen && 'shortcuts',
    isProfileOpen && 'profile',
    isSetupWizardOpen && 'setup-wizard',
  ]
    .filter(Boolean)
    .join(',');

  return (
    <>
      {openModalKey && (
        <TabErrorBoundary tabLabel="dialog" resetKey={openModalKey}>
          <Suspense fallback={null}>
            {isDiscoveryOpen && (
              <ContainerDiscoveryModal
                isOpen={isDiscoveryOpen}
                onClose={onCloseDiscovery}
                agents={agents}
                onBindContainer={onBindContainer}
                onUnbindContainer={onUnbindContainer}
                onStartAgent={onStartAgent}
              />
            )}

            {saveConfirmationState?.isOpen && (
              <AuthorizeContainerModal
                state={saveConfirmationState}
                onClose={onCloseSaveConfirmation}
                onToggleWebhookNotifications={onToggleWebhookNotifications}
                onSaveFileOnly={onSaveFileOnly}
                onAuthorizeAndExecute={onAuthorizeAndExecute}
                onRollbackConfig={onRollbackSaveConfig}
                onOpenHistory={() => {
                  onCloseSaveConfirmation();
                  onOpenSnapshotHistory();
                }}
              />
            )}

            {isSnapshotHistoryOpen && (
              <ConfigSnapshotHistoryModal
                isOpen={isSnapshotHistoryOpen}
                agentId={selectedAgentId}
                agentName={currentAgent?.name || selectedAgentId}
                currentConfig={currentConfig}
                lastKnownGood={lastKnownGoodConfigs[selectedAgentId] || null}
                onClose={onCloseSnapshotHistory}
                onRestoreSnapshot={onRestoreSnapshot}
              />
            )}

            {isPreSaveModalOpen && (
              <PreSaveValidationModal
                isOpen={isPreSaveModalOpen}
                agentId={selectedAgentId}
                agentName={currentAgent?.name || selectedAgentId}
                nextConfig={currentConfig}
                baselineConfig={lastKnownGoodConfigs[selectedAgentId]}
                isContainerRunning={currentAgent.status === 'running'}
                restartContainer={true}
                onClose={onClosePreSaveModal}
                onSave={({ restartContainer, checkpointLabel }) => {
                  if (checkpointLabel && onSaveCheckpoint) {
                    onSaveCheckpoint(selectedAgentId, checkpointLabel);
                  }
                  onSaveConfig(restartContainer);
                }}
              />
            )}

            {pendingAgentSwitch && (
              <UnsavedChangesModal
                isOpen={Boolean(pendingAgentSwitch)}
                currentAgentName={currentAgent?.name || selectedAgentId}
                targetAgentName={
                  commandPaletteAgents.find((ag) => ag.id === pendingAgentSwitch.targetAgentId)?.name ||
                  pendingAgentSwitch.targetAgentId
                }
                changedEntries={changedEntries}
                onCancel={onCancelAgentSwitch}
                onKeepDraftAndSwitch={onKeepDraftAndSwitch}
                onDiscardAndSwitch={onDiscardAndSwitch}
                onSaveAndSwitch={onSaveAndSwitch}
              />
            )}

            {isCommandPaletteOpen && (
              <CommandPaletteModal
                isOpen={isCommandPaletteOpen}
                onClose={onCloseCommandPalette}
                agents={commandPaletteAgents}
                selectedAgentId={selectedAgentId}
                onSelectAgent={onSelectAgent}
                onNavigateTab={onNavigateTab}
                extraActions={commandPaletteExtraActions}
              />
            )}

            {isBulkUpdateSummaryOpen && (
              <BulkUpdateSummaryModal
                isOpen={isBulkUpdateSummaryOpen}
                onClose={onCloseBulkUpdateSummary}
                updates={lastBulkUpdate}
              />
            )}

            {restartConfirmationState?.isOpen && (
              <RestartConfirmModal
                state={restartConfirmationState}
                onCancel={onCancelRestart}
                onConfirm={onConfirmRestart}
              />
            )}

            {isConfigBundleOpen && (
              <ConfigBundleModal
                isOpen={isConfigBundleOpen}
                onClose={onCloseConfigBundle}
                configs={configs}
                presets={presets}
                onImportConfigs={onImportConfigs}
              />
            )}

            {isShortcutsOpen && (
              <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={onCloseShortcuts} />
            )}

            {isProfileOpen && (
              <OperatorProfileModal
                isOpen={isProfileOpen}
                onClose={onCloseProfile}
                session={operatorSession}
                tenants={tenants}
                onSwitchTenant={onSwitchTenant}
                onLogout={onLogout}
                onAddToast={onAddToast}
              />
            )}

            {isSetupWizardOpen && onCloseSetupWizard && (
              <HostSetupWizardModal
                isOpen={isSetupWizardOpen}
                onClose={onCloseSetupWizard}
                onNavigateTab={onNavigateTab}
                onRefreshDetect={onRefreshDetect}
                onAddToast={onAddToast}
              />
            )}
          </Suspense>
        </TabErrorBoundary>
      )}

      <ToastContainer toasts={toasts} onDismiss={onDismissToast} />
    </>
  );
};

export default AppModals;
