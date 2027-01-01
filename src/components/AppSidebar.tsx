import React, { useEffect, useRef, useState } from 'react';
import { Building2, LogOut, PanelLeftClose, PanelLeftOpen, ShieldCheck, X } from 'lucide-react';
import type { OperatorSessionInfo, TenantWorkspace } from '../hooks/useOperatorSession';
import type { AgentId, AgentInfo, DockerSystemInfo } from '../types';
import { useModalEscape } from '../utils/useModalEscape';
import { Wrench } from 'lucide-react';
import {
  MainTab,
  isNavItemActive,
  isSubTabActive,
  type WorkspaceSubTabSpec,
} from '../config/navigation';
import {
  ContainerHealthBadge,
  ContainerHealthDot,
  formatCompactUptime,
  formatContainerUptime,
  getHealthBadgeClasses,
} from './ContainerHealthDot';

export interface SidebarNavItem {
  id: string;
  hubId?: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  statusTone?: 'ok' | 'warn' | 'error' | 'info';
  subTabs?: WorkspaceSubTabSpec[];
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
  onOpenSetupWizard?: () => void;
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
  onOpenSetupWizard,
  onLogout,
}) => {
  const mobileDrawerRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(isMobileMenuOpen, onCloseMobileMenu, false, mobileDrawerRef);

  const [isDesktopCollapsed, setIsDesktopCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('clawdock_sidebar_collapsed');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleDesktopSidebar = () => {
    setIsDesktopCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('clawdock_sidebar_collapsed', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  // Keep mobile drawer mounted briefly on close so slide-out animation completes cleanly
  const [renderMobileDrawer, setRenderMobileDrawer] = useState(isMobileMenuOpen);
  const [isMobileClosing, setIsMobileClosing] = useState(false);

  useEffect(() => {
    if (isMobileMenuOpen) {
      setRenderMobileDrawer(true);
      setIsMobileClosing(false);
      return;
    }
    if (!renderMobileDrawer) return;
    setIsMobileClosing(true);
    const timer = window.setTimeout(() => {
      setRenderMobileDrawer(false);
      setIsMobileClosing(false);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [isMobileMenuOpen, renderMobileDrawer]);

  const navItems = [...topNavItems, ...bottomNavItems];
  const agentList = agents.length > 0 ? agents : fallbackAgents;
  const activeCount = agents.filter((a) => a.status === 'running').length;
  const totalCount = agents.length || fallbackAgents.length;
  const dockerHealthy = activeCount > 0 || dockerInfo.runningContainers > 0 || dockerInfo.dockerAvailable;

  return (
    <>
      {/* Mobile Slide-out Drawer */}
      {renderMobileDrawer && (
        <div
          ref={mobileDrawerRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Navigation"
          aria-hidden={isMobileClosing ? 'true' : undefined}
          className={`fixed inset-0 z-50 flex md:hidden ${isMobileClosing ? 'pointer-events-none' : ''}`}
        >
          <div
            className={`fixed inset-0 bg-black/70 backdrop-blur-sm ${
              isMobileClosing ? 'animate-backdrop-exit' : 'animate-backdrop-enter'
            }`}
            onClick={onCloseMobileMenu}
          />
          <div
            className={`relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col h-full z-10 ${
              isMobileClosing ? 'animate-drawer-exit' : 'animate-drawer-enter'
            }`}
          >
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

            <div className="flex-1 overflow-y-auto px-3 py-2 flex flex-col gap-4">
              <div>
                <div className="px-2 py-1 text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1">
                  Workspace Hubs
                </div>
                <div className="flex flex-col gap-1.5">
                  {navItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = isNavItemActive(currentTab, item.id);
                    const subTabs = item.subTabs || [];
                    return (
                      <div key={item.id} className="flex flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectTab(item.id as MainTab);
                            if (subTabs.length <= 1) onCloseMobileMenu();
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
                          <div className="flex items-center gap-2">
                            {item.statusTone && (item.badge === undefined || item.badge === 0) && (
                              <span
                                aria-hidden="true"
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  item.statusTone === 'error'
                                    ? 'bg-rose-500'
                                    : item.statusTone === 'warn'
                                      ? 'bg-amber-500'
                                      : item.statusTone === 'ok'
                                        ? 'bg-emerald-500'
                                        : 'bg-sky-500'
                                }`}
                              />
                            )}
                            {item.badge !== undefined && item.badge > 0 && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-mono font-bold tabular-nums ${
                                  isActive
                                    ? 'bg-white/20 text-white'
                                    : item.statusTone === 'error'
                                      ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                      : item.statusTone === 'warn'
                                        ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                                        : 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                                }`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </div>
                        </button>
                        {isActive && subTabs.length > 1 && (
                          <div className="pl-6 pr-1 flex flex-col gap-1">
                            {subTabs.map((sub) => {
                              const subActive = isSubTabActive(currentTab, sub);
                              return (
                                <button
                                  key={sub.id}
                                  type="button"
                                  onClick={() => {
                                    onSelectTab(sub.id);
                                    onCloseMobileMenu();
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                                    subActive
                                      ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30'
                                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/60'
                                  }`}
                                >
                                  {sub.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {onOpenSetupWizard && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMobileMenu();
                    onOpenSetupWizard();
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 text-xs font-medium"
                >
                  <Wrench className="w-3.5 h-3.5 text-indigo-500" />
                  Host Setup Checklist
                </button>
              )}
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

      {/* Collapsible Left Sidebar Rail */}
      <aside
        data-collapsed={isDesktopCollapsed ? 'true' : 'false'}
        className={`sidebar-rail-transition ${
          isDesktopCollapsed ? 'w-16 px-2 items-center' : 'w-56 px-3 items-stretch'
        } border-r border-slate-200 dark:border-slate-800 flex flex-col py-5 gap-5 bg-slate-50 dark:bg-slate-950 shrink-0 hidden md:flex overflow-hidden`}
      >
        <div className={`flex items-center gap-2 ${isDesktopCollapsed ? 'flex-col' : 'justify-between'}`}>
          <button
            type="button"
            onClick={() => onSelectTab('dashboard')}
            className="flex items-center gap-2.5 cursor-pointer group min-w-0"
            title="ClawDock Manager"
            aria-label="Go to Dashboard"
          >
            <span className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shadow-lg shadow-indigo-500/20 group-hover:bg-indigo-500 transition-colors shrink-0">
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
            </span>
            <span
              className={`sidebar-label-transition text-left ${
                isDesktopCollapsed ? 'max-w-0 opacity-0 -translate-x-2 pointer-events-none' : 'max-w-[120px] opacity-100 translate-x-0'
              }`}
            >
              <span className="block text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">
                ClawDock
              </span>
              <span className="block text-[10px] font-mono text-slate-500 dark:text-slate-400 leading-tight truncate">
                Fleet Manager
              </span>
            </span>
          </button>

          <button
            type="button"
            data-testid="sidebar-collapse-toggle"
            onClick={toggleDesktopSidebar}
            aria-expanded={!isDesktopCollapsed}
            aria-label={isDesktopCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={isDesktopCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800/80 transition-colors cursor-pointer shrink-0"
          >
            {isDesktopCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className={`flex flex-col gap-2 flex-1 ${isDesktopCollapsed ? 'items-center' : 'items-stretch'}`}>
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
                aria-current={isActive ? 'page' : undefined}
                className={`tab-btn-transition relative group flex items-center rounded-xl cursor-pointer ${
                  isDesktopCollapsed ? 'p-2.5 justify-center w-10 h-10' : 'px-3 py-2 justify-start gap-2.5 w-full'
                } ${
                  isActive
                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span
                  className={`sidebar-label-transition text-xs font-medium ${
                    isDesktopCollapsed
                      ? 'max-w-0 opacity-0 -translate-x-2 pointer-events-none'
                      : 'max-w-[140px] opacity-100 translate-x-0 flex-1 text-left truncate'
                  }`}
                >
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 ? (
                  <span
                    className={`${
                      isDesktopCollapsed ? 'absolute -top-1 -right-1 w-4 h-4' : 'px-1.5 py-0.5 min-w-[18px]'
                    } rounded-full text-[9px] font-bold flex items-center justify-center shrink-0 transition-all duration-200 ${
                      isActive
                        ? 'bg-white text-indigo-700'
                        : item.statusTone === 'error'
                          ? 'bg-rose-500 text-white'
                          : item.statusTone === 'warn'
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-indigo-500 text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                ) : item.statusTone ? (
                  <span
                    aria-hidden="true"
                    className={`${
                      isDesktopCollapsed ? 'absolute top-1.5 right-1.5' : ''
                    } w-2 h-2 rounded-full shrink-0 ${
                      item.statusTone === 'error'
                        ? 'bg-rose-500'
                        : item.statusTone === 'warn'
                          ? 'bg-amber-500'
                          : item.statusTone === 'ok'
                            ? 'bg-emerald-500'
                            : 'bg-sky-500'
                    }`}
                  />
                ) : null}
              </button>
            );
          })}
        </nav>

        <div
          data-testid="sidebar-health-panel"
          className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col items-stretch gap-2 w-full"
        >
          <div
            className={`flex flex-col gap-1.5 w-full ${isDesktopCollapsed ? 'items-center' : 'items-stretch'}`}
            title="Agent Container Health (Keys 1–4)"
          >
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
                  className={`relative rounded-lg border flex transition-[width,padding,transform,opacity,background-color,border-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                    isDesktopCollapsed
                      ? 'w-12 py-1 px-1 flex-col items-center justify-center gap-0.5'
                      : 'w-full py-1.5 px-2.5 flex-row items-center justify-between gap-2'
                  } ${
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
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <ContainerHealthDot status={ag.status} size="xs" transitioning={isAgentTransitioning} />
                    <span
                      key={ag.status}
                      className={`${
                        isDesktopCollapsed ? 'text-[9px] font-mono uppercase tracking-tighter' : 'text-[11px] font-medium truncate'
                      } font-bold animate-health-badge-transition leading-none`}
                    >
                      {isDesktopCollapsed ? ag.name.slice(0, 2) : ag.name}
                    </span>
                  </span>
                  <span
                    data-testid={`sidebar-agent-uptime-${ag.id}`}
                    className={`text-[8px] font-mono leading-none tabular-nums whitespace-nowrap shrink-0 ${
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
            className={`rounded-lg border flex transition-[width,padding,transform,opacity,background-color,border-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isDesktopCollapsed
                ? 'w-12 mx-auto py-1 px-1 flex-col items-center justify-center gap-0.5'
                : 'w-full py-1.5 px-2.5 flex-row items-center justify-between gap-2'
            } ${getHealthBadgeClasses(
              dockerHealthy ? 'running' : 'stopped',
              Object.keys(sidebarTransitionMap).length > 0
            )}`}
            title={`Docker Engine: ${activeCount}/${totalCount} running`}
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <ContainerHealthDot
                status={dockerHealthy ? 'running' : 'stopped'}
                size="xs"
                transitioning={Object.keys(sidebarTransitionMap).length > 0}
              />
              {!isDesktopCollapsed && (
                <span className="text-[11px] font-semibold truncate leading-none">
                  Docker Engine
                </span>
              )}
            </span>
            <span className="text-[8px] font-mono leading-none tabular-nums font-semibold shrink-0">
              {activeCount}/{totalCount}
            </span>
          </div>
          {operatorSession && (
            <div
              className={`pt-2 border-t border-slate-200/80 dark:border-slate-800/80 flex gap-1.5 w-full ${
                isDesktopCollapsed ? 'flex-col items-center' : 'flex-row items-center'
              }`}
            >
              {onOpenProfile && (
                <button
                  type="button"
                  onClick={onOpenProfile}
                  title={`Operator Profile: ${operatorSession.displayName || operatorSession.email} (${operatorSession.role})`}
                  aria-label="Open operator profile"
                  className={`${
                    isDesktopCollapsed ? 'w-10 h-9 justify-center' : 'flex-1 h-9 px-2.5 justify-start gap-2'
                  } rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center transition-colors cursor-pointer min-w-0`}
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  {!isDesktopCollapsed && (
                    <span className="text-[11px] font-medium truncate">
                      {operatorSession.displayName || operatorSession.email}
                    </span>
                  )}
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="w-10 h-9 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-rose-500/10 text-slate-500 hover:text-rose-500 flex items-center justify-center transition-colors cursor-pointer shrink-0"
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
