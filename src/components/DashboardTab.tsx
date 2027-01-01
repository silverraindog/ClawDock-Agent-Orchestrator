import React from 'react';
import {
  Activity,
  Container,
  ShieldCheck,
  ExternalLink,
  Terminal,
  ArrowRight,
  Server,
  Zap,
  Settings2,
  Boxes,
  Play,
  Search,
  Brain,
  History,
  RefreshCw,
  ArrowUpDown,
  ShieldAlert,
  Cpu,
} from 'lucide-react';
import {
  LineChart,
  Line,
  ResponsiveContainer,
} from 'recharts';
import { AgentFullConfig, AgentInfo, DockerSystemInfo, SkillItem, MCPServerConfig, ModelPresetSnapshot } from '../types';
import { MoAConsensusMonitor } from './MoAConsensusMonitor';
import { ResourceUtilizationWidget } from './ResourceUtilizationWidget';
import { LiveLogsWidget } from './LiveLogsWidget';
import { ContainerHealthBadge } from './ContainerHealthDot';
import { AgentHealthWidget, AgentControlHub } from './dashboard/AgentHealthAndControl';
import { ResourceMonitorWidget, AgentResourceTrendChart, AgentUptimeLatencyTrendChart } from './dashboard/TelemetryCharts';
import { SystemHealthStatusIndicatorWidget, LLMHealthMonitorWidget } from './dashboard/HealthMonitors';
import { SwarmFleetCommandWidget } from './dashboard/SwarmFleetCommandWidget';

export {
  AgentHealthWidget,
  AgentControlHub,
  ResourceMonitorWidget,
  AgentResourceTrendChart,
  AgentUptimeLatencyTrendChart,
  SystemHealthStatusIndicatorWidget,
  LLMHealthMonitorWidget,
  SwarmFleetCommandWidget,
};


interface DashboardTabProps {
  agent: AgentInfo;
  config: AgentFullConfig;
  dockerInfo: DockerSystemInfo;
  skills: SkillItem[];
  mcpServers: MCPServerConfig[];
  onNavigateTab: (tab: string) => void;
  onInstallAgent: () => void;
  onDetectAgent: () => void;
  onOpenDiscovery: () => void;
  allAgents?: AgentInfo[];
  onRestartAgent?: (agentId: string) => void;
  onSelectAgent?: (agentId: string) => void;
  presets?: ModelPresetSnapshot[];
  onApplyPresetToAgent?: (preset: ModelPresetSnapshot, targetAgentId: any) => void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onAddLog?: (log: string) => void;
  versionErrors?: Record<string, boolean>;
  onResyncVersion?: (agentId?: string) => void;
  activeTenantId?: string;
  isReadOnly?: boolean;
  configs?: Record<string, AgentFullConfig>;
}


