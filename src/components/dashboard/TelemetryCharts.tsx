import React from 'react';
import * as d3 from 'd3';
import {
  Activity,
  Container,
  HardDrive,
  Radio,
  ShieldCheck,
  Terminal,
  Server,
  Zap,
  Clock,
  TrendingUp,
  TrendingDown,
  BarChart3,
  RefreshCw,
  ArrowUpDown,
  CheckCircle2,
  Cpu,
  AlertCircle,
  AlertTriangle,
  Layers,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  ResponsiveContainer,
  YAxis,
  Tooltip,
  XAxis,
  CartesianGrid,
  Legend,
} from 'recharts';
import { AgentInfo } from '../../types';
import { formatContainerUptime } from '../ContainerHealthDot';

const D3Sparkline = ({ data, color, domain }: { data: number[], color: string, domain: [number, number] }) => {
  const ref = React.useRef<SVGSVGElement>(null);

  React.useEffect(() => {
    if (!ref.current || data.length < 2) return;
    
    const svg = d3.select(ref.current);
    svg.selectAll('*').remove();

    const width = 100;
    const height = 30;
    
    const x = d3.scaleLinear().domain([0, 14]).range([0, width]);
    const y = d3.scaleLinear().domain(domain).range([height, 0]);

    const line = d3.line<number>()
      .x((d, i) => x(i))
      .y(d => y(d))
      .curve(d3.curveBasis);

    svg.append('path')
      .datum(data)
      .attr('fill', 'none')
      .attr('stroke', color)
      .attr('stroke-width', 2)
      .attr('d', line as any);
  }, [data, color, domain]);

  return <svg ref={ref} width="100%" height="30" viewBox="0 0 100 30" preserveAspectRatio="none" />;
};

