export type MainTab =
  | 'dashboard'
  | 'fleet'
  | 'gateway'
  | 'config'
  | 'presets'
  | 'everos'
  | 'memory-backend'
  | 'skills'
  | 'agent-skills'
  | 'mcp'
  | 'docker'
  | 'console'
  | 'export'
  | 'updates'
  | 'diagnostics'
  | 'agent-logs'
  | 'docker-paths'
  | 'operations'
  | 'pipelines'
  | 'security';

export type WorkspaceHubId =
  | 'overview'
  | 'agents'
  | 'capabilities'
  | 'memory'
  | 'infrastructure'
  | 'telemetry';

export interface WorkspaceSubTabSpec {
  id: MainTab;
  label: string;
  aliases?: MainTab[];
}

export interface WorkspaceHubSpec {
  hubId: WorkspaceHubId;
  defaultTab: MainTab;
  label: string;
  subTabs: WorkspaceSubTabSpec[];
}

export const WORKSPACE_HUBS: WorkspaceHubSpec[] = [
  {
    hubId: 'overview',
    defaultTab: 'dashboard',
    label: 'Command Center',
    subTabs: [
      { id: 'dashboard', label: 'Overview' },
      { id: 'fleet', label: 'Fleet Matrix' },
      { id: 'operations', label: 'Operations & Alerts' },
    ],
  },
  {
    hubId: 'agents',
    defaultTab: 'config',
    label: 'Agents & Config',
    subTabs: [
      { id: 'config', label: 'Configuration' },
      { id: 'presets', label: 'Model Presets' },
      { id: 'gateway', label: 'Gateway & Channels' },
    ],
  },
  {
    hubId: 'capabilities',
    defaultTab: 'skills',
    label: 'Skills & MCP',
    subTabs: [
      { id: 'skills', label: 'Skills', aliases: ['agent-skills'] },
      { id: 'mcp', label: 'MCP Catalog & Stdio' },
      { id: 'pipelines', label: 'Pipelines' },
    ],
  },
  {
    hubId: 'memory',
    defaultTab: 'memory-backend',
    label: 'Memory Hub',
    subTabs: [
      { id: 'memory-backend', label: 'EverOS Memory', aliases: ['everos'] },
    ],
  },
  {
    hubId: 'infrastructure',
    defaultTab: 'docker',
    label: 'Infrastructure',
    subTabs: [
      { id: 'docker', label: 'Docker & Mounts', aliases: ['docker-paths'] },
      { id: 'updates', label: 'Updates' },
      { id: 'export', label: 'Codebase & Export' },
      { id: 'security', label: 'Vault & RBAC' },
    ],
  },
  {
    hubId: 'telemetry',
    defaultTab: 'console',
    label: 'Logs & Telemetry',
    subTabs: [
      { id: 'console', label: 'Console & Agent Logs', aliases: ['agent-logs'] },
      { id: 'diagnostics', label: 'Diagnostics & Repair' },
    ],
  },
];

/**
 * Maps sub-tabs into their unified navigation entry so deep links continue
 * to highlight the correct parent tab in desktop and mobile navigation.
 */
export function resolvePrimaryNavTab(tab: MainTab): MainTab {
  if (tab === 'everos' || tab === 'memory-backend') {
    return 'memory-backend';
  }
  if (tab === 'agent-skills' || tab === 'skills') {
    return 'skills';
  }
  if (tab === 'agent-logs' || tab === 'console') {
    return 'console';
  }
  if (tab === 'docker-paths' || tab === 'docker') {
    return 'docker';
  }
  return tab;
}

export function resolveWorkspaceHub(tab: MainTab): WorkspaceHubSpec {
  const canonical = resolvePrimaryNavTab(tab);
  for (const hub of WORKSPACE_HUBS) {
    for (const sub of hub.subTabs) {
      if (sub.id === canonical || sub.aliases?.includes(tab)) {
        return hub;
      }
    }
  }
  return WORKSPACE_HUBS[0];
}

export function isSubTabActive(currentTab: MainTab, subTab: WorkspaceSubTabSpec): boolean {
  const canonical = resolvePrimaryNavTab(currentTab);
  return canonical === subTab.id || Boolean(subTab.aliases?.includes(currentTab));
}

export function isNavItemActive(currentTab: MainTab, navItemId: string): boolean {
  if (resolvePrimaryNavTab(currentTab) === navItemId) {
    return true;
  }
  const hub = resolveWorkspaceHub(currentTab);
  return hub.defaultTab === navItemId || hub.hubId === navItemId;
}
