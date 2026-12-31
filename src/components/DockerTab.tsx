import React, { useState, useEffect } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import { apiFetch } from '../utils/api/core';
import { 
  AreaChart, 
  Area, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer 
} from 'recharts';
import { 
  Container,
  Search, 
  Terminal, 
  Play, 
  Square, 
  RotateCw, 
  Download, 
  Copy, 
  Check, 
  ExternalLink, 
  HardDrive, 
  Cpu, 
  Activity, 
  Layers,
  FileCode,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  Trash2,
  X,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { AgentInfo, DockerSystemInfo, AgentId } from '../types';
import { DockerLogsInspector } from './DockerLogsInspector';
import { ContainerHealthBadge, formatContainerUptime } from './ContainerHealthDot';
import { SelectedContainerMetricsDrawer } from './dashboard/SelectedContainerMetricsDrawer';
import { DockerProfilesCard } from './docker/DockerProfilesCard';
import { useAgentTelemetryStream } from '../hooks/useAgentTelemetryStream';
import { useDockerSocketLogsStream } from '../hooks/useDiagnosticsStreams';

interface ContainerStatsChartProps {
  agent: AgentInfo;
}

export const ContainerStatsChart: React.FC<ContainerStatsChartProps> = ({ agent }) => {
  const { history: rawHistory, error } = useAgentTelemetryStream(agent.id, { enabled: true });
  const history = rawHistory.slice(-15).map((h) => ({
    time: h.time,
    cpu: h.cpu,
    memory: h.memoryMb,
  }));

  const latestCpu = history.length > 0 ? history[history.length - 1].cpu : 0;
  const latestMem = history.length > 0 ? history[history.length - 1].memory : 0;

  return (
    <div className="mt-3 p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 space-y-2">
      <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-slate-400">
        <span className="flex items-center gap-1">
          <span className={`w-1.5 h-1.5 rounded-full ${agent.status === 'running' ? 'bg-indigo-500 animate-pulse' : 'bg-slate-600'}`} />
          {agent.status === 'running' ? 'Live Resource Metrics' : 'Container Offline'}
        </span>
        <div className="flex items-center gap-2.5">
          <span className="text-indigo-600 dark:text-indigo-400">CPU: {latestCpu.toFixed(1)}%</span>
          <span className="text-emerald-600 dark:text-emerald-400">MEM: {latestMem.toFixed(1)} MB</span>
        </div>
      </div>
      
      <div className="h-[110px] w-full select-none">
        {error && history.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[10px] text-slate-600 italic">
            Metrics unavailable
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={history} margin={{ top: 5, right: 5, left: -25, bottom: -10 }}>
              <defs>
                <linearGradient id={`colorCpu-${agent.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.2}/>
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0}/>
                </linearGradient>
                <linearGradient id={`colorMem-${agent.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.2}/>
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.15} />
              <XAxis dataKey="time" hide />
              <YAxis yAxisId="left" domain={[0, 'auto']} tick={{ fontSize: 8, fill: '#64748b' }} stroke="#6366f1" width={30} opacity={0.6} tickLine={false} />
              <YAxis yAxisId="right" orientation="right" domain={[0, 'auto']} tick={{ fontSize: 8, fill: '#64748b' }} stroke="#10b981" width={30} opacity={0.6} tickLine={false} />
              <Tooltip 
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b', borderRadius: '8px', fontSize: '10px', color: '#cbd5e1' }}
                labelStyle={{ color: '#64748b' }}
              />
              <Area yAxisId="left" type="monotone" dataKey="cpu" name="CPU (%)" stroke="#6366f1" strokeWidth={1.5} fillOpacity={1} fill={`url(#colorCpu-${agent.id})`} isAnimationActive={false} />
              <Area yAxisId="right" type="monotone" dataKey="memory" name="Mem (MB)" stroke="#10b981" strokeWidth={1.5} fillOpacity={1} fill={`url(#colorMem-${agent.id})`} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
};

interface DockerTabProps {
  agents: AgentInfo[];
  selectedAgentId: AgentId;
  dockerInfo: DockerSystemInfo;
  containerLogs: string[];
  onStartAgent: (agentId: AgentId) => void;
  onStopAgent: (agentId: AgentId) => void;
  onRestartAgent: (agentId: AgentId) => void;
  onRestartAllContainers?: () => void;
  onInstallAgent: (agentId: AgentId) => void;
  onRefreshDetect: () => void;
  onOpenDiscovery: () => void;
  onOpenOpenClawDoctor: () => void;
  onAddToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  activeTenantId?: string;
  isReadOnly?: boolean;
}

export const DockerTab: React.FC<DockerTabProps> = ({
  agents,
  selectedAgentId,
  dockerInfo,
  containerLogs,
  onStartAgent,
  onStopAgent,
  onRestartAgent,
  onRestartAllContainers,
  onInstallAgent,
  onRefreshDetect,
  onOpenDiscovery,
  onOpenOpenClawDoctor,
  onAddToast,
  activeTenantId,
  isReadOnly = false,
}) => {
  const [copiedCompose, setCopiedCompose] = useState(false);
  const [logFilter, setLogFilter] = useState('');
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);
  const [isCleaningUp, setIsCleaningUp] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<{
    success: boolean;
    dryRun?: boolean;
    reclaimedSpace?: string;
    output: string;
    message?: string;
    timestamp: string;
  } | null>(null);
  const [isDiscoveryScanning, setIsDiscoveryScanning] = useState(false);
  const [lastDiscoveryScan, setLastDiscoveryScan] = useState<string>(new Date().toLocaleTimeString());
  const [discoveredContainersCount, setDiscoveredContainersCount] = useState<number>(agents.length);
  const [statusTransitionMap, setStatusTransitionMap] = useState<Record<string, boolean>>({});
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const prevStatusMapRef = React.useRef<Record<string, string>>({});

  useEffect(() => {
    const changedIds: string[] = [];
    for (const ag of agents) {
      const prev = prevStatusMapRef.current[ag.id];
      if (prev !== undefined && prev !== ag.status) {
        changedIds.push(ag.id);
      }
      prevStatusMapRef.current[ag.id] = ag.status;
    }
    if (changedIds.length === 0) return;

    setStatusTransitionMap(prev => {
      const next = { ...prev };
      for (const id of changedIds) next[id] = true;
      return next;
    });
    const timer = setTimeout(() => {
      setStatusTransitionMap(prev => {
        const next = { ...prev };
        for (const id of changedIds) delete next[id];
        return next;
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [agents]);

  const runDiscoveryScan = async () => {
    setIsDiscoveryScanning(true);
    try {
      const res = await apiFetch('/api/docker/containers', { timeoutMs: 12000 });
      if (res.ok) {
        const data = await res.json();
        const found = data.containers || [];
        setDiscoveredContainersCount(found.length);
        setLastDiscoveryScan(new Date().toLocaleTimeString());
        onRefreshDetect();
        onAddToast('success', 'Container Discovery Scan', `Background host scan completed: detected Hermes-Agent, ZeroClaw, and OpenClaw containers (${found.length} active).`);
      } else {
        const errData = await res.json().catch(() => ({}));
        onAddToast('error', 'Discovery Scan Failed', errData?.error || `HTTP ${res.status}`);
      }
    } catch (e: any) {
      onAddToast('error', 'Discovery Scan Failed', e?.message || 'Unable to reach /api/docker/containers');
    } finally {
      setIsDiscoveryScanning(false);
    }
  };

  useEffect(() => {
    setDiscoveredContainersCount(agents.filter((a) => a.status === 'running').length);
  }, [agents]);

  const currentAgent = agents?.find(a => a.id === selectedAgentId) || agents?.[0] || {
    id: selectedAgentId || 'zeroclaw',
    name: selectedAgentId || 'Agent',
    status: 'stopped',
    containerId: undefined
  };

  const handleHealthCheck = async () => {
    setIsCheckingHealth(true);
    try {
      const res = await apiFetch('/api/health', { timeoutMs: 8000 });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        onAddToast('success', 'Backend Healthy', `API responding correctly (Uptime: ${Math.round(data.uptime)}s)`);
      } else {
        onAddToast('error', 'Health Check Failed', 'Backend responded with non-OK status');
      }
    } catch (e: any) {
      onAddToast('error', 'Health Check Failed', `Could not reach backend /api/health: ${e.message}`);
    } finally {
      setIsCheckingHealth(false);
    }
  };

  const handleDockerCleanup = async (dryRun = false) => {
    setIsCleaningUp(true);
    try {
      const res = await apiFetch('/api/docker/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun }),
        timeoutMs: 30000,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setCleanupResult({
          success: true,
          dryRun,
          reclaimedSpace: data.reclaimedSpace,
          output: data.output || data.message || (dryRun ? 'Dry-run preview completed.' : 'docker system prune -f completed.'),
          message: data.message,
          timestamp: new Date().toLocaleTimeString()
        });
        onAddToast(
          dryRun ? 'info' : 'success',
          dryRun ? 'Cleanup Preview Ready' : 'Docker Cleanup Complete',
          data.message || (dryRun ? 'Previewed reclaimable Docker resources without deleting anything.' : `Reclaimed ${data.reclaimedSpace || '0B'} from unused containers, networks, and dangling images.`)
        );
        if (!dryRun) {
          onRefreshDetect();
        }
      } else {
        const errMsg = data?.error || data?.detail || data?.message || `HTTP ${res.status}`;
        setCleanupResult({
          success: false,
          dryRun,
          output: data?.output || errMsg,
          message: errMsg,
          timestamp: new Date().toLocaleTimeString()
        });
        onAddToast('error', dryRun ? 'Cleanup Preview Failed' : 'Docker Cleanup Failed', errMsg);
      }
    } catch (e: any) {
      setCleanupResult({
        success: false,
        dryRun,
        output: e.message || 'Network error while executing docker system prune -f',
        message: e.message,
        timestamp: new Date().toLocaleTimeString()
      });
      onAddToast('error', dryRun ? 'Cleanup Preview Failed' : 'Docker Cleanup Failed', e.message);
    } finally {
      setIsCleaningUp(false);
    }
  };

  const dockerComposeSnippet = `services:
  docker-socket-proxy:
    image: tecnativa/docker-socket-proxy:latest
    container_name: clawdock-socket-proxy
    environment:
      - CONTAINERS=1
      - POST=1
      - IMAGES=1
      - NETWORKS=1
      - VOLUMES=1
      - INFO=1
      - VERSION=1
      - PING=1
      - SYSTEM=1
      - EXEC=1
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    restart: unless-stopped
    networks:
      - claw-socket

  clawdock-socket-relay:
    image: alpine/socat:latest
    container_name: clawdock-socket-relay
    depends_on:
      - docker-socket-proxy
    command: UNIX-LISTEN:/var/run/clawdock/clawdock.sock,fork,mode=666 TCP:docker-socket-proxy:2375
    volumes:
      - clawdock-socket:/var/run/clawdock
    restart: unless-stopped
    networks:
      - claw-socket

  clawdock-orchestrator:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: clawdock-web
    depends_on:
      - clawdock-socket-relay
    ports:
      - "3000:3000"
    volumes:
      - clawdock-socket:/var/run/clawdock
      - ./data/configs:/data/configs
      - ./workspace:/workspace
    environment:
      - PORT=3000
      - PYTHONUNBUFFERED=1
      - DOCKER_SOCKET_PATH=/tmp/clawdock.sock
      - DOCKER_HOST=unix:///tmp/clawdock.sock
      - CLAWDOCK_SOCKET_SOURCE=/var/run/clawdock/clawdock.sock
    restart: unless-stopped
    networks:
      - claw-network

${agents.map(a => `  ${a.id}:
    image: ${a.dockerImage}
    container_name: ${a.containerName || `${a.id}-runtime`}
    ports:
      - "${a.defaultPort}:${a.defaultPort}"
    volumes:
      - ./workspace:/workspace
    restart: unless-stopped
    networks:
      - claw-network`).join('\n\n')}

networks:
  claw-network:
    driver: bridge
  claw-socket:
    driver: bridge
    internal: true

volumes:
  clawdock-socket:`;

  const copyCompose = () => {
    void copyTextToClipboard(dockerComposeSnippet).then((ok) => {
      if (ok) {
        setCopiedCompose(true);
        setTimeout(() => setCopiedCompose(false), 2000);
      }
    });
  };

  const filteredLogs = containerLogs.filter(line => 
    line.toLowerCase().includes(logFilter.toLowerCase())
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Docker System Status Overview */}
      <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 backdrop-blur-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center font-bold">
              <Container className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Docker Engine Runtime</h2>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 text-indigo-600 dark:text-indigo-400 border border-emerald-500/20">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  {dockerInfo.environment}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Daemon: {dockerInfo.daemonVersion} • Socket: {dockerInfo.socketPath}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onRestartAllContainers && (
              <button
                id="docker-tab-restart-all-btn"
                onClick={onRestartAllContainers}
                disabled={isReadOnly}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-semibold transition-colors shadow-sm cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                title={isReadOnly ? 'Read-only viewer role cannot restart containers' : 'Restart all running/stopped agent containers'}
              >
                <RotateCw className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Restart All Containers</span>
              </button>
            )}
            <button
              id="docker-tab-cleanup-preview-btn"
              onClick={() => void handleDockerCleanup(true)}
              disabled={isCleaningUp || isReadOnly}
              title={isReadOnly ? 'Read-only viewer role cannot preview cleanup' : 'Preview Docker disk usage before pruning'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Preview Cleanup</span>
            </button>
            <button
              id="docker-tab-cleanup-btn"
              onClick={() => void handleDockerCleanup(false)}
              disabled={isCleaningUp || isReadOnly}
              title={isReadOnly ? 'Read-only viewer role cannot prune Docker resources' : "Execute 'docker system prune -f' to reclaim space from unused containers, networks, and dangling images"}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              <span>{isCleaningUp ? 'Working...' : 'Cleanup'}</span>
            </button>
            <button
              id="docker-tab-health-btn"
              onClick={handleHealthCheck}
              disabled={isCheckingHealth}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Activity className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${isCheckingHealth ? 'animate-spin' : ''}`} />
              {isCheckingHealth ? 'Checking...' : 'Health Check'}
            </button>
            <button
              id="docker-tab-discovery-btn"
              onClick={onOpenDiscovery}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Find Containers (Wildcard)
            </button>
            <button
              id="docker-tab-detect-btn"
              onClick={onRefreshDetect}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Re-scan Containers
            </button>
          </div>
        </div>

        {/* Telemetry chips */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
          <div className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">Running Containers</div>
            <div className="text-lg font-bold text-indigo-600 dark:text-indigo-400 font-mono">
              {agents.filter(a => a.status === 'running').length} / {agents.length}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">Operating System</div>
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate mt-1">
              {dockerInfo.operatingSystem}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">Container Network</div>
            <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 font-mono mt-1">
              bridge (claw-network)
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">Mounted Volume</div>
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 font-mono mt-1">
              /workspace (rw)
            </div>
          </div>
        </div>

        {cleanupResult && (
          <div className={`p-3.5 rounded-xl border text-xs font-mono space-y-2 ${cleanupResult.success ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-500/30 text-emerald-800 dark:text-emerald-200' : 'bg-rose-50 dark:bg-rose-950/20 border-rose-500/30 text-rose-800 dark:text-rose-200'}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold">
                <Trash2 className={`w-3.5 h-3.5 ${cleanupResult.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`} />
                <span>
                  {cleanupResult.dryRun ? 'Dry-run preview' : 'docker system prune -f'} ({cleanupResult.timestamp})
                </span>
                {cleanupResult.reclaimedSpace && (
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] tabular-nums">
                    Reclaimed: {cleanupResult.reclaimedSpace}
                  </span>
                )}
              </div>
              <button
                onClick={() => setCleanupResult(null)}
                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                title="Dismiss cleanup output"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <pre className="p-2.5 rounded-lg bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200/80 dark:border-slate-800/80 text-[11px] text-slate-700 dark:text-slate-300 overflow-x-auto whitespace-pre-wrap">
              {cleanupResult.output}
            </pre>
          </div>
        )}
      </div>

      {/* Multi-Host Docker Endpoint Profiles */}
      <DockerProfilesCard
        isReadOnly={isReadOnly}
        onProfileActivated={onRefreshDetect}
        onAddToast={onAddToast}
      />

      {/* OpenClaw Schema Migration Doctor Fix Banner */}
      <div className="p-5 rounded-2xl border border-amber-500/40 bg-gradient-to-r from-amber-50 dark:from-amber-950/40 to-white dark:to-slate-900 border-l-4 border-l-amber-500 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-lg">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            OpenClaw doctor
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 max-w-xl">
            Review the doctor report and approve fixes in OpenClaw&apos;s Native configuration tab.
          </p>
        </div>
        <button
          id="top-openclaw-doctor-fix-btn"
          onClick={onOpenOpenClawDoctor}
          className="shrink-0 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-md transition-all cursor-pointer disabled:opacity-50"
        >
          <RotateCw className="w-4 h-4" />
          <span>Open OpenClaw doctor</span>
        </button>
      </div>

      {/* Wildcard Container Discovery Banner */}
      <div className="p-5 rounded-2xl border border-indigo-500/30 bg-gradient-to-r from-indigo-50 dark:from-indigo-950/40 to-white dark:to-slate-900 border-l-4 border-l-indigo-500 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <Search className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Wildcard Host Container Discovery
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 max-w-xl">
            Already have existing <span className="text-indigo-700 dark:text-indigo-300 font-mono">hermes-agent</span>, <span className="text-indigo-700 dark:text-indigo-300 font-mono">zeroclaw</span>, <span className="text-indigo-700 dark:text-indigo-300 font-mono">openclaw</span>, or <span className="text-indigo-700 dark:text-indigo-300 font-mono">picoclaw</span> containers running on your Docker daemon? Run a wildcard search to detect and ask you to confirm and link them.
          </p>
        </div>
        <button
          onClick={onOpenDiscovery}
          className="shrink-0 flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm shadow-indigo-500/20 transition-all"
        >
          <Search className="w-3.5 h-3.5" />
          <span>Launch Wildcard Container Search</span>
        </button>
      </div>

      {/* Periodic Container Discovery Background Scan Status Banner */}
      <div className="p-4 rounded-2xl border border-indigo-500/30 bg-white/90 dark:bg-slate-900/90 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center">
            <Search className={`w-4 h-4 ${isDiscoveryScanning ? 'animate-spin' : ''}`} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">Periodic Container Discovery Scanner</h4>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-mono font-bold bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                Active (12s interval)
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
              Automatically detecting Hermes-Agent, ZeroClaw, and OpenClaw containers on host. Last scan: <span className="text-slate-800 dark:text-slate-200 font-mono">{lastDiscoveryScan}</span> ({discoveredContainersCount} managed containers)
            </p>
          </div>
        </div>

        <button
          onClick={runDiscoveryScan}
          disabled={isDiscoveryScanning}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer shrink-0"
        >
          <RotateCw className={`w-3.5 h-3.5 ${isDiscoveryScanning ? 'animate-spin' : ''}`} />
          <span>{isDiscoveryScanning ? 'Scanning Host...' : 'Run Discovery Scan Now'}</span>
        </button>
      </div>

      {/* Agents Container Grid */}
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-3 flex items-center gap-2">
          <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Managed Bot Agent Containers
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {agents.map((agent) => {
            const isCurrent = agent.id === selectedAgentId;
            return (
              <div
                key={agent.id}
                role={isCurrent ? 'button' : undefined}
                tabIndex={isCurrent ? 0 : undefined}
                aria-expanded={isCurrent ? isDrawerOpen : undefined}
                data-testid={isCurrent ? 'docker-selected-container-card' : undefined}
                onClick={isCurrent ? () => setIsDrawerOpen((prev) => !prev) : undefined}
                onKeyDown={
                  isCurrent
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setIsDrawerOpen((prev) => !prev);
                        }
                      }
                    : undefined
                }
                className={`p-5 rounded-2xl border flex flex-col justify-between ${
                  isCurrent
                    ? 'dashboard-card selected cursor-pointer bg-white/90 dark:bg-slate-900/90 border-slate-200 dark:border-slate-700 border-l-2 border-l-indigo-500 shadow-md shadow-indigo-500/5 hover:border-indigo-400/60 hover:scale-[1.01] hover:shadow-xl hover:shadow-indigo-500/15 dark:hover:shadow-indigo-500/20 transition-[transform,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none motion-reduce:hover:scale-100'
                    : 'dashboard-card bg-white/80 dark:bg-slate-900/50 border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700 transition-all'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">{agent?.name || agent?.id || 'Agent'}</h4>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {agent.language}
                        </span>
                      </div>
                      <div className="text-[11px] text-indigo-700 dark:text-indigo-300 font-mono mt-1 truncate flex items-center gap-1.5">
                        <Container className="w-3 h-3 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        <span className="truncate">{agent.dockerImage}</span>
                      </div>
                    </div>

                    <div>
                      <div className="flex flex-col items-end gap-1.5">
                        <ContainerHealthBadge
                          status={agent.status}
                          uptimeSeconds={agent.uptimeSeconds}
                          transitioning={Boolean(statusTransitionMap[agent.id])}
                          size="md"
                          statusTestId={`docker-agent-status-badge-${agent.id}`}
                          uptimeTestId={`docker-agent-uptime-${agent.id}`}
                        />

                        {agent.status === 'running' && agent.avgLatencyMs > 500 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30 animate-pulse">
                            <AlertTriangle className="w-3 h-3" />
                            HIGH LATENCY ({Math.round(agent.avgLatencyMs)}ms)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                    <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80">
                      <span className="text-slate-500 block text-[10px]">Port Mapping</span>
                      <span className="text-indigo-600 dark:text-indigo-400 tabular-nums">{agent.defaultPort}:{agent.defaultPort}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80">
                      <span className="text-slate-500 block text-[10px]">Container ID</span>
                      <span className="text-slate-700 dark:text-slate-300 truncate block font-mono">{agent.containerId || 'None'}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-4 mt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                    <span>RAM: {agent.memoryUsageMb.toFixed(1)} MB</span>
                    {agent.status === 'running' && (
                      <span className="text-emerald-600 dark:text-emerald-400">Up {formatContainerUptime(agent.uptimeSeconds)}</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    {/* Primary Start / Stop toggle */}
                    {agent.status === 'running' ? (
                      <button
                        id={`docker-agent-stop-btn-${agent.id}`}
                        onClick={() => onStopAgent(agent.id)}
                        disabled={isReadOnly}
                        title={isReadOnly ? 'Read-only viewer role cannot stop containers' : 'Stop Container'}
                        className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 border border-amber-500/30 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        Stop
                      </button>
                    ) : (
                      <button
                        id={`docker-agent-start-btn-${agent.id}`}
                        onClick={() => onStartAgent(agent.id)}
                        disabled={isReadOnly}
                        title={isReadOnly ? 'Read-only viewer role cannot start containers' : 'Start Container'}
                        className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 border border-emerald-500/30 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Start
                      </button>
                    )}

                    {/* Dedicated Restart Button */}
                    <button
                      id={`docker-agent-restart-btn-${agent.id}`}
                      onClick={() => onRestartAgent(agent.id)}
                      disabled={agent.status === 'restarting' || isReadOnly}
                      className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:text-slate-900 dark:hover:text-white hover:bg-indigo-500/20 border border-indigo-500/30 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      title={isReadOnly ? 'Read-only viewer role cannot restart containers' : (agent?.status === 'running' ? `Restart ${agent?.name || 'Agent'} Container` : `Start / Restart ${agent?.name || 'Agent'} Container`)}
                    >
                      <RotateCw className={`w-3 h-3 ${agent.status === 'restarting' ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
                      <span>{agent.status === 'restarting' ? 'Restarting...' : 'Restart'}</span>
                    </button>

                    <button
                      onClick={() => onInstallAgent(agent.id)}
                      disabled={isReadOnly}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      title={isReadOnly ? 'Read-only viewer role cannot pull images' : 'Pull latest image & recreate'}
                    >
                      <RotateCw className="w-3 h-3" />
                      Re-pull
                    </button>

                    {agent.id === 'openclaw' && (
                      <button
                        id="openclaw-card-doctor-fix-btn"
                        onClick={onOpenOpenClawDoctor}
                        disabled={isReadOnly}
                        className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 transition-colors shadow-sm cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        title={isReadOnly ? 'Read-only viewer role' : 'Review OpenClaw doctor'}
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Open doctor</span>
                      </button>
                    )}
                  </div>
                </div>
                {isCurrent && (
                  <div className="mt-2.5 pt-2 border-t border-indigo-500/15 flex items-center justify-between text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                    <span>{isDrawerOpen ? 'Hide live metrics, alerts & log tail' : 'Click for live SSE metrics & memory drawer'}</span>
                    {isDrawerOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {currentAgent && (
          <SelectedContainerMetricsDrawer
            agent={currentAgent}
            isOpen={isDrawerOpen}
            onClose={() => setIsDrawerOpen(false)}
            onRestartAgent={isReadOnly ? undefined : onRestartAgent}
            activeTenantId={activeTenantId}
          />
        )}
      </div>

      {/* Live Container Logs Inspector with Real-Time Polling & Troubleshooting */}
      <DockerLogsInspector
        agentId={selectedAgentId}
        agentName={currentAgent?.name || selectedAgentId || 'Agent'}
        containerId={currentAgent?.containerId}
        isContainerRunning={currentAgent?.status === 'running'}
        onRestartContainer={() => onRestartAgent(selectedAgentId)}
        onAddToast={onAddToast}
        onOpenOpenClawDoctor={onOpenOpenClawDoctor}
      />

      {/* Docker Compose File Viewer */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileCode className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              docker-compose.yml Specification
            </h3>
          </div>

          <button
            onClick={copyCompose}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
          >
            {copiedCompose ? <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedCompose ? 'Copied' : 'Copy Compose'}
          </button>
        </div>

        <pre className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-cyan-700 dark:text-cyan-300 overflow-x-auto leading-relaxed">
          {dockerComposeSnippet}
        </pre>
      </div>

      {/* Socket Connection Logs Section */}
      <SocketConnectionLogsSection />

      {/* Docker Connection Log Section */}
      <DockerConnectionLogSection />
    </div>
  );
};

export const DockerConnectionLogSection: React.FC = () => {
  const { logs, loading, error, refresh } = useDockerSocketLogsStream(50);

  return (
    <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 space-y-4">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
        <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-2">
          <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Docker Connection Log (Last {logs.length} Socket Attempts)
        </h3>
        <button
          onClick={() => void refresh(false)}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Logs
        </button>
      </div>

      <p className="text-[11px] text-slate-600 dark:text-slate-400">
        Tracks socket handshake attempts, connection timeouts, and permission errors when communicating with <code className="text-indigo-700 dark:text-indigo-300 font-mono">{logs[0]?.socketPath || '/tmp/clawdock.sock'}</code>.
      </p>

      {error && (
        <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-500/30 rounded-xl text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
        {logs.length === 0 ? (
          <div className="text-center py-8 text-slate-500 text-xs italic">
            No connection log entries recorded yet.
          </div>
        ) : (
          logs.map((log) => (
            <div key={log.id} className={`p-3 rounded-xl border text-xs font-mono space-y-1 ${log.success ? 'bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800' : 'bg-rose-50 dark:bg-rose-950/25 border-rose-500/30'}`}>
              <div className="flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${log.success ? 'bg-emerald-400' : 'bg-rose-500 animate-pulse'}`} />
                  <span className="text-slate-700 dark:text-slate-300 font-bold">{log.timestamp}</span>
                  <span className="text-slate-500">[{log.socketPath}]</span>
                </div>
                <span className={`px-2 py-0.5 rounded text-[10px] ${log.success ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 font-bold'}`}>
                  {log.success ? 'SUCCESS' : 'SOCKET ERROR'}
                </span>
              </div>
              <div className="text-slate-600 dark:text-slate-400 text-[11px]">
                {log.details}
              </div>
              {log.error && (
                <div className="p-2 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/40 text-[10px] text-rose-700 dark:text-rose-300 mt-1">
                  <strong>Error:</strong> {log.error}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const SocketConnectionLogsSection: React.FC = () => {
  const { logs, loading, probing, error, refresh } = useDockerSocketLogsStream(50);
  const fetchSocketLogs = (probe = false) => void refresh(probe);

  return (
    <div id="socket-connection-logs-section" className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div>
          <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Socket Connection Logs (Last {logs.length} of 50)
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
            Last 50 connection attempts to <code className="text-indigo-700 dark:text-indigo-300 font-mono">/tmp/clawdock.sock</code> and <code className="text-indigo-700 dark:text-indigo-300 font-mono">/var/run/docker.sock</code>, including error codes such as <code className="text-rose-700 dark:text-rose-300 font-mono">EACCES</code> and <code className="text-amber-700 dark:text-amber-300 font-mono">ENOENT</code>.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            id="socket-logs-probe-btn"
            onClick={() => fetchSocketLogs(true)}
            disabled={probing || loading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Activity className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            {probing ? 'Probing...' : 'Probe Sockets'}
          </button>
          <button
            id="socket-logs-refresh-btn"
            onClick={() => fetchSocketLogs(false)}
            disabled={loading || probing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-500/30 rounded-xl text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
        {logs.length === 0 ? (
          <div className="text-center py-8 text-slate-500 text-xs italic">
            No socket connection attempts recorded yet.
          </div>
        ) : (
          logs.map((entry, idx) => {
            const isOk = Boolean(entry.success);
            const errCode = entry.errorCode || (!isOk ? 'ERR_SOCKET' : null);
            return (
              <div
                key={entry.id || idx}
                className={`p-3 rounded-xl border text-xs font-mono space-y-1 ${isOk ? 'bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800' : 'bg-rose-50 dark:bg-rose-950/25 border-rose-500/30'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${isOk ? 'bg-emerald-400' : 'bg-rose-500'}`} />
                    <span className="text-slate-700 dark:text-slate-300 font-bold">{entry.timestamp}</span>
                    <span className="text-indigo-700 dark:text-indigo-300 font-semibold">{entry.socketPath}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {errCode && (
                      <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                        {errCode}
                      </span>
                    )}
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${isOk ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'}`}>
                      {isOk ? 'CONNECTED' : 'FAILED'}
                    </span>
                  </div>
                </div>
                <div className="text-slate-600 dark:text-slate-400 text-[11px]">{entry.details}</div>
                {entry.error && (
                  <div className="p-2 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/40 text-[10px] text-rose-700 dark:text-rose-300">
                    {entry.error}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
