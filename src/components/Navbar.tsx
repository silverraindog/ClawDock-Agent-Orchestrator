import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Square,
  RotateCw,
  RefreshCw,
  Search,
  Download,
  ArrowUpCircle,
  Menu,
  AlertTriangle,
  Container,
  Cpu,
  Building2,
  LogOut,
  ShieldCheck,
  Command,
  UserCircle2,
  ChevronDown,
  Eye,
} from 'lucide-react';
import {
  hasOperatorPermission,
  isReadOnlyViewerSession,
  type OperatorSessionInfo,
  type TenantWorkspace,
} from '../hooks/useOperatorSession';
import { AgentId, AgentInfo, DockerSystemInfo, SystemUpdateItem } from '../types';
import { ApiHealthIndicator } from './ApiHealthIndicator';
import { ContainerHealthBadge, ContainerHealthDot } from './ContainerHealthDot';
import { apiFetch } from '../utils/api/core';

interface ContainerMetadataBadgeProps {
  agentId: string;
}

export const ContainerMetadataBadge: React.FC<ContainerMetadataBadgeProps> = ({ agentId }) => {
  const [version, setVersion] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const fetchMetadata = async () => {
      setIsLoading(true);
      try {
        const res = await apiFetch(`/api/agents/${agentId}/metadata`);
        if (res.ok) {
          const data = await res.json();
          if (active && data.success && data.version) {
            setVersion(data.version);
          }
        }
      } catch (err) {
        console.error('Failed to fetch container metadata:', err);
      } finally {
        if (active) setIsLoading(false);
      }
    };

    fetchMetadata();
    return () => {
      active = false;
    };
  }, [agentId]);

  if (isLoading) {
    return (
      <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[9px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-300 dark:border-slate-700 animate-pulse">
        Metadata Loading...
      </span>
    );
  }

  if (!version) return null;

  return (
    <div
      className="hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/20"
      title="Live Container Metadata Version tag fetched from backend"
    >
      <div className="flex flex-col items-end leading-none gap-0.5">
        <span className="text-[7px] uppercase font-bold text-slate-500 tracking-tighter">Container Tag</span>
        <span className="text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400">
          {version.startsWith('v') ? version : `v${version}`}
        </span>
      </div>
    </div>
  );
};

export interface NavbarProps {
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  onSelectAgent: (id: AgentId) => void;
  dockerInfo: DockerSystemInfo;
  onRefreshDetect: () => void;
  onToggleContainer: () => void;
  onRestartContainer: () => void;
  isDetecting?: boolean;
  onOpenExport: () => void;
  onOpenDiscovery: () => void;
  onOpenUpdates: () => void;
  updates?: SystemUpdateItem[];
  onOpenMobileMenu?: () => void;
  versionErrors?: Record<string, boolean>;
  onResyncVersion?: (agentId?: string) => void;
  operatorSession?: OperatorSessionInfo | null;
  tenants?: TenantWorkspace[];
  onSwitchTenant?: (tenantId: string) => void;
  onOpenProfile?: () => void;
  onOpenCommandPalette?: () => void;
  alertsNode?: React.ReactNode;
  onLogout?: () => void;
  appVersion?: string;
}