export const DashboardTab: React.FC<DashboardTabProps> = ({
  agent,
  config,
  dockerInfo: _dockerInfo,
  skills,
  mcpServers,
  onNavigateTab,
  onInstallAgent,
  onDetectAgent,
  onOpenDiscovery,
  allAgents = [],
  onRestartAgent,
  onSelectAgent,
  presets = [],
  onApplyPresetToAgent,
  onAddToast,
  onAddLog: _onAddLog,
  versionErrors,
  onResyncVersion,
  activeTenantId,
  isReadOnly = false,
  configs = {},
}) => {
  const runningAgents = React.useMemo(
    () => allAgents.filter(a => a.status === 'running'),
    [allAgents]
  );

  const [dashboardView, setDashboardView] = React.useState<'overview' | 'telemetry'>('overview');
  const [isHeroTransitioning, setIsHeroTransitioning] = React.useState(false);
  const [swarmTransitionMap, setSwarmTransitionMap] = React.useState<Record<string, boolean>>({});
  const prevHeroAgentRef = React.useRef(agent.id);
  const prevHeroStatusRef = React.useRef(agent.status);
  const prevSwarmStatusesRef = React.useRef<Record<string, string>>({});

  React.useEffect(() => {
    if (prevHeroAgentRef.current !== agent.id || prevHeroStatusRef.current !== agent.status) {
      setIsHeroTransitioning(true);
      const timer = setTimeout(() => setIsHeroTransitioning(false), 750);
      prevHeroAgentRef.current = agent.id;
      prevHeroStatusRef.current = agent.status;
      return () => clearTimeout(timer);
    }
  }, [agent.id, agent.status]);

  React.useEffect(() => {
    const changedIds: string[] = [];
    for (const ag of allAgents) {
      const prev = prevSwarmStatusesRef.current[ag.id];
      if (prev !== undefined && prev !== ag.status) {
        changedIds.push(ag.id);
      }
      prevSwarmStatusesRef.current[ag.id] = ag.status;
    }
    if (changedIds.length === 0) return;
    setSwarmTransitionMap(prev => {
      const next = { ...prev };
      for (const id of changedIds) next[id] = true;
      return next;
    });
    const timer = setTimeout(() => {
      setSwarmTransitionMap(prev => {
        const next = { ...prev };
        for (const id of changedIds) delete next[id];
        return next;
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [allAgents]);

  const uptimeChartData = React.useMemo(
    () => (agent.uptimeHistory || []).map((val, i) => ({ val, i })),
    [agent.uptimeHistory]
  );

  const latencyChartData = React.useMemo(
    () => (agent.latencyHistory || []).map((val, i) => ({ val, i })),
    [agent.latencyHistory]
  );

  const activeSkillsCount = skills.filter(s => s.installed).length;
  const activeMcpCount = mcpServers.filter(m => m.enabled).length;

  const channels = config?.channels || {};
  const activeChannels = [
    { name: 'Telegram', enabled: channels.telegram?.enabled ?? false, details: channels.telegram?.allowedUsers },
    { name: 'Discord', enabled: channels.discord?.enabled ?? false, details: channels.discord?.guildIds ? 'Configured' : 'No guild' },
    { name: 'Slack', enabled: channels.slack?.enabled ?? false, details: channels.slack?.socketMode ? 'Socket Mode' : 'HTTP' },
    { name: 'WhatsApp', enabled: channels.whatsapp?.enabled ?? false, details: channels.whatsapp?.sessionId },
    { name: 'Matrix', enabled: channels.matrix?.enabled ?? false, details: channels.matrix?.homeserver },
    { name: 'Webhook', enabled: channels.webhook?.enabled ?? false, details: channels.webhook?.port ? `Port ${channels.webhook.port}` : 'Inactive' },
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Workspace View Switcher + Compact Swarm Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Dashboard sections"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
        >
          <button
            type="button"
            role="tab"
            aria-selected={dashboardView === 'overview'}
            data-testid="dashboard-view-overview-tab"
            onClick={() => setDashboardView('overview')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              dashboardView === 'overview'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Overview &amp; Control
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={dashboardView === 'telemetry'}
            data-testid="dashboard-view-telemetry-tab"
            onClick={() => setDashboardView('telemetry')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              dashboardView === 'telemetry'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Live Telemetry &amp; Logs
          </button>
        </div>

        {allAgents && allAgents.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            {allAgents?.map((ag) => {
              const isSelected = ag.id === agent.id;
              return (
                <button
                  key={ag.id}
                  id={`dashboard-header-agent-${ag.id}`}
                  onClick={() => onSelectAgent?.(ag.id)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    isSelected
                      ? 'bg-indigo-600/10 border-indigo-500/40 text-slate-900 dark:text-white ring-1 ring-indigo-500/25'
                      : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                  title={`Focus on ${ag.name} (${ag.status})`}
                >
                  <span>{ag.name}</span>
                  <ContainerHealthBadge
                    status={ag.status}
                    uptimeSeconds={ag.uptimeSeconds}
                    transitioning={Boolean(swarmTransitionMap[ag.id])}
                    showUptime={ag.status === 'running'}
                    className="rounded-full"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {dashboardView === 'telemetry' && (
        <SwarmFleetCommandWidget
          agents={allAgents}
          configs={configs}
          onNavigateTab={onNavigateTab}
          onAddToast={onAddToast}
        />
      )}

      {/* Top Banner / Hero Agent Card */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
        <div className="absolute top-0 right-0 -mt-10 -mr-10 w-80 h-80 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded text-[10px] uppercase font-mono text-indigo-700 dark:text-indigo-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 tabular-nums">
                Port {agent.defaultPort}
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white flex flex-wrap items-center gap-3">
              {agent.name}
              <ContainerHealthBadge
                status={agent.status}
                uptimeSeconds={agent.uptimeSeconds}
                transitioning={isHeroTransitioning}
                size="md"
                label={
                  agent.status === 'running'
                    ? 'Running in Docker'
                    : agent.status === 'stopped'
                    ? 'Container Stopped'
                    : agent.status === 'restarting'
                    ? 'Container Restarting'
                    : agent.status === 'error'
                    ? 'Container Error'
                    : 'Local Host'
                }
                statusTestId="dashboard-hero-status-badge"
                uptimeTestId="dashboard-hero-uptime"
              />

              {/* Failback capability status badge and icon */}
              {agent.failbackStatus === 'active' || config.fallback?.enabled ? (
                <span
                  id="dashboard-failback-active-badge"
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-sm shadow-emerald-500/10"
                  title={`Failback Active: ${agent.failbackCapability || config.fallback?.fallbackModel || config.fallback?.targetAgentId || 'Local Model / Secondary Gateway'}`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Failback Active: {agent.failbackCapability || config.fallback?.fallbackModel || config.fallback?.targetAgentId || 'Edge Gateway'}
                </span>
              ) : agent.failbackStatus === 'configured' || config.fallback?.targetAgentId ? (
                <span
                  id="dashboard-failback-configured-badge"
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20"
                  title={`Failback Configured (Standby): ${agent.failbackCapability || config.fallback?.targetAgentId}`}
                >
                  <RefreshCw className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  Failback Standby: {agent.failbackCapability || config.fallback?.targetAgentId}
                </span>
              ) : (
                <span
                  id="dashboard-failback-inactive-badge"
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-slate-500" />
                  Failback Standby
                </span>
              )}
            </h1>

            <p className="text-slate-700 dark:text-slate-300 text-sm leading-relaxed">
              {agent.description}
            </p>

            {/* Capability tags */}
            <div className="flex flex-wrap gap-2 pt-1">
              {(agent.capabilities || []).map((cap) => (
                <span
                  key={cap}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
                >
                  ✓ {cap}
                </span>
              ))}
            </div>
          </div>

          {/* Quick Action Box */}
          <div className="flex flex-col sm:flex-row md:flex-col gap-3 shrink-0">
            <button
              id="find-existing-container-hero-btn"
              onClick={onOpenDiscovery}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-indigo-700 dark:text-indigo-300 hover:text-slate-900 dark:hover:text-white font-medium text-sm transition-colors border border-indigo-500/30"
            >
              <Search className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Find Existing Container</span>
            </button>
            {agent.status !== 'running' ? (
              <button
                id="install-agent-docker-btn"
                onClick={onInstallAgent}
                disabled={isReadOnly}
                title={isReadOnly ? 'Read-only viewer role cannot deploy containers' : 'Deploy agent in Docker'}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold text-sm transition-colors shadow-lg shadow-indigo-500/20"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Deploy in Docker</span>
              </button>
            ) : (
              <button
                id="view-logs-btn"
                onClick={() => onNavigateTab('docker')}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-750 text-slate-900 dark:text-slate-100 font-medium text-sm transition-colors border border-slate-300 dark:border-slate-700"
              >
                <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>View Container Logs</span>
              </button>
            )}

            <button
              id="detect-agent-single-btn"
              onClick={onDetectAgent}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-sm transition-colors border border-slate-200 dark:border-slate-800"
            >
              <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Detect Container</span>
            </button>

            <a
              href={agent.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 text-xs transition-colors"
            >
              <span>Official Repository</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </div>

      {/* Telemetry Metrics Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Metric 1: Docker Container */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 text-xs">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Container className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Container ID
            </span>
            <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
              {agent.containerName || 'default'}
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900 dark:text-white font-mono truncate">
            {agent.containerId || 'c_detached'}
          </div>
          <p className="text-[11px] text-slate-500 truncate">
            Image: {agent.dockerImage}
          </p>
        </div>

        {/* Metric 2: Memory Backend */}
        <button
          type="button"
          data-testid="dashboard-memory-backend-card"
          onClick={() => onNavigateTab('memory-backend')}
          className="text-left p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-500/40 transition-colors space-y-2 cursor-pointer"
        >
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 text-xs">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Brain className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Memory Backend
            </span>
            <span className="uppercase text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
              {config.storage?.memoryBackend || 'everos'}
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900 dark:text-white font-mono truncate">
            {config.storage?.embeddingCacheSizeMb !== undefined
              ? `${config.storage.embeddingCacheSizeMb} MB Cache`
              : config.storage?.memoryBackend || 'everos'}
          </div>
          <p className="text-[11px] text-slate-500 font-mono truncate">
            {config.storage?.dbPath || `/data/everos/memories/${agent.id}`}
          </p>
        </button>

        {/* Metric 3: Model & Provider */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 text-xs">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Language Model
            </span>
            <span className="uppercase text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
              {config.model.provider}
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900 dark:text-white font-mono truncate">
            {config.model.model}
          </div>
          <p className="text-[11px] text-slate-500 flex items-center justify-between">
            <span>Temp: {config.model.temperature}</span>
            <span>Reasoning: {config.model.reasoningEffort}</span>
          </p>
        </div>

        {/* Metric 4: Skills & MCP */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 text-xs">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Boxes className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Installed Tools
            </span>
            <span className="text-[11px] text-slate-500">Marketplace</span>
          </div>
          <div className="text-xl font-bold text-slate-900 dark:text-white font-mono flex items-baseline gap-3">
            <span>{activeSkillsCount} Skills</span>
            <span className="text-xs font-normal text-indigo-600 dark:text-indigo-400">{activeMcpCount} MCP</span>
          </div>
          <p className="text-[11px] text-slate-500">
            Filesystem, Search &amp; Code Sandbox
          </p>
        </div>
      </div>

      {dashboardView === 'telemetry' && (
        <>
          {/* Agent Swarm Orchestration Control Hub (All agent cards with Quick Restart action) */}
          <AgentControlHub
            agents={allAgents}
            onRestartAgent={isReadOnly ? undefined : onRestartAgent}
            selectedAgentId={agent.id}
            onSelectAgent={onSelectAgent}
            presets={presets}
            onApplyPresetToAgent={isReadOnly ? undefined : onApplyPresetToAgent}
            onAddToast={onAddToast}
            versionErrors={versionErrors}
            onResyncVersion={onResyncVersion}
            activeTenantId={activeTenantId}
            isReadOnly={isReadOnly}
          />

          {/* Real-time Uptime History & Latency Trend Recharts Visualization */}
          <AgentUptimeLatencyTrendChart agent={agent} />

          {/* MoA Consensus Monitor Visualization */}
          <MoAConsensusMonitor
            agent={agent}
            config={config}
            onNavigateTab={onNavigateTab}
          />

          {/* Persistent Live Docker Logs Widget */}
          <LiveLogsWidget
            agent={agent}
            onNavigateTab={onNavigateTab}
          />

          {/* LLM Health & Provider Availability Monitor Widget */}
          <LLMHealthMonitorWidget
            onNavigateTab={onNavigateTab}
            activeProvider={config?.model?.provider}
            fallbackProvider={config?.fallback?.fallbackProvider || config?.fallback?.provider}
            currentAgent={agent}
            allAgents={allAgents}
            config={config}
          />

          {/* Agent Health Monitor Widget */}
          <AgentHealthWidget
            runningAgents={runningAgents}
            onRestartAgent={isReadOnly ? undefined : onRestartAgent}
          />

          {/* Agent Resource Monitor Widget */}
          <ResourceUtilizationWidget
            runningAgents={runningAgents}
          />
        </>
      )}

      {/* Failback & Edge Redundancy Status Banner */}
      <div
        id="dashboard-failback-status-card"
        className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 p-5 sm:p-6"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
              agent.failbackStatus === 'active' || config.fallback?.enabled
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 shadow-md shadow-emerald-500/10'
                : agent.failbackStatus === 'configured' || config.fallback?.targetAgentId
                ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/30'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
            }`}>
              {agent.failbackStatus === 'active' || config.fallback?.enabled ? (
                <ShieldCheck className="w-6 h-6" />
              ) : agent.failbackStatus === 'configured' || config.fallback?.targetAgentId ? (
                <RefreshCw className="w-6 h-6" />
              ) : (
                <ShieldAlert className="w-6 h-6" />
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  Failback Capability &amp; Redundancy
                </h3>
                {agent.failbackStatus === 'active' || config.fallback?.enabled ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Active &amp; Armed
                  </span>
                ) : agent.failbackStatus === 'configured' || config.fallback?.targetAgentId ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                    Configured (Standby)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700">
                    Standby
                  </span>
                )}
              </div>

              <p className="text-xs text-slate-700 dark:text-slate-300">
                <span className="font-semibold text-slate-800 dark:text-slate-200">Capability:</span>{' '}
                <span className="text-indigo-700 dark:text-indigo-300 font-mono text-[11px]">{agent.failbackCapability || 'Local Ollama & Secondary Node Gateway'}</span>
              </p>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 pt-0.5">
                <span className="flex items-center gap-1">
                  <Cpu className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                  Fallback Target: <strong className="text-slate-800 dark:text-slate-200 font-mono">{config.fallback?.fallbackModel || config.fallback?.model || config.fallback?.targetAgentId || 'Edge SLM'}</strong>
                </span>
                <span className="flex items-center gap-1">
                  <Server className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  Provider: <strong className="text-slate-800 dark:text-slate-200 font-mono">{config.fallback?.fallbackProvider || config.fallback?.provider || 'ollama'}</strong>
                </span>
                <span className="flex items-center gap-1">
                  <ArrowUpDown className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                  Trigger: <strong className="text-slate-800 dark:text-slate-200">{config.fallback?.strategy || 'on_offline'}</strong>
                </span>
              </div>
            </div>
          </div>

          <div className="flex sm:flex-row md:flex-col lg:flex-row items-center gap-2.5 shrink-0 pt-2 md:pt-0">
            <button
              id="dashboard-simulate-failback-quick-btn"
              onClick={() => onNavigateTab('diagnostics')}
              className="flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 text-indigo-700 dark:text-indigo-300 hover:text-white text-xs font-semibold border border-indigo-500/30 transition-all shadow-sm"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Simulate Failback</span>
            </button>
            <button
              id="dashboard-configure-failback-btn"
              onClick={() => onNavigateTab('config')}
              className="flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium border border-slate-300 dark:border-slate-700 transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
              <span>Configure Failback</span>
            </button>
          </div>
        </div>
      </div>

      {dashboardView === 'telemetry' && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Uptime History Card */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Historical Uptime
              </span>
              <div className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums">
                {agent.uptimePct}%
              </div>
            </div>
            <div className="text-right">
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                agent.uptimePct > 99 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' :
                agent.uptimePct > 95 ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20' :
                'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
              }`}>
                {agent.uptimePct > 99 ? 'Excellent' : agent.uptimePct > 95 ? 'Stable' : 'Degraded'}
              </span>
              <p className="text-[10px] text-slate-500 mt-1">Last 20 checks</p>
            </div>
          </div>

          <div className="h-16 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={uptimeChartData}>
                <Line
                  type="stepAfter"
                  dataKey="val"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="flex justify-between items-center text-[10px] text-slate-500 font-mono">
            <span>T-20</span>
            <div className="flex gap-1">
              {(agent.uptimeHistory || []).slice(-10).map((v, i) => (
                <div key={i} className={`w-1.5 h-1.5 rounded-full ${v === 1 ? 'bg-emerald-500' : 'bg-slate-100 dark:bg-slate-800'}`} />
              ))}
            </div>
            <span>Now</span>
          </div>
        </div>

        {/* Latency History Card */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Avg Response Latency
              </span>
              <div className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums">
                {agent.avgLatencyMs > 0 ? `${agent.avgLatencyMs}ms` : 'N/A'}
              </div>
            </div>
            <div className="text-right">
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                agent.avgLatencyMs === 0 ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700' :
                agent.avgLatencyMs < 100 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' :
                agent.avgLatencyMs < 300 ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20' :
                'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
              }`}>
                {agent.avgLatencyMs === 0 ? 'Idle' : agent.avgLatencyMs < 100 ? 'Ultra-Fast' : agent.avgLatencyMs < 300 ? 'Normal' : 'Slow'}
              </span>
              <p className="text-[10px] text-slate-500 mt-1">Moving Average</p>
            </div>
          </div>

          <div className="h-16 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={latencyChartData}>
                <Line
                  type="monotone"
                  dataKey="val"
                  stroke="#6366f1"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="flex justify-between items-center text-[10px] text-slate-500 font-mono tabular-nums">
            {(() => {
              const latList = (agent.latencyHistory || []).filter((n) => typeof n === 'number' && n > 0);
              if (latList.length === 0) {
                return (
                  <>
                    <span>Peak: N/A</span>
                    <span>Current: N/A</span>
                  </>
                );
              }
              return (
                <>
                  <span>Peak: {Math.max(...latList)}ms</span>
                  <span>Current: {latList[latList.length - 1]}ms</span>
                </>
              );
            })()}
          </div>
        </div>
      </div>
      )}

      {/* Two Column Grid: Communication Gateway & Security State */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Card: Multi-Channel Gateway */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Multi-Channel Gateway
              </h3>
              <p className="text-xs text-slate-500">Active chat integrations &amp; webhooks</p>
            </div>
            <button
              onClick={() => onNavigateTab('config')}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 font-semibold"
            >
              Configure
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {activeChannels.map((channel) => (
              <div
                key={channel.name}
                className={`p-3 rounded-xl border transition-all ${
                  channel.enabled
                    ? 'bg-slate-50 dark:bg-slate-950 border-indigo-500/35'
                    : 'bg-slate-50/80 dark:bg-slate-950/60 border-slate-200/60 dark:border-slate-800/60 opacity-60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {channel.name}
                  </span>
                  {channel.enabled ? (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      Active
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">Disabled</span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 font-mono mt-1 truncate">
                  {channel.enabled ? channel.details : 'Inactive'}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right Card: Security & Memory */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Security &amp; Isolation
              </h3>
              <p className="text-xs text-slate-500">Container sandbox &amp; storage backend</p>
            </div>
            <button
              onClick={() => onNavigateTab('config')}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 font-semibold"
            >
              Edit Security
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-white">Execution Isolation</div>
                <div className="text-[11px] text-slate-500">
                  {config.security?.sandboxMode === 'docker_isolated'
                    ? 'Docker Container Sandbox (Restricted volume & network)'
                    : config.security?.sandboxMode === 'host_restricted'
                    ? 'Host Restricted Subprocess'
                    : config.security?.sandboxMode === 'read_only'
                    ? 'Read-Only Safe Mode'
                    : 'Isolation mode unavailable'}
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                {config.security?.sandboxMode?.replace('_', ' ') || 'Unknown'}
              </span>
            </div>

            <div 
              onClick={() => onNavigateTab('memory-backend')}
              className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/40 cursor-pointer transition-colors"
            >
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Brain className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>Memory Backend</span>
                  {config.storage?.memoryBackend === 'everos' && (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono">(EverOS Hybrid mRAG)</span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  {config.storage?.dbPath || 'Unavailable'}
                  {config.storage?.embeddingCacheSizeMb !== undefined
                    ? ` · ${config.storage.embeddingCacheSizeMb} MB cache`
                    : ''}
                </div>
              </div>
              <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
                config.storage?.memoryBackend === 'everos'
                  ? 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
              }`}>
                {config.storage?.memoryBackend || 'Unknown'}
              </span>
            </div>

            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-white">Security Profile File</div>
                <div className="text-[11px] text-slate-500">
                  Credential isolation &amp; token vault
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                {config.security?.securityProfileFile || 'Unavailable'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Launchpad to Other Modules */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          onClick={() => onNavigateTab('config')}
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-500/40 text-left transition-all group"
        >
          <div className="w-9 h-9 rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center mb-3 group-hover:bg-indigo-600 group-hover:text-white transition-colors">
            <Settings2 className="w-4 h-4" />
          </div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
            Configuration Schema
          </h4>
          <p className="text-xs text-slate-500 mt-1">
            Configure entire model schema, channels, memory &amp; prompts with dropdowns.
          </p>
        </button>

        <button
          onClick={() => onNavigateTab('skills')}
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-500/40 text-left transition-all group"
        >
          <div className="w-9 h-9 rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center mb-3 group-hover:bg-indigo-600 group-hover:text-white transition-colors">
            <Boxes className="w-4 h-4" />
          </div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
            Skills &amp; MCP Marketplace
          </h4>
          <p className="text-xs text-slate-500 mt-1">
            Search, install, or author new skills compatible with Hermes, OpenClaw &amp; ZeroClaw.
          </p>
        </button>

        <button
          onClick={() => onNavigateTab('mcp')}
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-500/40 text-left transition-all group"
        >
          <div className="w-9 h-9 rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center mb-3 group-hover:bg-indigo-600 group-hover:text-white transition-colors">
            <Server className="w-4 h-4" />
          </div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
            Model Context Protocol
          </h4>
          <p className="text-xs text-slate-500 mt-1">
            Connect standard MCP servers for filesystem, GitHub, databases &amp; web browsing.
          </p>
        </button>
      </div>
    </div>
  );
};

