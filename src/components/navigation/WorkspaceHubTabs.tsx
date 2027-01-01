import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileJson,
  History,
  Keyboard,
  Moon,
  Rows3,
  Rows4,
  Sun,
  Wrench,
} from 'lucide-react';
import type { AgentInfo, AgentId, DockerSystemInfo } from '../../types';
import {
  MainTab,
  isNavItemActive,
  isSubTabActive,
  resolveWorkspaceHub,
} from '../../config/navigation';
import { useSlidingTabIndicator } from '../../hooks/useSlidingTabIndicator';
import {
  createTabKeyAccelerationState,
  handleAriaTabListKeyDown,
  type TabStepMeta,
} from '../../utils/tabKeyboard';

export interface WorkspaceHubNavItem {
  id: MainTab;
  hubId: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  statusTone?: 'ok' | 'warn' | 'error' | 'info';
}

export interface WorkspaceHubTabsProps {
  currentTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  topNavItems: WorkspaceHubNavItem[];
  dirtyAgentIds: AgentId[];
  isCurrentAgentDirty: boolean;
  currentDirtyCount: number;
  currentAgent?: AgentInfo;
  selectedAgentId: AgentId;
  onSaveCurrentConfig: () => void;
  onRequestAgentSwitch: (agentId: AgentId, targetTab: MainTab) => void;
  onOpenSetupWizard: () => void;
  onOpenSnapshotHistory: () => void;
  onOpenConfigBundle: () => void;
  onOpenShortcuts: () => void;
  isDark: boolean;
  theme: string;
  onToggleTheme: () => void;
  isCompact: boolean;
  density: string;
  onToggleDensity: () => void;
  dockerInfo: DockerSystemInfo;
}