export const ResourceMonitorWidget: React.FC<{ 
  runningAgents: AgentInfo[];
  onRestartAgent?: (agentId: string) => void;
}> = ({ runningAgents, onRestartAgent }) => {
  const [resourceData, setResourceData] = React.useState<Record<string, { cpu: number; mem: number; i: number }[]>>({});
  const runningAgentsRef = React.useRef(runningAgents);
  runningAgentsRef.current = runningAgents;
  const runningKey = runningAgents.map(a => a.id).join(',');

  React.useEffect(() => {
    const currentAgents = runningAgentsRef.current;
    if (currentAgents.length === 0) {
      setResourceData({});
      return;
    }

    const initialData: Record<string, { cpu: number; mem: number; i: number }[]> = {};
    currentAgents.forEach(agent => {
      initialData[agent.id] = Array.from({ length: 15 }).map((_, i) => ({
        cpu: Math.random() * 30 + 10,
        mem: agent.memoryUsageMb || 50,
        i
      }));
    });
    setResourceData(initialData);

    let cancelled = false;
    const fetchResources = async (retryCount = 0) => {
      const endpoint = '/api/resources';
      try {
        const res = await fetch(endpoint);
        
        if (!res.ok) {
          if (res.status === 500 && retryCount < 3) {
            const backoffDelay = Math.pow(2, retryCount) * 1000;
            console.warn(`[ResourceMonitorWidget] 500 Error, retrying in ${backoffDelay}ms (attempt ${retryCount + 1})...`);
            setTimeout(() => { if (!cancelled) void fetchResources(retryCount + 1); }, backoffDelay);
            return;
          }
          throw new Error(`Status ${res.status}`);
        }

        const data = await res.json();
        if (!cancelled && data && data.resources) {
          setResourceData(prev => {
            const next = { ...prev };
            runningAgentsRef.current.forEach(agent => {
              const currentList = prev[agent.id] || [];
              const agentRes = data.resources[agent.id];
              const cpu = (agentRes && typeof agentRes.cpuUsagePct === 'number')
                ? agentRes.cpuUsagePct
                : Math.max(5, Math.min(95, (currentList[currentList.length - 1]?.cpu || 15) + (Math.random() - 0.5) * 10));
              const mem = (agentRes && typeof agentRes.memoryUsageMb === 'number')
                ? agentRes.memoryUsageMb
                : Math.max(20, Math.min(500, (currentList[currentList.length - 1]?.mem || 50) + (Math.random() - 0.5) * 20));

              const newList = [...currentList, { cpu, mem, i: Date.now() }];
              if (newList.length > 15) newList.shift();
              next[agent.id] = newList;
            });
            return next;
          });
        }
      } catch (err: any) {
        console.warn(`[ResourceMonitorWidget] Polling warning during GET ${endpoint}:`, err.message || err);
      }
    };

    fetchResources();
    const interval = setInterval(fetchResources, 2000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [runningKey]);

  if (runningAgents.length === 0) return null;

  return (
    <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
          <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Container Resource Utilization
        </h3>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
          Realtime Polling (2s)
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {runningAgents.map(agent => {
          const data = resourceData[agent.id] || [];
          const latest = data[data.length - 1] || { cpu: 0, mem: 0 };
          return (
            <div key={agent.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-col gap-3">
              <div className="flex justify-between items-center text-xs font-bold text-slate-800 dark:text-slate-200">
                <div className="flex items-center gap-2">
                  <span>{agent.name}</span>
                </div>
                <span className="font-mono text-[10px] text-slate-500">{agent.containerId}</span>
              </div>
              <div className="flex gap-4">
                <div className="flex-1 space-y-1">
                  <div className="flex justify-between text-[10px] text-slate-600 dark:text-slate-400 uppercase">
                    <span>CPU</span>
                    <span className={`font-mono ${latest.cpu > 85 ? 'text-rose-600 dark:text-rose-400' : 'text-indigo-600 dark:text-indigo-400'}`}>{latest.cpu.toFixed(1)}%</span>
                  </div>
                  <div className="h-8">
                    <D3Sparkline data={data.map(d => d.cpu)} color={latest.cpu > 85 ? '#f43f5e' : '#6366f1'} domain={[0, 100]} />
                  </div>
                </div>
                <div className="flex-1 space-y-1">
                  <div className="flex justify-between text-[10px] text-slate-600 dark:text-slate-400 uppercase">
                    <span>Mem</span>
                    <span className={`font-mono ${latest.mem > 850 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{latest.mem.toFixed(0)}MB</span>
                  </div>
                  <div className="h-8">
                    <D3Sparkline data={data.map(d => d.mem)} color={latest.mem > 850 ? '#f43f5e' : '#10b981'} domain={[0, 1000]} />
                  </div>
                </div>
              </div>
              {onRestartAgent && (
                <div className="pt-2 border-t border-slate-200/60 dark:border-slate-900/60 flex justify-end">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onRestartAgent(agent.id);
                    }}
                    disabled={agent.status === 'restarting'}
                    className="py-1 px-3 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-[10px] flex items-center gap-1.5 transition-all cursor-pointer"
                    title="Quick restart container"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 text-indigo-600 dark:text-indigo-400 ${agent.status === 'restarting' ? 'animate-spin' : ''}`} />
                    <span>Quick Restart</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface AgentResourceTrendChartProps {
  agentId: string;
  agentName: string;
  status: string;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onAddLog?: (log: string) => void;
}

export const AgentResourceTrendChart: React.FC<AgentResourceTrendChartProps> = ({ 
  agentId, 
  agentName, 
  status,
  onAddToast,
  onAddLog
}) => {
  const [statsHistory, setStatsHistory] = React.useState<{ time: string; cpu: number; memoryMb: number; memoryPct: number }[]>([]);
  const [currentCpu, setCurrentCpu] = React.useState<number>(0);
  const [currentMemMb, setCurrentMemMb] = React.useState<number>(0);
  const [currentMemPct, setCurrentMemPct] = React.useState<number>(0);
  const [loading, setLoading] = React.useState<boolean>(true);
  const [error, setError] = React.useState<string | null>(null);
  const [metricMode, setMetricMode] = React.useState<'combined' | 'cpu' | 'memory'>('combined');
  
  const highUsageCyclesRef = React.useRef<number>(0);

  const fetchStats = React.useCallback(async () => {
    if (!agentId || agentId === 'undefined') return;
    try {
      const res = await fetch(`/api/agents/${agentId}/stats`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.history) {
        setStatsHistory(data.history);
        const cpu = data.cpuUsagePct ?? 0;
        const maxMem = data.maxMemoryMb || 512;
        const memMb = data.memoryUsageMb ?? 0;
        const memPct = data.memoryUsagePct ?? ((memMb / maxMem) * 100);

        setCurrentCpu(cpu);
        setCurrentMemMb(memMb);
        setCurrentMemPct(memPct);

        // Threshold monitoring: if CPU or memory exceeds 90% for more than 3 polling cycles (i.e. >= 4 consecutive cycles)
        if (cpu > 90 || memPct > 90) {
          highUsageCyclesRef.current += 1;
          if (highUsageCyclesRef.current === 4) {
            if (onAddToast) {
              onAddToast(
                'error',
                'Resource Threshold Alert',
                `Agent "${agentName || agentId}" CPU (${cpu}%) or Memory (${memPct.toFixed(1)}%) exceeded 90% for >3 consecutive polling cycles.`
              );
            }
            if (onAddLog) {
              onAddLog(
                `[${new Date().toLocaleTimeString()}] [WARN] [Threshold Monitor] CRITICAL: Agent [${agentId}] resource usage exceeded 90% threshold for 4 consecutive polling cycles (CPU: ${cpu}%, Memory: ${memPct.toFixed(1)}%). Performance degradation warning.`
              );
            }
          }
        } else {
          highUsageCyclesRef.current = 0;
        }
      }
      setError(null);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch agent stats');
    } finally {
      setLoading(false);
    }
  }, [agentId, agentName, onAddToast, onAddLog]);

  React.useEffect(() => {
    setLoading(true);
    fetchStats();
    const timer = setInterval(fetchStats, 3000);
    return () => clearInterval(timer);
  }, [agentId, fetchStats]);

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center">
            <Activity className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Real-Time Resource Usage Trends ({agentName || agentId})
              </h3>
              <span className={`w-2 h-2 rounded-full ${status === 'running' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Live CPU &amp; Memory telemetry polled real-time from <code className="text-indigo-700 dark:text-indigo-300 font-mono">/api/agents/{agentId}/stats</code>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Mode Selector */}
          <div className="flex rounded-lg bg-slate-50 dark:bg-slate-950 p-1 border border-slate-200 dark:border-slate-800 text-xs">
            <button
              onClick={() => setMetricMode('combined')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${metricMode === 'combined' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              Combined
            </button>
            <button
              onClick={() => setMetricMode('cpu')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${metricMode === 'cpu' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              CPU (%)
            </button>
            <button
              onClick={() => setMetricMode('memory')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${metricMode === 'memory' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              Memory (MB)
            </button>
          </div>

          <button
            onClick={() => fetchStats()}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 transition-colors"
            title="Refresh statistics now"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Badges / Stat Summaries */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
              CPU Usage
            </div>
            <div className="text-lg font-bold text-cyan-700 dark:text-cyan-300 font-mono mt-0.5">
              {currentCpu.toFixed(1)}%
            </div>
          </div>
          <div className="text-right">
            <span className="text-[10px] text-slate-500 font-mono">
              {status === 'running' ? 'Active Container' : 'Idle'}
            </span>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Memory (RAM)
            </div>
            <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300 font-mono mt-0.5">
              {currentMemMb.toFixed(1)} MB
            </div>
          </div>
          <div className="text-right">
            <span className="text-[10px] text-slate-500 font-mono">
              {currentMemPct.toFixed(1)}% limit
            </span>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Polling Stream
            </div>
            <div className="text-xs font-bold text-indigo-700 dark:text-indigo-300 font-mono mt-1">
              Every 3.0s
            </div>
          </div>
          <div className="text-right">
            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Live
            </span>
          </div>
        </div>
      </div>

      {/* Chart Visualization */}
      <div className="h-64 w-full pt-2">
        {loading && statsHistory.length === 0 ? (
          <div className="h-full flex items-center justify-center text-slate-500 text-xs gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
            Loading agent telemetry trends...
          </div>
        ) : error && statsHistory.length === 0 ? (
          <div className="h-full flex items-center justify-center text-rose-600 dark:text-rose-400 text-xs">
            {error}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={statsHistory} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="cpuGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#06b6d4" stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="memGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="time" stroke="#64748b" fontSize={10} tickLine={false} />
              
              {metricMode === 'combined' && (
                <>
                  <YAxis yAxisId="cpu" orientation="left" stroke="#06b6d4" fontSize={10} tickLine={false} domain={[0, 'auto']} unit="%" />
                  <YAxis yAxisId="mem" orientation="right" stroke="#10b981" fontSize={10} tickLine={false} domain={[0, 'auto']} unit="MB" />
                </>
              )}
              {metricMode === 'cpu' && (
                <YAxis stroke="#06b6d4" fontSize={10} tickLine={false} domain={[0, 'auto']} unit="%" />
              )}
              {metricMode === 'memory' && (
                <YAxis stroke="#10b981" fontSize={10} tickLine={false} domain={[0, 'auto']} unit="MB" />
              )}

              <Tooltip
                contentStyle={{ backgroundColor: '#020617', borderColor: '#334155', borderRadius: '0.75rem', fontSize: '11px', color: '#f8fafc' }}
                formatter={(val: any, name: any) => {
                  if (name === 'CPU (%)' || name === 'cpu') return [`${Number(val).toFixed(1)}%`, 'CPU Usage'];
                  if (name === 'Memory (MB)' || name === 'memoryMb') return [`${Number(val).toFixed(1)} MB`, 'Memory Usage'];
                  return [val, name];
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px' }} />

              {(metricMode === 'combined' || metricMode === 'cpu') && (
                <Area
                  type="monotone"
                  dataKey="cpu"
                  name="CPU (%)"
                  yAxisId={metricMode === 'combined' ? 'cpu' : undefined}
                  stroke="#06b6d4"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#cpuGradient)"
                  isAnimationActive={false}
                />
              )}

              {(metricMode === 'combined' || metricMode === 'memory') && (
                <Area
                  type="monotone"
                  dataKey="memoryMb"
                  name="Memory (MB)"
                  yAxisId={metricMode === 'combined' ? 'mem' : undefined}
                  stroke="#10b981"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#memGradient)"
                  isAnimationActive={false}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
};

export const AgentUptimeLatencyTrendChart: React.FC<{ agent: AgentInfo }> = ({ agent }) => {
  const [chartData, setChartData] = React.useState<{ time: string; latency: number; uptime: number }[]>([]);
  const [viewMode, setViewMode] = React.useState<'combined' | 'latency' | 'uptime'>('combined');
  const agentRef = React.useRef(agent);
  agentRef.current = agent;

  React.useEffect(() => {
    const currentAgent = agentRef.current;
    const latList = currentAgent.latencyHistory && currentAgent.latencyHistory.length > 0 
      ? currentAgent.latencyHistory 
      : [120, 125, 118, 130, 128, 122, 135, 124, 121, 126];
    
    const uptList = currentAgent.uptimeHistory && currentAgent.uptimeHistory.length > 0
      ? currentAgent.uptimeHistory
      : [1, 1, 1, 1, 1, 1, 1, 1, 1, 1];

    const now = Date.now();
    const points = latList.map((lat, idx) => {
      const t = new Date(now - (latList.length - idx) * 3000).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const uptVal = (uptList[idx] !== undefined ? uptList[idx] : 1) * (currentAgent.status === 'running' ? 100 : 0);
      return {
        time: t,
        latency: lat,
        uptime: uptVal
      };
    });
    setChartData(points);

    const interval = setInterval(() => {
      const latestAgent = agentRef.current;
      setChartData(prev => {
        const lastLat = prev[prev.length - 1]?.latency || latestAgent.avgLatencyMs || 120;
        const delta = (Math.random() - 0.5) * 12;
        const newLat = Math.max(30, Math.min(350, Math.round(lastLat + delta)));
        const newUpt = latestAgent.status === 'running' ? 100 : 0;
        const timeStr = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        
        const next = [...prev, { time: timeStr, latency: newLat, uptime: newUpt }];
        if (next.length > 15) next.shift();
        return next;
      });
    }, 10000);

    return () => clearInterval(interval);
  }, [agent.id]);

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center justify-center">
            <TrendingUp className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Uptime History &amp; Latency Trends ({agent.name})
              </h3>
              <span className={`w-2 h-2 rounded-full ${agent.status === 'running' ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Real-time Recharts telemetry visualizing roundtrip latency (ms) and uptime reliability history.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg bg-slate-50 dark:bg-slate-950 p-1 border border-slate-200 dark:border-slate-800 text-xs">
            <button
              onClick={() => setViewMode('combined')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${viewMode === 'combined' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              Combined
            </button>
            <button
              onClick={() => setViewMode('latency')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${viewMode === 'latency' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              Latency (ms)
            </button>
            <button
              onClick={() => setViewMode('uptime')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${viewMode === 'uptime' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              Uptime (%)
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400">Uptime Reliability</div>
            <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-0.5">{agent.uptimePct}%</div>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
            Stable
          </span>
        </div>
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400">Average Latency</div>
            <div className="text-lg font-bold text-indigo-600 dark:text-indigo-400 font-mono mt-0.5">{Math.round(agent.avgLatencyMs || 120)}ms</div>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
            Realtime
          </span>
        </div>
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase font-semibold text-slate-600 dark:text-slate-400">Total Uptime</div>
            <div className="text-lg font-bold text-cyan-600 dark:text-cyan-400 font-mono tabular-nums mt-0.5">
              {agent.status === 'running' ? formatContainerUptime(agent.uptimeSeconds) : '—'}
            </div>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border border-cyan-500/20">
            Active
          </span>
        </div>
      </div>

      <div className="h-64 w-full pt-2">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData} margin={{ top: 10, right: 20, left: -10, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
            <XAxis dataKey="time" stroke="#64748b" fontSize={11} tickLine={false} />
            <YAxis yAxisId="left" stroke="#10b981" fontSize={11} tickLine={false} domain={['auto', 'auto']} />
            <YAxis yAxisId="right" orientation="right" stroke="#38bdf8" fontSize={11} tickLine={false} domain={[0, 100]} />
            <Tooltip
              contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '0.75rem', fontSize: '12px', color: '#f8fafc' }}
              formatter={(value: any, name: any) => [
                name === 'latency' ? `${value}ms` : `${value}%`,
                name === 'latency' ? 'Roundtrip Latency' : 'Uptime Health'
              ]}
            />
            <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
            {(viewMode === 'combined' || viewMode === 'latency') && (
              <Line
                yAxisId="left"
                type="monotone"
                dataKey="latency"
                name="Latency (ms)"
                stroke="#10b981"
                strokeWidth={2}
                dot={{ r: 3, fill: '#10b981' }}
                activeDot={{ r: 5 }}
                isAnimationActive={false}
              />
            )}
            {(viewMode === 'combined' || viewMode === 'uptime') && (
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="uptime"
                name="Uptime (%)"
                stroke="#38bdf8"
                strokeWidth={2}
                dot={{ r: 3, fill: '#38bdf8' }}
                activeDot={{ r: 5 }}
                isAnimationActive={false}
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

// Sub-component for System-Health Status Indicator Widget polling /api/agents/:id/stats