export const Navbar: React.FC<NavbarProps> = ({
  agents,
  selectedAgentId,
  onSelectAgent,
  dockerInfo,
  onRefreshDetect,
  onToggleContainer,
  onRestartContainer,
  isDetecting = false,
  onOpenExport,
  onOpenDiscovery,
  onOpenUpdates,
  updates = [],
  onOpenMobileMenu,
  versionErrors = {},
  onResyncVersion,
  operatorSession,
  tenants = [],
  onSwitchTenant,
  onOpenProfile,
  onOpenCommandPalette,
  alertsNode,
  onLogout,
  appVersion,
}) => {
  const currentAgent = agents.find(a => a.id === selectedAgentId) || agents[0];
  const isRunning = currentAgent?.status === 'running';
  const isRestarting = currentAgent?.status === 'restarting';
  const pendingUpdatesCount = updates.filter(u => u.status === 'update_available').length;
  const hasVersionError = Boolean(versionErrors[selectedAgentId]);
  const canExecContainers = hasOperatorPermission(operatorSession, 'containers:exec');
  const isViewer = isReadOnlyViewerSession(operatorSession);

  const [isStatusTransitioning, setIsStatusTransitioning] = useState(false);
  const [agentTransitionMap, setAgentTransitionMap] = useState<Record<string, boolean>>({});
  const [operatorMenuOpen, setOperatorMenuOpen] = useState(false);
  const operatorMenuRef = useRef<HTMLDivElement | null>(null);
  const prevStatusRef = useRef<string | undefined>(currentAgent?.status);
  const prevAgentRef = useRef<AgentId>(selectedAgentId);
  const prevAgentsStatusRef = useRef<Record<string, string>>({});

  useEffect(() => {
    if (!operatorMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (operatorMenuRef.current && !operatorMenuRef.current.contains(e.target as Node)) {
        setOperatorMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [operatorMenuOpen]);

  useEffect(() => {
    const nextStatus = currentAgent?.status;
    const statusChanged =
      prevStatusRef.current !== undefined && nextStatus !== undefined && prevStatusRef.current !== nextStatus;
    const agentChanged = prevAgentRef.current !== selectedAgentId;

    if (statusChanged || agentChanged) {
      setIsStatusTransitioning(true);
      const timer = setTimeout(() => setIsStatusTransitioning(false), 750);
      prevAgentRef.current = selectedAgentId;
      prevStatusRef.current = nextStatus;
      return () => clearTimeout(timer);
    }
    prevAgentRef.current = selectedAgentId;
    prevStatusRef.current = nextStatus;
  }, [selectedAgentId, currentAgent?.status]);

  useEffect(() => {
    const changedIds: string[] = [];
    for (const ag of agents) {
      const prev = prevAgentsStatusRef.current[ag.id];
      if (prev !== undefined && prev !== ag.status) {
        changedIds.push(ag.id);
      }
      prevAgentsStatusRef.current[ag.id] = ag.status;
    }
    if (changedIds.length === 0) return;

    setAgentTransitionMap(prev => {
      const next = { ...prev };
      for (const id of changedIds) next[id] = true;
      return next;
    });
    const timer = setTimeout(() => {
      setAgentTransitionMap(prev => {
        const next = { ...prev };
        for (const id of changedIds) delete next[id];
        return next;
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [agents]);

  const isPulsingTransition = isStatusTransitioning || isRestarting || isDetecting;

  const fallbackAgentOptions: { id: AgentId; name: string }[] = [
    { id: 'hermes-agent', name: 'Hermes Agent' },
    { id: 'zeroclaw', name: 'ZeroClaw' },
    { id: 'openclaw', name: 'OpenClaw' },
    { id: 'picoclaw', name: 'PicoClaw' }
  ];

  const displayAgents = agents.length > 0
    ? agents
    : fallbackAgentOptions.map(o => ({ ...o, status: 'stopped' as const, defaultPort: 8080 }));

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/90 backdrop-blur-md px-3 sm:px-6 lg:px-8 py-2.5 flex items-center justify-between gap-3">
      {/* Left: Mobile Menu + Brand + Agent Selector */}
      <div className="flex items-center gap-2.5 min-w-0">
        {onOpenMobileMenu && (
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="md:hidden p-2 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 transition-colors"
            title="Open Navigation Menu"
          >
            <Menu className="w-4 h-4" />
          </button>
        )}

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">ClawDock</span>
          {appVersion && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30" title="Application Version Tag">
              {appVersion}
            </span>
          )}
          <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-500/15 text-slate-700 dark:text-slate-300 border border-slate-500/30">
            Docker Hub
          </span>
        </div>

        <div className="h-4 w-px bg-slate-100 dark:bg-slate-800 hidden sm:block" />

        {/* Agent Switcher Pills */}
        <div className="flex items-center gap-1 bg-white/90 dark:bg-slate-900/90 p-1 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          {displayAgents.map(ag => {
            const active = ag.id === selectedAgentId;
            return (
              <button
                key={ag.id}
                type="button"
                data-testid={`header-agent-pill-${ag.id}`}
                data-health-status={ag.status}
                onClick={() => onSelectAgent(ag.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-all duration-300 ease-out shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                }`}
              >
                <ContainerHealthDot
                  status={ag.status}
                  size="xs"
                  transitioning={
                    Boolean(agentTransitionMap[ag.id]) ||
                    ag.status === 'restarting' ||
                    (active && isPulsingTransition)
                  }
                />
                <span>{ag.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Container Controls + System Badges */}
      <div className="flex items-center gap-2 shrink-0">
        {currentAgent && (
          <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs transition-all duration-300 ease-out shrink-0">
            <Container className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
              :{currentAgent.defaultPort || 8080}
            </span>
            <ContainerHealthBadge
              status={currentAgent.status}
              uptimeSeconds={currentAgent.uptimeSeconds}
              transitioning={isPulsingTransition}
              label={currentAgent.status}
              statusTestId="header-container-status-badge"
              uptimeTestId="header-container-uptime"
              className="ml-1 uppercase tracking-wide"
            />
          </div>
        )}

        <ContainerMetadataBadge agentId={selectedAgentId} />

        {hasVersionError && onResyncVersion && (
          <button
            type="button"
            onClick={() => onResyncVersion(selectedAgentId)}
            className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition-colors cursor-pointer"
            title="Version poll mismatch - click to resync"
          >
            <AlertTriangle className="w-3 h-3" />
            <span>Resync</span>
          </button>
        )}

        {/* Start / Stop Container */}
        <button
          type="button"
          onClick={onToggleContainer}
          disabled={!canExecContainers}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            isRunning
              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30 hover:bg-rose-500/20'
              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
          }`}
          title={!canExecContainers ? 'Read-only viewer role cannot start or stop containers' : (isRunning ? 'Stop Container' : 'Start Container')}
        >
          {isRunning ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          <span className="hidden sm:inline">{isRunning ? 'Stop' : 'Start'}</span>
        </button>

        {/* Restart Container */}
        <button
          type="button"
          onClick={onRestartContainer}
          disabled={!canExecContainers}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          title={!canExecContainers ? 'Read-only viewer role cannot restart containers' : 'Restart Agent Container'}
        >
          <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin text-amber-600 dark:text-amber-400' : ''}`} />
        </button>

        {/* Refresh / Detect */}
        <button
          type="button"
          onClick={onRefreshDetect}
          disabled={isDetecting}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
          title="Detect Container State"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isDetecting ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
        </button>

        {/* Discovery Modal Trigger */}
        <button
          type="button"
          onClick={onOpenDiscovery}
          className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer"
          title="Discover & Bind Docker Containers"
        >
          <Search className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <span className="hidden xl:inline">Discover</span>
        </button>

        {/* Updates Button */}
        <button
          type="button"
          onClick={onOpenUpdates}
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer relative"
          title={`System Updates (${dockerInfo.runningContainers}/${dockerInfo.totalContainers} containers active)`}
        >
          <ArrowUpCircle className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <span className="hidden xl:inline">Updates</span>
          {pendingUpdatesCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500 text-slate-950">
              {pendingUpdatesCount}
            </span>
          )}
        </button>

        {/* Export Button */}
        <button
          type="button"
          onClick={onOpenExport}
          className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer"
          title="Export Codebase & Docker Compose"
        >
          <Download className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
          <span className="hidden xl:inline">Export</span>
        </button>

        {/* Command Palette Trigger */}
        {onOpenCommandPalette && (
          <button
            type="button"
            data-testid="navbar-command-palette-btn"
            onClick={onOpenCommandPalette}
            className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer"
            title="Open Command Palette (Cmd+K / Ctrl+K)"
            aria-label="Open Command Palette"
          >
            <Command className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span className="hidden 2xl:inline text-[11px] font-mono text-slate-500">⌘K</span>
          </button>
        )}

        {/* Global Alerts Popover Slot */}
        {alertsNode}

        {/* Operator Session & Workspace Switcher (Desktop inline) */}
        {operatorSession && (
          <div className="hidden xl:flex items-center gap-1.5 pl-2 border-l border-slate-200 dark:border-slate-800">
            {onSwitchTenant && (
              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]">
                <Building2 className="w-3 h-3 text-indigo-500 shrink-0" />
                <select
                  aria-label="Active workspace tenant"
                  value={operatorSession.activeTenantId}
                  onChange={(e) => onSwitchTenant(e.target.value)}
                  className="bg-transparent text-slate-700 dark:text-slate-200 font-medium focus:outline-none cursor-pointer max-w-[130px]"
                >
                  {(operatorSession.tenantIds.length > 0 ? operatorSession.tenantIds : ['default']).map((tid) => {
                    const match = tenants.find((t) => t.id === tid);
                    return (
                      <option key={tid} value={tid} className="bg-white dark:bg-slate-900">
                        {match?.name || tid}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={onOpenProfile}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/20 text-[11px] transition-colors cursor-pointer"
              title={`Operator Profile: ${operatorSession.email} (${operatorSession.role})`}
            >
              <ShieldCheck className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
              <span className="font-medium text-slate-800 dark:text-slate-200 max-w-[110px] truncate">
                {operatorSession.displayName || operatorSession.email}
              </span>
              <span className={`px-1 py-0.2 rounded text-[9px] font-mono uppercase ${isViewer ? 'bg-amber-600 text-white inline-flex items-center gap-0.5' : 'bg-indigo-600 text-white'}`}>
                {isViewer && <Eye className="w-2.5 h-2.5" />}
                {isViewer ? 'viewer · read-only' : operatorSession.role}
              </span>
            </button>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-rose-500/10 text-slate-600 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer"
                title="Sign out and clear in-memory session token"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Responsive Operator Menu (Tablet / Mobile) */}
        {operatorSession && (
          <div className="relative xl:hidden" ref={operatorMenuRef}>
            <button
              type="button"
              data-testid="navbar-operator-menu-btn"
              onClick={() => setOperatorMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-xs font-medium cursor-pointer"
              aria-label="Operator menu"
              aria-expanded={operatorMenuOpen}
            >
              <UserCircle2 className="w-3.5 h-3.5" />
              <ChevronDown className="w-3 h-3" />
            </button>
            {operatorMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl p-3 space-y-2.5 z-40 text-xs">
                <div className="pb-2 border-b border-slate-200 dark:border-slate-800">
                  <div className="font-bold text-slate-900 dark:text-white truncate">
                    {operatorSession.displayName || operatorSession.email}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <span className="text-[11px] font-mono text-slate-500 truncate">{operatorSession.email}</span>
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-indigo-600 text-white">
                      {operatorSession.role}
                    </span>
                  </div>
                </div>
                {onSwitchTenant && (
                  <label className="block space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Workspace</span>
                    <select
                      aria-label="Switch workspace tenant"
                      value={operatorSession.activeTenantId}
                      onChange={(e) => {
                        onSwitchTenant(e.target.value);
                        setOperatorMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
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
                  </label>
                )}
                {onOpenProfile && (
                  <button
                    type="button"
                    onClick={() => {
                      setOperatorMenuOpen(false);
                      onOpenProfile();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
                    Profile, Password &amp; Sessions
                  </button>
                )}
                {onLogout && (
                  <button
                    type="button"
                    onClick={() => {
                      setOperatorMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 font-semibold"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Live API Health Indicator */}
        <ApiHealthIndicator />
      </div>
    </header>
  );
};

export default Navbar;