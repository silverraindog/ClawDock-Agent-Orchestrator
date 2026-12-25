import React, { useRef } from 'react';
import { Building2, LogOut, ShieldCheck, X } from 'lucide-react';
import type { OperatorSessionInfo, TenantWorkspace } from '../hooks/useOperatorSession';
import type { AgentId, AgentInfo, DockerSystemInfo } from '../types';
import { useModalEscape } from '../utils/useModalEscape';
import { MainTab, isNavItemActive } from '../config/navigation';
import {
  ContainerHealthBadge,
  ContainerHealthDot,
  formatCompactUptime,
  formatContainerUptime,
  getHealthBadgeClasses,
} from './ContainerHealthDot';

export interface SidebarNavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
}

export interface AppSidebarProps {
  isMobileMenuOpen: boolean;
  onCloseMobileMenu: () => void;
  currentTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  topNavItems: SidebarNavItem[];
  bottomNavItems: SidebarNavItem[];
  agents: AgentInfo[];
  fallbackAgents: AgentInfo[];
  selectedAgentId: AgentId;
  currentAgent: AgentInfo | undefined;
  onSelectAgent: (id: AgentId) => void;
  sidebarTransitionMap: Record<string, boolean>;
  dirtyCountByAgent: Record<string, number>;
  isDetecting: boolean;
  dockerInfo: DockerSystemInfo;
  menuLayout: 'stacked' | 'docked_bottom';
  onToggleMenuLayout: () => void;
  operatorSession?: OperatorSessionInfo | null;
  tenants?: TenantWorkspace[];
  onSwitchTenant?: (tenantId: string) => void;
  onOpenProfile?: () => void;
  onLogout?: () => void;
}

