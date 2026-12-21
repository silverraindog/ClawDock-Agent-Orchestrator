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

export function isNavItemActive(currentTab: MainTab, navItemId: string): boolean {
  return resolvePrimaryNavTab(currentTab) === navItemId;
}
