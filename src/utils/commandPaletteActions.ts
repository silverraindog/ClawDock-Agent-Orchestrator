import type { AgentId, AgentInfo } from '../types';
import type { MainTab } from '../config/navigation';
import type { CommandPaletteAction } from '../components/CommandPaletteModal';
import type { OperatorSessionInfo, TenantWorkspace } from '../hooks/useOperatorSession';

export interface CommandPaletteExtraActionsParams {
  currentAgent?: AgentInfo;
  selectedAgentId: AgentId;
  isDark: boolean;
  isCompact: boolean;
  menuLayout: 'stacked' | 'docked_bottom';
  operatorSession: OperatorSessionInfo | null;
  tenants: TenantWorkspace[];
  onSaveConfig: () => void;
  onOpenSnapshotHistory: () => void;
  onOpenConfigBundle: () => void;
  onOpenShortcuts: () => void;
  onNavigateTab: (tab: MainTab) => void;
  onDownloadSupportBundle: () => void;
  onDetectAllAgents: () => void;
  onToggleTheme: () => void;
  onToggleCompactMode: () => void;
  onToggleMenuLayout: () => void;
  onOpenProfile: () => void;
  onSwitchTenant: (tenantId: string) => void;
}

export function buildCommandPaletteExtraActions(
  params: CommandPaletteExtraActionsParams
): CommandPaletteAction[] {
  const {
    currentAgent,
    selectedAgentId,
    isDark,
    isCompact,
    menuLayout,
    operatorSession,
    tenants,
    onSaveConfig,
    onOpenSnapshotHistory,
    onOpenConfigBundle,
    onOpenShortcuts,
    onNavigateTab,
    onDownloadSupportBundle,
    onDetectAllAgents,
    onToggleTheme,
    onToggleCompactMode,
    onToggleMenuLayout,
    onOpenProfile,
    onSwitchTenant,
  } = params;

  return [
    {
      id: 'action-save-active-config',
      label: `Save ${currentAgent?.name || 'Agent'} Configuration`,
      subtitle: 'Run pre-flight checks and review diff (Ctrl/Cmd+S)',
      group: 'Actions',
      keywords: 'save apply commit shortcut diff',
      onSelect: onSaveConfig,
    },
    {
      id: 'action-snapshot-history',
      label: 'Open Snapshot History',
      subtitle: `Browse & diff saved snapshots for ${currentAgent?.name || selectedAgentId}`,
      group: 'Actions',
      keywords: 'history rollback snapshot restore diff',
      onSelect: onOpenSnapshotHistory,
    },
    {
      id: 'action-config-backup',
      label: 'Export / Import Config Backup',
      subtitle: 'Secret-redacted JSON bundle for all agents (Ctrl/Cmd+Shift+B)',
      group: 'Actions',
      keywords: 'backup export import json bundle redact',
      onSelect: onOpenConfigBundle,
    },
    {
      id: 'action-keyboard-shortcuts',
      label: 'Keyboard Shortcuts',
      subtitle: 'View quick agent switching and editing shortcuts (?)',
      group: 'Actions',
      keywords: 'shortcuts keyboard hotkeys help',
      onSelect: onOpenShortcuts,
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
      onSelect: onDownloadSupportBundle,
    },
    {
      id: 'action-refresh-fleet',
      label: 'Refresh Agent Detection',
      subtitle: 'Re-probe all four containers',
      group: 'Actions',
      keywords: 'detect status docker fleet',
      onSelect: onDetectAllAgents,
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
      onSelect: onToggleCompactMode,
    },
    {
      id: 'action-toggle-menu-layout',
      label: 'Toggle Menu Layout',
      subtitle: menuLayout === 'stacked' ? 'Dock bottom menu' : 'Stack menus at top',
      group: 'Actions',
      keywords: 'dock stack layout menu',
      onSelect: onToggleMenuLayout,
    },
    {
      id: 'action-operator-profile',
      label: 'Operator Profile & Active Sessions',
      subtitle: 'Rotate password, inspect sessions, and switch workspace',
      group: 'Actions',
      keywords: 'profile account password session security logout',
      onSelect: onOpenProfile,
    },
    {
      id: 'action-open-operations',
      label: 'Open Operations & Playbooks',
      subtitle: 'Anomaly detection, auto-remediation playbooks, webhooks, metrics',
      group: 'Navigation',
      keywords: 'operations anomalies playbooks webhooks federation metrics',
      onSelect: () => onNavigateTab('operations'),
    },
    {
      id: 'action-open-security-vault',
      label: 'Open Security Vault & Compliance',
      subtitle: 'Encrypted secrets, RBAC accounts, backups, compliance reports',
      group: 'Navigation',
      keywords: 'security vault secrets rbac backups compliance audit',
      onSelect: () => onNavigateTab('security'),
    },
    {
      id: 'action-open-pipelines',
      label: 'Open MCP Agent Pipelines',
      subtitle: 'Build and execute multi-step agent pipelines',
      group: 'Navigation',
      keywords: 'pipelines mcp automation workflow builder',
      onSelect: () => onNavigateTab('pipelines'),
    },
    ...(operatorSession
      ? (operatorSession.tenantIds.length > 0 ? operatorSession.tenantIds : ['default']).map((tid) => ({
          id: `action-switch-tenant-${tid}`,
          label: `Switch Workspace: ${tenants.find((t) => t.id === tid)?.name || tid}`,
          subtitle:
            tid === operatorSession.activeTenantId
              ? 'Currently active workspace'
              : `Switch active tenant to ${tid}`,
          group: 'Actions' as const,
          keywords: `workspace tenant switch ${tid}`,
          onSelect: () => onSwitchTenant(tid),
        }))
      : []),
  ];
}