export const WorkspaceHubTabs: React.FC<WorkspaceHubTabsProps> = ({
  currentTab,
  onSelectTab,
  topNavItems,
  dirtyAgentIds,
  isCurrentAgentDirty,
  currentDirtyCount,
  currentAgent,
  selectedAgentId,
  onSaveCurrentConfig,
  onRequestAgentSwitch,
  onOpenSetupWizard,
  onOpenSnapshotHistory,
  onOpenConfigBundle,
  onOpenShortcuts,
  isDark,
  theme,
  onToggleTheme,
  isCompact,
  density,
  onToggleDensity,
  dockerInfo,
}) => {
  const activeHub = resolveWorkspaceHub(currentTab);
  const hubIds = useMemo(() => topNavItems.map((t) => t.id), [topNavItems]);
  const subTabIds = useMemo(() => activeHub.subTabs.map((s) => s.id), [activeHub]);

  const hubTrackerRef = useRef(createTabKeyAccelerationState());
  const subTrackerRef = useRef(createTabKeyAccelerationState());
  const hubAccelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subAccelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hubNavBurst, setHubNavBurst] = useState<{ accelerated: boolean; stride: number }>({
    accelerated: false,
    stride: 1,
  });
  const [subNavBurst, setSubNavBurst] = useState<{ accelerated: boolean; stride: number }>({
    accelerated: false,
    stride: 1,
  });

  useEffect(() => {
    return () => {
      if (hubAccelTimerRef.current) clearTimeout(hubAccelTimerRef.current);
      if (subAccelTimerRef.current) clearTimeout(subAccelTimerRef.current);
    };
  }, []);

  const handleHubStepChange = useCallback((meta: TabStepMeta) => {
    if (hubAccelTimerRef.current) clearTimeout(hubAccelTimerRef.current);
    setHubNavBurst({ accelerated: meta.accelerated, stride: meta.step });
    if (meta.accelerated) {
      hubAccelTimerRef.current = setTimeout(() => {
        setHubNavBurst({ accelerated: false, stride: 1 });
      }, 340);
    }
  }, []);

  const handleSubStepChange = useCallback((meta: TabStepMeta) => {
    if (subAccelTimerRef.current) clearTimeout(subAccelTimerRef.current);
    setSubNavBurst({ accelerated: meta.accelerated, stride: meta.step });
    if (meta.accelerated) {
      subAccelTimerRef.current = setTimeout(() => {
        setSubNavBurst({ accelerated: false, stride: 1 });
      }, 320);
    }
  }, []);

  const hubIndicator = useSlidingTabIndicator<HTMLDivElement>(activeHub.defaultTab);
  const activeSubTab = activeHub.subTabs.find((s) => isSubTabActive(currentTab, s)) || activeHub.subTabs[0];
  const subIndicator = useSlidingTabIndicator<HTMLDivElement>(
    activeSubTab?.id || currentTab,
    activeHub.hubId
  );

  return (
    <div className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/50 px-3 sm:px-6 lg:px-8 py-2 flex flex-col gap-1.5 transition-colors">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div
          ref={hubIndicator.containerRef}
          role="tablist"
          aria-label="Primary Workspace Hubs"
          data-testid="workspace-hubs-tablist"
          data-nav-accelerated={hubNavBurst.accelerated ? 'true' : 'false'}
          data-nav-stride={String(hubNavBurst.stride)}
          className="relative flex items-center gap-1.5 overflow-x-auto max-w-full pb-0.5"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(e, hubIds, currentTab, onSelectTab, {
              tracker: hubTrackerRef.current,
              enableNumericShortcuts: true,
              idPrefix: 'main-tab-',
              resolveCurrentIndex: (ids, activeId) =>
                ids.findIndex((id) => isNavItemActive(activeId, id)),
              onStepChange: handleHubStepChange,
            })
          }
        >
          <span
            aria-hidden="true"
            data-testid="workspace-hubs-active-indicator"
            className={`${
              hubIndicator.isInstant ? '' : 'hub-tab-indicator'
            } pointer-events-none absolute top-0 left-0 z-0 rounded-lg bg-indigo-600 shadow-sm shadow-indigo-500/30 ${
              hubNavBurst.accelerated ? 'ring-2 ring-indigo-300/60 dark:ring-indigo-400/50' : ''
            }`}
            style={{
              width: hubIndicator.metrics.width,
              height: hubIndicator.metrics.height,
              opacity: hubIndicator.metrics.opacity,
              transform: `translate3d(${hubIndicator.metrics.left}px, ${hubIndicator.metrics.top}px, 0)`,
            }}
          >
            <span className="absolute inset-x-2.5 bottom-0.5 h-[2px] rounded-full bg-indigo-200/85" />
          </span>

          {topNavItems.map((tab) => {
            const Icon = tab.icon;
            const isActive = isNavItemActive(currentTab, tab.id);
            const fallbackActiveSurface = isActive && !hubIndicator.isMeasured;
            return (
              <button
                key={tab.id}
                id={`main-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls="clawdock-tabpanel"
                tabIndex={isActive ? 0 : -1}
                onClick={() => onSelectTab(tab.id)}
                className={`tab-btn-transition relative z-10 flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-950 ${
                  isActive
                    ? `${
                        fallbackActiveSurface ? 'bg-indigo-600 shadow-sm shadow-indigo-500/30' : 'bg-transparent'
                      } text-white`
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-slate-200/40 dark:border-slate-800/40'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-white' : 'text-slate-600 dark:text-slate-400'}`} />
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded font-mono font-bold tabular-nums ${
                      isActive ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 text-xs text-slate-600 dark:text-slate-400">
          {dirtyAgentIds.length > 0 && (
            <button
              type="button"
              data-testid="unsaved-changes-indicator"
              onClick={() => {
                if (isCurrentAgentDirty) {
                  onSaveCurrentConfig();
                } else if (dirtyAgentIds[0]) {
                  onRequestAgentSwitch(dirtyAgentIds[0], 'config');
                }
              }}
              title={
                isCurrentAgentDirty
                  ? `${currentDirtyCount} unsaved change(s) on ${currentAgent?.name || selectedAgentId} — click to save (Ctrl/Cmd+S)`
                  : `Unsaved draft edits on ${dirtyAgentIds.join(', ')}`
              }
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 border border-amber-500/35 transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              <span className="tabular-nums">
                {isCurrentAgentDirty
                  ? `Unsaved (${currentDirtyCount})`
                  : `${dirtyAgentIds.length} Draft${dirtyAgentIds.length === 1 ? '' : 's'}`}
              </span>
              {isCurrentAgentDirty && (
                <kbd className="hidden sm:inline px-1 py-0.2 rounded bg-slate-50/90 dark:bg-slate-950/80 border border-amber-500/30 text-[9px] font-mono text-amber-700 dark:text-amber-300">
                  ⌘S
                </kbd>
              )}
            </button>
          )}
          <button
            type="button"
            id="open-host-setup-wizard-btn"
            data-testid="open-host-setup-wizard-btn"
            onClick={onOpenSetupWizard}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer"
            title="Open guided Host Setup & Stdio MCP readiness checklist"
          >
            <Wrench className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Host Setup</span>
          </button>
          <button
            type="button"
            id="open-snapshot-history-btn"
            data-testid="open-snapshot-history-btn"
            onClick={onOpenSnapshotHistory}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
            title={`Browse snapshot history for ${currentAgent?.name || selectedAgentId}`}
          >
            <History className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span className="hidden sm:inline">History</span>
          </button>
          <button
            type="button"
            data-testid="open-config-backup-btn"
            onClick={onOpenConfigBundle}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
            title="Export or import secret-redacted JSON configuration backup (Ctrl/Cmd+Shift+B)"
          >
            <FileJson className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden sm:inline">Backup</span>
          </button>
          <button
            type="button"
            data-testid="open-shortcuts-btn"
            onClick={onOpenShortcuts}
            className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
            title="Keyboard Shortcuts (?)"
            aria-label="Open keyboard shortcuts overlay"
          >
            <Keyboard className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          </button>
          <button
            type="button"
            data-testid="toggle-theme-btn"
            onClick={onToggleTheme}
            className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
            title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-pressed={!isDark}
            data-theme={theme}
          >
            {isDark ? (
              <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            )}
          </button>
          <button
            type="button"
            data-testid="toggle-density-btn"
            onClick={onToggleDensity}
            className="flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300/60 dark:border-slate-700/60 transition-colors cursor-pointer"
            title={isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
            aria-label={isCompact ? 'Switch to comfortable density' : 'Switch to compact mode'}
            aria-pressed={isCompact}
            data-density={density}
          >
            {isCompact ? (
              <Rows4 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            ) : (
              <Rows3 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            )}
          </button>
          <div className="hidden xl:flex items-center gap-2 pl-1 border-l border-slate-300/70 dark:border-slate-700/70">
            <span>
              <strong className="text-slate-900 dark:text-white">{currentAgent?.name || 'Agent'}</strong>
            </span>
            <span className="text-slate-500">·</span>
            <span className="font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
              :{currentAgent?.defaultPort || 8080}
            </span>
          </div>
        </div>
      </div>

      {activeHub.subTabs.length > 1 && (
        <div className="animate-subtab-panel-enter flex items-center justify-between gap-2 flex-wrap pt-1.5 border-t border-slate-200/60 dark:border-slate-800/60">
          <div
            ref={subIndicator.containerRef}
            role="tablist"
            aria-label={`${activeHub.label} views`}
            data-testid="hub-subtabs-list"
            data-nav-accelerated={subNavBurst.accelerated ? 'true' : 'false'}
            data-nav-stride={String(subNavBurst.stride)}
            className="relative flex items-center gap-1.5 flex-wrap"
            onKeyDown={(e) =>
              handleAriaTabListKeyDown(
                e,
                subTabIds,
                activeSubTab?.id || currentTab,
                onSelectTab,
                {
                  tracker: subTrackerRef.current,
                  idPrefix: 'sub-tab-',
                  onStepChange: handleSubStepChange,
                }
              )
            }
          >
            <span
              aria-hidden="true"
              data-testid="hub-subtabs-active-indicator"
              className={`${
                subIndicator.isInstant ? '' : 'subtab-indicator'
              } pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-slate-900 dark:bg-slate-100 shadow-xs`}
              style={{
                width: subIndicator.metrics.width,
                height: subIndicator.metrics.height,
                opacity: subIndicator.metrics.opacity,
                transform: `translate3d(${subIndicator.metrics.left}px, ${subIndicator.metrics.top}px, 0)`,
              }}
            >
              <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-indigo-400 dark:bg-indigo-600" />
            </span>

            {activeHub.subTabs.map((sub) => {
              const subActive = isSubTabActive(currentTab, sub);
              const fallbackSubSurface = subActive && !subIndicator.isMeasured;
              return (
                <button
                  key={sub.id}
                  id={`sub-tab-${sub.id}`}
                  type="button"
                  role="tab"
                  aria-selected={subActive}
                  aria-controls="clawdock-tabpanel"
                  tabIndex={subActive ? 0 : -1}
                  onClick={() => onSelectTab(sub.id)}
                  className={`tab-btn-transition relative z-10 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-950 ${
                    subActive
                      ? `${
                          fallbackSubSurface ? 'bg-slate-900 dark:bg-slate-100' : 'bg-transparent'
                        } text-white dark:text-slate-900`
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                  }`}
                >
                  {sub.label}
                </button>
              );
            })}
          </div>

          <div className="hidden lg:flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400 shrink-0 tabular-nums">
            <span>
              Daemon{' '}
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {dockerInfo.daemonVersion.split(' ')[0]}
              </span>
            </span>
            <span className="text-slate-500">·</span>
            <span>
              Running{' '}
              <span className="font-mono text-emerald-600 dark:text-emerald-400">
                {dockerInfo.runningContainers}/{dockerInfo.totalContainers}
              </span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
