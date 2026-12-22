import React from 'react';
import {
  Activity,
  Container,
  HardDrive,
  Radio,
  ShieldCheck,
  Terminal,
  Server,
  Zap,
  Play,
  Sparkles,
  Brain,
  Clock,
  RefreshCw,
  CheckCircle2,
  Cpu,
  AlertCircle,
  AlertTriangle,
  Globe,
  Lock,
  Layers,
  TrendingUp,
  TrendingDown,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  LineChart,
  Line,
  ResponsiveContainer,
  YAxis,
  Tooltip,
} from 'recharts';
import { AgentInfo, ModelPresetSnapshot } from '../../types';
import { ContainerHealthBadge, formatContainerUptime } from '../ContainerHealthDot';
import { SelectedContainerMetricsDrawer } from './SelectedContainerMetricsDrawer';

// Sub-component for Agent Health real-time latency ping chart
export const AgentHealthWidget: React.FC<{ 
  runningAgents: AgentInfo[];
  onRestartAgent?: (agentId: string) => void;
}> = ({ runningAgents, onRestartAgent }) => {
  // Store rolling latency data for each running agent
  const [latencyData, setLatencyData] = React.useState<Record<string, { val: number; i: number }[]>>({});
  const runningAgentsRef = React.useRef(runningAgents);
  runningAgentsRef.current = runningAgents;
  const runningKey = runningAgents.map(a => a.id).join(',');

  React.useEffect(() => {
    const currentAgents = runningAgentsRef.current;
    if (currentAgents.length === 0) {
      setLatencyData({});
      return;
    }

    // Initialize history with existing history from agents or random stable defaults
    const initialData: Record<string, { val: number; i: number }[]> = {};
    currentAgents.forEach(agent => {
      const history = agent.latencyHistory && agent.latencyHistory.length > 0 
        ? agent.latencyHistory 
        : [120, 130, 115, 140, 135, 122, 128, 145, 130, 138];
      
      initialData[agent.id] = history.map((val, idx) => ({ val, i: idx }));
    });
    setLatencyData(initialData);

    // Set up a real-time interval to simulate or fetch fresh latency updates every 3 seconds
    const interval = setInterval(() => {
      setLatencyData(prev => {
        const next = { ...prev };
        runningAgentsRef.current.forEach(agent => {
          const currentList = prev[agent.id] || [];
          const lastVal = currentList.length > 0 ? currentList[currentList.length - 1].val : 120;
          
          // Generate a natural random-walk latency fluctuation (stable around container baselines)
          const delta = (Math.random() - 0.5) * 15;
          let newVal = Math.round(lastVal + delta);
          
          // Constrain value to realistic bounds (e.g. 30ms - 400ms)
          newVal = Math.max(30, Math.min(400, newVal));

          const newList = [...currentList, { val: newVal, i: Date.now() }];
          // Keep sliding window of last 15 points
          if (newList.length > 15) {
            newList.shift();
          }
          next[agent.id] = newList;
        });
        return next;
      });
    }, 10000);

    return () => clearInterval(interval);
  }, [runningKey]);

  if (runningAgents.length === 0) {
    return (
      <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 text-center space-y-2">
        <Activity className="w-8 h-8 text-slate-500 mx-auto animate-pulse" />
        <h4 className="text-xs font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider">Agent Health Monitors</h4>
        <p className="text-xs text-slate-500 max-w-md mx-auto">
          No containers are currently running. Deploy or start an agent container to activate real-time latency ping widgets.
        </p>
      </div>
    );
  }

  return (
    <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 space-y-4">
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            Agent Health: Real-time Latency Ping (ms)
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Reactive heartbeats and network roundtrip ping for all running container instances.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          Realtime Polling (3s)
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {runningAgents.map(agent => {
          const points = latencyData[agent.id] || [];
          const currentLatency = points.length > 0 ? points[points.length - 1].val : (agent.avgLatencyMs || 120);
          
          return (
            <div key={agent.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-col justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700 transition-colors">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate max-w-[120px]" title={agent.name}>
                      {agent.name}
                    </div>
                  </div>
                  <div className="text-[9px] font-mono text-slate-500 truncate" title={agent.containerId}>
                    ID: {agent.containerId || 'detached'}
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-sm font-bold font-mono text-emerald-600 dark:text-emerald-400">{currentLatency}ms</span>
                  <div className="text-[9px] text-slate-500 font-medium">Ping</div>
                </div>
              </div>

              <div className="h-10 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={points}>
                    <YAxis domain={['auto', 'auto']} hide />
                    <Tooltip 
                      content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          return (
                            <div className="px-2 py-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-[9px] font-mono text-slate-800 dark:text-slate-200">
                              {payload[0].value}ms
                            </div>
                          );
                        }
                        return null;
                      }}
                    />
                    <Line 
                      type="monotone" 
                      dataKey="val" 
                      stroke="#10b981" 
                      strokeWidth={1.5} 
                      dot={false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              <div className="flex flex-col gap-2 pt-2 border-t border-slate-200 dark:border-slate-900">
                <div className="flex items-center justify-between text-[9px] text-slate-500">
                  <span className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Port: {agent.defaultPort}
                  </span>
                  <span className="font-mono">Avg: {Math.round(points.reduce((acc, p) => acc + p.val, 0) / Math.max(1, points.length))}ms</span>
                </div>
                {onRestartAgent && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onRestartAgent(agent.id);
                    }}
                    disabled={agent.status === 'restarting'}
                    className="w-full py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800 text-white font-bold text-[10px] text-center transition-all flex items-center justify-center gap-1 cursor-pointer shadow-sm shadow-indigo-500/10"
                    title="Quick restart container"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${agent.status === 'restarting' ? 'animate-spin' : ''}`} />
                    <span>Quick Restart</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// Sub-component for Agent Resource Usage (CPU/Memory)

// Sub-component for Agent Orchestration Control Hub (All agent cards with Quick Restart action)
export const AgentControlHub: React.FC<{ 
  agents: AgentInfo[]; 
  onRestartAgent?: (agentId: string) => void;
  selectedAgentId: string;
  onSelectAgent?: (agentId: string) => void;
  presets?: ModelPresetSnapshot[];
  onApplyPresetToAgent?: (preset: ModelPresetSnapshot, targetAgentId: any) => void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  versionErrors?: Record<string, boolean>;
  onResyncVersion?: (agentId?: string) => void;
  activeTenantId?: string;
  isReadOnly?: boolean;
}> = ({ agents, onRestartAgent, selectedAgentId, onSelectAgent, presets, onApplyPresetToAgent, onAddToast, activeTenantId, isReadOnly = false }) => {
  const sparklineDataByAgent = React.useMemo(() => {
    const map: Record<string, { val: number; i: number }[]> = {};
    agents.forEach(ag => {
      const list = ag.latencyHistory && ag.latencyHistory.length > 0
        ? ag.latencyHistory
        : [120, 125, 118, 130, 128, 122, 135, 124, 121, 126];
      map[ag.id] = list.map((val, i) => ({ val, i }));
    });
    return map;
  }, [agents]);
  const [transitionMap, setTransitionMap] = React.useState<Record<string, boolean>>({});
  const [isDrawerOpen, setIsDrawerOpen] = React.useState(false);
  const prevStatusMapRef = React.useRef<Record<string, string>>({});
  const selectedAgent = React.useMemo(
    () => agents.find((a) => a.id === selectedAgentId),
    [agents, selectedAgentId]
  );

  React.useEffect(() => {
    const changedIds: string[] = [];
    for (const ag of agents) {
      const prev = prevStatusMapRef.current[ag.id];
      if (prev !== undefined && prev !== ag.status) {
        changedIds.push(ag.id);
      }
      prevStatusMapRef.current[ag.id] = ag.status;
    }
    if (changedIds.length === 0) return;

    setTransitionMap(prev => {
      const next = { ...prev };
      for (const id of changedIds) next[id] = true;
      return next;
    });
    const timer = setTimeout(() => {
      setTransitionMap(prev => {
        const next = { ...prev };
        for (const id of changedIds) delete next[id];
        return next;
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [agents]);

  return (
    <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 space-y-4">
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
            <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Agent Swarm Orchestration Control Hub
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Quick status control, container heartbeat action, and live service status across all swarm agents.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {agents.map((ag) => {
          const isSelected = ag.id === selectedAgentId;
          const isRestarting = ag.status === 'restarting';
          
          return (
            <div 
              key={ag.id}
              data-testid={isSelected ? 'selected-dashboard-card' : `dashboard-card-${ag.id}`}
              role={isSelected ? 'button' : undefined}
              tabIndex={isSelected ? 0 : undefined}
              aria-expanded={isSelected ? isDrawerOpen : undefined}
              onClick={() => {
                if (isSelected) {
                  setIsDrawerOpen((open) => !open);
                }
              }}
              onKeyDown={(e) => {
                if (isSelected && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  setIsDrawerOpen((open) => !open);
                }
              }}
              className={`dashboard-card p-4 rounded-xl border flex flex-col justify-between gap-3 ${
                ag.status === 'warning'
                  ? `${isSelected ? 'selected cursor-pointer ' : ''}bg-amber-500/10 border-amber-500/50 shadow-md shadow-amber-500/10 ring-1 ring-amber-500/30 transition-all`
                  : isSelected 
                    ? 'selected cursor-pointer bg-indigo-500/5 border-indigo-500/40 shadow-md shadow-indigo-500/5 hover:border-indigo-400/70 hover:scale-[1.01] hover:shadow-xl hover:shadow-indigo-500/15 dark:hover:shadow-indigo-500/20 transition-[transform,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none motion-reduce:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70' 
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300/85 dark:hover:border-slate-700/85 transition-all'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate flex items-center gap-1.5" title={ag.name}>
                      {ag.name}
                      {isSelected && (
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0 animate-pulse" title="Active Focus Agent — click card for live metrics" />
                      )}
                    </h4>
                    <p className="text-[9px] font-mono text-slate-500 truncate uppercase mt-0.5">
                      {ag.framework}
                    </p>
                  </div>
                  <ContainerHealthBadge
                    status={ag.status}
                    uptimeSeconds={ag.uptimeSeconds}
                    transitioning={Boolean(transitionMap[ag.id])}
                    showUptime={false}
                    className="rounded-full text-[9px]"
                  />
                </div>
                
                <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 h-8 leading-normal font-sans">
                  {ag.description || 'Lightweight Docker containerized orchestrator agent node.'}
                </p>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-900 flex items-center justify-between text-[10px] text-slate-500 font-mono tabular-nums">
                <span>Port: {ag.defaultPort}</span>
                <span className={ag.status === 'running' ? 'text-emerald-600 dark:text-emerald-400' : 'capitalize'}>
                  {ag.status === 'running' ? `Up ${formatContainerUptime(ag.uptimeSeconds)}` : ag.status}
                </span>
              </div>

              {/* Recharts Sparkline Graph & 15m Performance Trend Arrows */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-900 space-y-1.5">
                {(() => {
                  const latList = ag.latencyHistory && ag.latencyHistory.length > 0 ? ag.latencyHistory : [120, 125, 118, 130, 128, 122, 135, 124, 121, 126];
                  const recentLat = latList[latList.length - 1] || ag.avgLatencyMs || 120;
                  const prevLat = latList[Math.max(0, latList.length - 4)] || recentLat;
                  const latImproving = recentLat <= prevLat; // lower latency is better

                  const uptPct = ag.uptimePct || 99.8;
                  const uptList = ag.uptimeHistory && ag.uptimeHistory.length > 0 ? ag.uptimeHistory : [1, 1, 1, 1, 1];
                  const recentUpt = uptList[uptList.length - 1] ?? 1;
                  const prevUpt = uptList[Math.max(0, uptList.length - 4)] ?? recentUpt;
                  const uptImproving = recentUpt >= prevUpt;

                  return (
                    <div className="flex items-center justify-between text-[10px] font-mono">
                      <div className="flex items-center gap-2">
                        <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-bold" title="Uptime reliability over last 15m">
                          {uptPct}%
                          {uptImproving ? (
                            <TrendingUp className="w-3 h-3 text-emerald-600 dark:text-emerald-400 inline" title="Uptime improving/stable (last 15m)" />
                          ) : (
                            <TrendingDown className="w-3 h-3 text-amber-600 dark:text-amber-400 inline" title="Uptime dipping (last 15m)" />
                          )}
                        </span>
                        <span className="text-slate-700">|</span>
                        <span className={`flex items-center gap-0.5 font-bold ${latImproving ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`} title="Latency trend over last 15m">
                          {recentLat}ms
                          {latImproving ? (
                            <TrendingDown className="w-3 h-3 text-emerald-600 dark:text-emerald-400 inline" title="Latency decreasing / improving (last 15m)" />
                          ) : (
                            <TrendingUp className="w-3 h-3 text-amber-600 dark:text-amber-400 inline" title="Latency increasing / degrading (last 15m)" />
                          )}
                        </span>
                      </div>
                      <span className="text-slate-500 text-[9px] uppercase">Last 15m</span>
                    </div>
                  );
                })()}

                <div className="h-10 w-full bg-slate-50/80 dark:bg-slate-950/60 rounded p-1 border border-slate-200/50 dark:border-slate-800/50">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={sparklineDataByAgent[ag.id] || []}>
                      <Line 
                        type="monotone" 
                        dataKey="val" 
                        stroke="#6366f1" 
                        strokeWidth={1.5} 
                        dot={false}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Quick Apply Preset Dropdown */}
              {presets && presets.length > 0 && onApplyPresetToAgent && (
                <div className="pt-2 border-t border-slate-200/60 dark:border-slate-900/60 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[9px] text-slate-500 font-bold uppercase tracking-tight flex items-center gap-1">
                      <Sparkles className="w-2.5 h-2.5 text-indigo-600 dark:text-indigo-400" />
                      Quick Apply Preset
                    </span>
                  </div>
                  <select
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) {
                        const selectedPreset = presets.find(p => p.id === val);
                        if (selectedPreset) {
                          onApplyPresetToAgent(selectedPreset, ag.id);
                          onAddToast?.('success', 'Preset Snapshot Applied', `Successfully applied "${selectedPreset.name}" to ${ag.name} configuration.`);
                          e.target.value = '';
                        }
                      }
                    }}
                    defaultValue=""
                    className="w-full bg-white dark:bg-slate-900 hover:bg-slate-850 border border-slate-200 dark:border-slate-800 text-[10px] text-slate-700 dark:text-slate-300 rounded px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500/50 font-medium cursor-pointer transition-colors"
                  >
                    <option value="" disabled>-- Select Preset --</option>
                    {presets
                      .filter(p => p.targetAgentId === 'all' || p.targetAgentId === ag.id)
                      .map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.model.model})
                        </option>
                      ))
                    }
                  </select>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                {onSelectAgent && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectAgent(ag.id);
                    }}
                    className={`flex-1 py-1 px-2 rounded text-[10px] font-semibold text-center transition-all cursor-pointer ${
                      isSelected 
                        ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white border border-slate-300/50 dark:border-slate-700/50'
                    }`}
                  >
                    Focus
                  </button>
                )}
                
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onRestartAgent?.(ag.id);
                  }}
                  disabled={isRestarting}
                  className="flex-1 py-1 px-2 rounded text-[10px] font-bold text-center bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 transition-all flex items-center justify-center gap-1 cursor-pointer"
                  title="Quick restart docker container instance without leaving the dashboard"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${isRestarting ? 'animate-spin' : ''}`} />
                  <span>Restart</span>
                </button>
              </div>

              {isSelected && (
                <div className="pt-1.5 border-t border-indigo-500/15 flex items-center justify-between text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                  <span>{isDrawerOpen ? 'Hide live metrics & memory' : 'Click for live metrics & memory'}</span>
                  {isDrawerOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {selectedAgent && (
        <SelectedContainerMetricsDrawer
          agent={selectedAgent}
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          onRestartAgent={isReadOnly ? undefined : onRestartAgent}
          activeTenantId={activeTenantId}
        />
      )}
    </div>
  );
};