export const AppSidebar: React.FC<AppSidebarProps> = ({
  isMobileMenuOpen,
  onCloseMobileMenu,
  currentTab,
  onSelectTab,
  topNavItems,
  bottomNavItems,
  agents,
  fallbackAgents,
  selectedAgentId,
  currentAgent,
  onSelectAgent,
  sidebarTransitionMap,
  dirtyCountByAgent,
  isDetecting,
  dockerInfo,
  menuLayout,
  onToggleMenuLayout,
  operatorSession,
  tenants = [],
  onSwitchTenant,
  onOpenProfile,
  onLogout,
}) => {
  const mobileDrawerRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isMobileMenuOpen, onCloseMobileMenu, false, mobileDrawerRef);

  const navItems = [...topNavItems, ...bottomNavItems];
  const agentList = agents.length > 0 ? agents : fallbackAgents;
  const activeCount = agents.filter((a) => a.status === 'running').length;
  const totalCount = agents.length || fallbackAgents.length;
  const dockerHealthy = activeCount > 0 || dockerInfo.runningContainers > 0 || dockerInfo.dockerAvailable;

  return (
    <>
      {/* Mobile Slide-out Drawer */}
      {isMobileMenuOpen && (
        <div
          ref={mobileDrawerRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Navigation"
          className="fixed inset-0 z-50 flex md:hidden"
        >
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity"
            onClick={onCloseMobileMenu}
          />
          <div className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col h-full z-10 animate-in slide-in-from-left duration-200">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="text-white"
                  >
                    <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                  </svg>
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">ClawDock Manager</h2>
                  <p className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">Mobile Navigation</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close mobile navigation"
                onClick={onCloseMobileMenu}
                className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 m-3 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-300/60 dark:border-slate-700/60 flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400 font-bold text-xs">
                {currentAgent?.name?.slice(0, 2).toUpperCase() || 'AG'}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {currentAgent?.name || selectedAgentId}
                </div>
                <div className="text-[10px] text-slate-600 dark:text-slate-400 flex items-center gap-1.5 mt-1">
                  <ContainerHealthBadge
                    status={currentAgent?.status || 'stopped'}
                    uptimeSeconds={currentAgent?.uptimeSeconds}
                    transitioning={Boolean(
                      (currentAgent && sidebarTransitionMap[currentAgent.id]) ||
                        currentAgent?.status === 'restarting' ||
                        isDetecting
                    )}
                    label={currentAgent?.status || 'stopped'}
                    statusTestId="mobile-drawer-status-badge"
                    uptimeTestId="mobile-drawer-uptime"
                    className="rounded-full capitalize"
                  />
                  <span>•</span>
                  <span className="tabular-nums">Port {currentAgent?.defaultPort || 8080}</span>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-2 flex flex-col gap-6">
              <div>
                <div className="px-2 py-1 text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1">
                  Workspace &amp; Intelligence
                </div>
                <div className="flex flex-col gap-1">
                  {topNavItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = isNavItemActive(currentTab, item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectTab(item.id as MainTab);
                          onCloseMobileMenu();
                        }}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition-all ${
                          isActive
                            ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                            : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </div>
                        {item.badge !== undefined && item.badge > 0 && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono font-bold ${
                              isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="px-2 py-1 text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1">
                  System Engine &amp; Diagnostics
                </div>
                <div className="flex flex-col gap-1">
                  {bottomNavItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = isNavItemActive(currentTab, item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectTab(item.id as MainTab);
                          onCloseMobileMenu();
                        }}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition-all ${
                          isActive
                            ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                            : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </div>
                        {item.badge !== undefined && item.badge > 0 && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono font-bold ${
                              isActive ? 'bg-white/20 text-slate-900 dark:text-white' : 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {operatorSession && (
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      {operatorSession.displayName || operatorSession.email}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 truncate">{operatorSession.email}</div>
                  </div>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-indigo-600 text-white shrink-0">
                    {operatorSession.role}
                  </span>
                </div>
                {onSwitchTenant && (
                  <div className="flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <select
                      aria-label="Mobile workspace tenant"
                      value={operatorSession.activeTenantId}
                      onChange={(e) => onSwitchTenant(e.target.value)}
                      className="flex-1 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 text-[11px]"
                    >
                      {(operatorSession.tenantIds.length > 0 ? operatorSession.tenantIds : ['default']).map((tid) => {
                        const match = tenants.find((t) => t.id === tid);
                        return (
                          <option key={tid} value={tid}>
                            {match?.name || tid}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  {onOpenProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        onCloseMobileMenu();
                        onOpenProfile();
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[11px] font-medium"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
                      Profile
                    </button>
                  )}
                  {onLogout && (
                    <button
                      type="button"
                      onClick={() => {
                        onCloseMobileMenu();
                        onLogout();
                      }}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] font-semibold"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 bg-white/90 dark:bg-slate-900/80">
              <span className="inline-flex items-center gap-2 px-2 py-0.5 rounded-full border transition-all duration-300 ease-out text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25">
                <ContainerHealthDot
                  status={dockerInfo.runningContainers > 0 || dockerInfo.dockerAvailable ? 'running' : 'stopped'}
                  size="sm"
                />
                <span>
                  {dockerInfo.runningContainers > 0 || dockerInfo.dockerAvailable ? 'Docker Active' : 'Docker Idle'}
                </span>
              </span>
              <button
                type="button"
                onClick={onToggleMenuLayout}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-300 text-[11px] font-medium"
              >
                {menuLayout === 'stacked' ? 'Dock Footer' : 'Stack Top'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sleek Left Sidebar Rail */}
      <aside className="w-16 border-r border-slate-200 dark:border-slate-800 flex flex-col items-center py-5 gap-6 bg-slate-50 dark:bg-slate-950 shrink-0 hidden md:flex">
        <button
          type="button"
          onClick={() => onSelectTab('dashboard')}
          className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shadow-lg shadow-indigo-500/20 cursor-pointer hover:bg-indigo-500 transition-colors"
          title="ClawDock Manager"
          aria-label="Go to Dashboard"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-white"
          >
            <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
          </svg>
        </button>

        <nav className="flex flex-col gap-3 flex-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = isNavItemActive(currentTab, item.id);
            return (
              <button
                key={item.id}
                type="button"
                id={`sidebar-nav-${item.id}`}
                onClick={() => onSelectTab(item.id as MainTab)}
                title={item.label}
                className={`p-2.5 rounded-xl transition-all relative group flex items-center justify-center ${
                  isActive
                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                }`}
              >
                <Icon className="w-5 h-5" />
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    className={`absolute -top-1 -right-1 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center ${
                      isActive ? 'bg-white text-indigo-700' : 'bg-indigo-500 text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div
          data-testid="sidebar-health-panel"
          className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col items-center gap-2 w-full px-1.5"
        >
          <div className="flex flex-col items-center gap-1.5 w-full" title="Agent Container Health (Keys 1–4)">
            {agentList.map((ag, index) => {
              const isSelected = ag.id === selectedAgentId;
              const isAgentTransitioning = Boolean(sidebarTransitionMap[ag.id]) || ag.status === 'restarting';
              const isDirty = (dirtyCountByAgent[ag.id] || 0) > 0;
              const unselectedStatusBorder =
                ag.status === 'running'
                  ? 'border-emerald-500/25 text-slate-300'
                  : ag.status === 'restarting' || ag.status === 'warning'
                    ? 'border-amber-500/30 text-amber-200/90'
                    : ag.status === 'error'
                      ? 'border-rose-500/35 text-rose-200/90'
                      : 'border-slate-800/80 text-slate-400';
              const uptimeDisplay =
                ag.status === 'running'
                  ? formatCompactUptime(ag.uptimeSeconds)
                  : ag.status === 'restarting'
                    ? '0s'
                    : 'off';
              return (
                <button
                  key={ag.id}
                  type="button"
                  data-testid={`sidebar-agent-health-${ag.id}`}
                  data-health-status={ag.status}
                  data-transitioning={isAgentTransitioning ? 'true' : 'false'}
                  onClick={() => onSelectAgent(ag.id)}
                  title={`${ag.name} (Shortcut ${index + 1}): ${ag.status}${ag.status === 'running' ? ` • Up ${formatContainerUptime(ag.uptimeSeconds)}` : ''}${isDirty ? ' • Unsaved changes' : ''}`}
                  aria-label={`${ag.name} container health: ${ag.status}${ag.status === 'running' ? `, uptime ${formatContainerUptime(ag.uptimeSeconds)}` : ''}${isDirty ? ', has unsaved changes' : ''}`}
                  className={`relative w-12 py-1 px-1 rounded-lg border flex flex-col items-center justify-center gap-0.5 transition-[transform,opacity,background-color,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                    isSelected
                      ? `${getHealthBadgeClasses(ag.status, isAgentTransitioning)} ring-1 ring-indigo-400/50`
                      : `bg-white/90 dark:bg-slate-900/80 ${unselectedStatusBorder} ${isAgentTransitioning ? 'animate-health-badge-pulse ring-1 ring-current/35' : ''} hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800/80`
                  }`}
                >
                  {isDirty && (
                    <span
                      data-testid={`sidebar-agent-dirty-${ag.id}`}
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-slate-50 dark:ring-slate-950"
                    />
                  )}
                  {isAgentTransitioning && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -inset-px rounded-[inherit] border border-current/40 animate-health-badge-halo"
                    />
                  )}
                  <span className="inline-flex items-center gap-1">
                    <ContainerHealthDot status={ag.status} size="xs" transitioning={isAgentTransitioning} />
                    <span
                      key={ag.status}
                      className="text-[9px] font-mono font-bold uppercase tracking-tighter animate-health-badge-transition leading-none"
                    >
                      {ag.name.slice(0, 2)}
                    </span>
                  </span>
                  <span
                    data-testid={`sidebar-agent-uptime-${ag.id}`}
                    className={`text-[8px] font-mono leading-none tabular-nums whitespace-nowrap ${
                      ag.status === 'running' ? 'opacity-90' : 'opacity-65'
                    }`}
                  >
                    {uptimeDisplay}
                  </span>
                </button>
              );
            })}
          </div>
          <div
            data-testid="sidebar-docker-health-indicator"
            data-health-status={dockerHealthy ? 'running' : 'stopped'}
            className={`w-12 py-1 px-1 rounded-lg border flex flex-col items-center justify-center gap-0.5 transition-[transform,opacity,background-color,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${getHealthBadgeClasses(
              dockerHealthy ? 'running' : 'stopped',
              Object.keys(sidebarTransitionMap).length > 0
            )}`}
            title={`Docker Engine: ${activeCount}/${totalCount} running`}
          >
            <ContainerHealthDot
              status={dockerHealthy ? 'running' : 'stopped'}
              size="xs"
              transitioning={Object.keys(sidebarTransitionMap).length > 0}
            />
            <span className="text-[8px] font-mono leading-none tabular-nums font-semibold">
              {activeCount}/{totalCount}
            </span>
          </div>
          {operatorSession && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col items-center gap-1.5 w-full">
              {onOpenProfile && (
                <button
                  type="button"
                  onClick={onOpenProfile}
                  title={`Operator Profile: ${operatorSession.displayName || operatorSession.email} (${operatorSession.role})`}
                  aria-label="Open operator profile"
                  className="w-10 h-9 rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="w-10 h-8 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-slate-500 hover:text-rose-500 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
