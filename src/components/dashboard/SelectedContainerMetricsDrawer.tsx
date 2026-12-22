import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronUp,
  Cpu,
  HardDrive,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Server,
  Terminal,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AgentInfo } from '../../types';
import { ContainerHealthBadge, formatContainerUptime } from '../ContainerHealthDot';

export interface ContainerMetricPoint {
  time: string;
  cpu: number;
  memoryMb: number;
  memoryPct: number;
}

export interface ThresholdConfig {
  cpuWarn: number;
  cpuCrit: number;
  memWarn: number;
  memCrit: number;
}

export const DEFAULT_TELEMETRY_THRESHOLDS: ThresholdConfig = {
  cpuWarn: 65,
  cpuCrit: 85,
  memWarn: 65,
  memCrit: 85,
};

export type AlertLevel = 'normal' | 'warning' | 'critical';

export function classifyMetricLevel(value: number, warn: number, crit: number): AlertLevel {
  if (value >= crit) return 'critical';
  if (value >= warn) return 'warning';
  return 'normal';
}

export interface SelectedContainerMetricsDrawerProps {
  agent: AgentInfo;
  isOpen: boolean;
  onClose: () => void;
  onRestartAgent?: (agentId: string) => void;
  initialHistory?: ContainerMetricPoint[];
  initialLogs?: string[];
  thresholds?: Partial<ThresholdConfig>;
}

const BADGE_CLASSES: Record<AlertLevel, string> = {
  normal: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  warning: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  critical: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30',
};

const BADGE_LABELS: Record<AlertLevel, string> = {
  normal: 'Normal',
  warning: 'Elevated',
  critical: 'Critical',
};

function renderAlertBadge(level: AlertLevel, label: string, testId: string) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase tracking-wider ${BADGE_CLASSES[level]}`}
    >
      {level === 'normal' ? (
        <CheckCircle2 className="w-2.5 h-2.5" />
      ) : (
        <AlertTriangle className="w-2.5 h-2.5" />
      )}
      {`${label}: ${BADGE_LABELS[level]}`}
    </span>
  );
}

export const SelectedContainerMetricsDrawer: React.FC<SelectedContainerMetricsDrawerProps> = ({
  agent,
  isOpen,
  onClose,
  onRestartAgent,
  initialHistory,
  initialLogs,
  thresholds,
}) => {
  const activeThresholds = useMemo<ThresholdConfig>(
    () => ({
      cpuWarn: thresholds?.cpuWarn ?? DEFAULT_TELEMETRY_THRESHOLDS.cpuWarn,
      cpuCrit: thresholds?.cpuCrit ?? DEFAULT_TELEMETRY_THRESHOLDS.cpuCrit,
      memWarn: thresholds?.memWarn ?? DEFAULT_TELEMETRY_THRESHOLDS.memWarn,
      memCrit: thresholds?.memCrit ?? DEFAULT_TELEMETRY_THRESHOLDS.memCrit,
    }),
    [thresholds?.cpuCrit, thresholds?.cpuWarn, thresholds?.memCrit, thresholds?.memWarn]
  );

  const [history, setHistory] = useState<ContainerMetricPoint[]>(() => initialHistory || []);
  const [logLines, setLogLines] = useState<string[]>(() => initialLogs || []);
  const [logsLoading, setLogsLoading] = useState(false);
  const [livePaused, setLivePaused] = useState(false);
  const [streamMode, setStreamMode] = useState<'sse' | 'poll' | 'idle'>('sse');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [customWarnPct, setCustomWarnPct] = useState<number>(activeThresholds.memWarn);
  const [customCritPct, setCustomCritPct] = useState<number>(activeThresholds.memCrit);

  useEffect(() => {
    setCustomWarnPct(activeThresholds.memWarn);
    setCustomCritPct(activeThresholds.memCrit);
  }, [activeThresholds.memWarn, activeThresholds.memCrit]);

  const applyMetricsPayload = useCallback((data: any) => {
    if (data?.success && Array.isArray(data.history)) {
      const normalized: ContainerMetricPoint[] = data.history.map((pt: any) => ({
        time: String(pt?.time || new Date().toLocaleTimeString()),
        cpu: Number(pt?.cpu ?? 0),
        memoryMb: Number(pt?.memoryMb ?? pt?.memory ?? 0),
        memoryPct: Number(pt?.memoryPct ?? 0),
      }));
      setHistory(normalized.slice(-24));
      setLastUpdated(String(data.timestamp || new Date().toLocaleTimeString()));
      setError(null);
    }
  }, []);

  const fetchMetrics = useCallback(async () => {
    if (!agent?.id) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/metrics`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      applyMetricsPayload(data);
    } catch (err: any) {
      setError(err?.message || 'Unable to fetch live container metrics');
    } finally {
      setLoading(false);
    }
  }, [agent.id, applyMetricsPayload]);

  const fetchLogTail = useCallback(async () => {
    if (!agent?.id) return;
    setLogsLoading(true);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/logs?tail=12`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.logs)) {
        setLogLines(data.logs.slice(-12).map((line: unknown) => String(line)));
      }
    } catch {
      // Keep last known log tail cleanly
    } finally {
      setLogsLoading(false);
    }
  }, [agent.id]);

  // Primary SSE telemetry stream with graceful fallback to HTTP polling
  useEffect(() => {
    if (!isOpen) {
      setStreamMode('idle');
      return;
    }
    if (initialHistory) {
      setHistory(initialHistory);
      return;
    }
    if (livePaused) {
      setStreamMode('idle');
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let source: EventSource | null = null;

    const startPollingFallback = () => {
      if (cancelled || pollTimer) return;
      setStreamMode('poll');
      void fetchMetrics();
      pollTimer = setInterval(() => {
        void fetchMetrics();
      }, 3000);
    };

    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        source = new EventSource(`/api/agents/${encodeURIComponent(agent.id)}/metrics/stream`);
        setStreamMode('sse');
        source.addEventListener('metrics', (evt: MessageEvent) => {
          if (cancelled) return;
          try {
            const payload = JSON.parse(evt.data);
            applyMetricsPayload(payload);
            setStreamMode('sse');
          } catch {
            // Ignore malformed SSE frame
          }
        });
        source.onerror = () => {
          if (cancelled) return;
          source?.close();
          source = null;
          startPollingFallback();
        };
      } catch {
        startPollingFallback();
      }
    } else {
      startPollingFallback();
    }

    return () => {
      cancelled = true;
      source?.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [isOpen, livePaused, agent.id, applyMetricsPayload, fetchMetrics, initialHistory]);

  // Live container log tail refresh (every 5s while unpaused)
  useEffect(() => {
    if (!isOpen) return;
    if (initialLogs) {
      setLogLines(initialLogs);
      return;
    }
    void fetchLogTail();
    if (livePaused) return;
    const timer = setInterval(() => {
      void fetchLogTail();
    }, 5000);
    return () => clearInterval(timer);
  }, [isOpen, livePaused, agent.id, fetchLogTail, initialLogs]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const stats = useMemo(() => {
    const latest = history.length > 0 ? history[history.length - 1] : null;
    const cpuNow = latest?.cpu ?? agent.cpuUsagePct ?? 0;
    const memMbNow = latest?.memoryMb ?? agent.memoryUsageMb ?? 0;
    const memPctNow =
      latest?.memoryPct ??
      (memMbNow > 0 ? Math.min(100, Math.round((memMbNow / 2048) * 1000) / 10) : 0);

    const cpuAvg =
      history.length > 0
        ? history.reduce((acc, p) => acc + p.cpu, 0) / history.length
        : cpuNow;
    const cpuPeak =
      history.length > 0 ? Math.max(...history.map((p) => p.cpu)) : cpuNow;
    const memAvgMb =
      history.length > 0
        ? history.reduce((acc, p) => acc + p.memoryMb, 0) / history.length
        : memMbNow;
    const memPeakMb =
      history.length > 0 ? Math.max(...history.map((p) => p.memoryMb)) : memMbNow;
    const memPeakPct =
      history.length > 0 ? Math.max(...history.map((p) => p.memoryPct)) : memPctNow;

    return {
      cpuNow,
      cpuAvg,
      cpuPeak,
      memMbNow,
      memPctNow,
      memAvgMb,
      memPeakMb,
      memPeakPct,
    };
  }, [history, agent.cpuUsagePct, agent.memoryUsageMb]);

  if (!isOpen) return null;

  const isRunning = agent.status === 'running';
  const memBarWidth = Math.max(0, Math.min(100, stats.memPctNow));
  const warnLimit = Math.max(10, Math.min(95, customWarnPct));
  const critLimit = Math.max(warnLimit + 1, Math.min(100, customCritPct));
  const cpuLevel = classifyMetricLevel(stats.cpuNow, warnLimit, critLimit);
  const memLevel = classifyMetricLevel(stats.memPctNow, warnLimit, critLimit);

  return (
    <section
      data-testid="selected-container-metrics-drawer"
      aria-label={`Deep real-time metrics for ${agent.name}`}
      className="mt-4 rounded-2xl border border-indigo-500/35 bg-slate-50/90 dark:bg-slate-950/85 shadow-xl shadow-indigo-500/10 overflow-hidden transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none animate-in fade-in slide-in-from-top-2"
    >
      {/* Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
            <Activity className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                {agent.name} — Deep Telemetry Drawer
              </h4>
              <ContainerHealthBadge
                status={agent.status}
                uptimeSeconds={agent.uptimeSeconds}
                showUptime={false}
                className="rounded-full text-[9px]"
              />
              {renderAlertBadge(cpuLevel, 'CPU', 'drawer-cpu-threshold-badge')}
              {renderAlertBadge(memLevel, 'MEM', 'drawer-mem-threshold-badge')}
            </div>
            <p className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
              container={agent.containerId || 'detached'} · port=:{agent.defaultPort} · image={agent.dockerImage}
              {lastUpdated ? ` · updated ${lastUpdated}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setLivePaused((p) => !p)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
              livePaused
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
            title={livePaused ? 'Resume live SSE telemetry stream' : 'Pause live SSE telemetry stream'}
          >
            {livePaused ? <Play className="w-3 h-3" /> : streamMode === 'poll' ? <Pause className="w-3 h-3" /> : <Radio className="w-3 h-3 animate-pulse" />}
            <span>{livePaused ? 'Paused' : streamMode === 'poll' ? 'Polling 3s' : 'SSE Live'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void fetchMetrics();
              void fetchLogTail();
            }}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            title="Refresh metrics and log tail now"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          {onRestartAgent && (
            <button
              type="button"
              onClick={() => onRestartAgent(agent.id)}
              disabled={agent.status === 'restarting'}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              <RotateCw className={`w-3 h-3 ${agent.status === 'restarting' ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Restart</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Collapse telemetry drawer"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-4 sm:p-5 space-y-4">
        {error && (
          <div className="px-3 py-2 rounded-xl border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300">
            Live metrics stream reported: {error}. Displaying last known telemetry.
          </div>
        )}

        {/* Inline threshold controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 text-[11px]">
          <span className="font-semibold text-slate-600 dark:text-slate-300">
            Alert Thresholds (CPU &amp; Memory %)
          </span>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[10px]">
            <label className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
              <span>Warn ≥</span>
              <input
                type="number"
                min={10}
                max={95}
                value={customWarnPct}
                onChange={(e) => setCustomWarnPct(Number(e.target.value) || 65)}
                className="w-12 px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/5 text-center tabular-nums"
              />
              <span>%</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-300">
              <span>Crit ≥</span>
              <input
                type="number"
                min={15}
                max={100}
                value={customCritPct}
                onChange={(e) => setCustomCritPct(Number(e.target.value) || 85)}
                className="w-12 px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/5 text-center tabular-nums"
              />
              <span>%</span>
            </label>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <span>CPU Usage</span>
              <Cpu className="w-3.5 h-3.5 text-indigo-500" />
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
              {stats.cpuNow.toFixed(1)}%
            </div>
            <div className="text-[10px] font-mono text-slate-500 tabular-nums mt-0.5">
              Avg {stats.cpuAvg.toFixed(1)}% · Peak {stats.cpuPeak.toFixed(1)}%
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <span>Memory Allocation</span>
              <HardDrive className="w-3.5 h-3.5 text-emerald-500" />
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
              {stats.memMbNow.toFixed(1)} MB
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <svg
                className="flex-1 h-1.5 rounded-full overflow-hidden"
                viewBox="0 0 100 6"
                preserveAspectRatio="none"
                role="progressbar"
                aria-label="Memory allocation percentage"
                aria-valuenow={Math.round(memBarWidth)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <rect x="0" y="0" width="100" height="6" rx="3" className="fill-slate-200 dark:fill-slate-800" />
                <rect
                  x="0"
                  y="0"
                  width={memBarWidth}
                  height="6"
                  rx="3"
                  className={`transition-all duration-300 ${
                    memLevel === 'critical'
                      ? 'fill-rose-500'
                      : memLevel === 'warning'
                        ? 'fill-amber-500'
                        : 'fill-emerald-500'
                  }`}
                />
              </svg>
              <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {stats.memPctNow.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <span>Memory Peak</span>
              <HardDrive className="w-3.5 h-3.5 text-amber-500" />
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
              {stats.memPeakMb.toFixed(1)} MB
            </div>
            <div className="text-[10px] font-mono text-slate-500 tabular-nums mt-0.5">
              Avg {stats.memAvgMb.toFixed(1)} MB · Peak {stats.memPeakPct.toFixed(1)}%
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <span>Latency &amp; Uptime</span>
              <Server className="w-3.5 h-3.5 text-indigo-500" />
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
              {Math.round(agent.avgLatencyMs || 0)} ms
            </div>
            <div className="text-[10px] font-mono text-slate-500 tabular-nums mt-0.5">
              {isRunning ? `Up ${formatContainerUptime(agent.uptimeSeconds)}` : `Status: ${agent.status}`} · {agent.uptimePct ?? 99.8}% SLA
            </div>
          </div>
        </div>

        {/* Deep Real-Time Graphs */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Memory Utilization Graph */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-emerald-500" />
                Memory Utilization (MB &amp; %)
              </span>
              <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                {history.length} samples
              </span>
            </div>
            <div className="h-44 w-full">
              {history.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  {loading ? 'Streaming memory telemetry…' : 'Waiting for memory samples…'}
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={history} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <defs>
                      <linearGradient id={`drawerMemMb-${agent.id}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id={`drawerMemPct-${agent.id}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
                    <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} minTickGap={18} />
                    <YAxis yAxisId="mb" tick={{ fontSize: 9, fill: '#64748b' }} width={40} tickLine={false} />
                    <YAxis yAxisId="pct" orientation="right" domain={[0, 100]} tick={{ fontSize: 9, fill: '#64748b' }} width={34} tickLine={false} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '10px',
                        fontSize: '11px',
                        color: '#e2e8f0',
                      }}
                    />
                    <Area
                      yAxisId="mb"
                      type="monotone"
                      dataKey="memoryMb"
                      name="Memory (MB)"
                      stroke="#10b981"
                      strokeWidth={2}
                      fill={`url(#drawerMemMb-${agent.id})`}
                      isAnimationActive={false}
                    />
                    <Area
                      yAxisId="pct"
                      type="monotone"
                      dataKey="memoryPct"
                      name="Memory (%)"
                      stroke="#f59e0b"
                      strokeWidth={1.5}
                      strokeDasharray="4 2"
                      fill={`url(#drawerMemPct-${agent.id})`}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* CPU Utilization Graph */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-indigo-500" />
                CPU Utilization (%)
              </span>
              <span className="font-mono text-[10px] text-indigo-600 dark:text-indigo-400 tabular-nums">
                Now {stats.cpuNow.toFixed(1)}%
              </span>
            </div>
            <div className="h-44 w-full">
              {history.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  {loading ? 'Streaming CPU telemetry…' : 'Waiting for CPU samples…'}
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={history} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <defs>
                      <linearGradient id={`drawerCpu-${agent.id}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#6366f1" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
                    <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} minTickGap={18} />
                    <YAxis domain={[0, 'auto']} tick={{ fontSize: 9, fill: '#64748b' }} width={36} tickLine={false} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '10px',
                        fontSize: '11px',
                        color: '#e2e8f0',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="cpu"
                      name="CPU (%)"
                      stroke="#6366f1"
                      strokeWidth={2}
                      fill={`url(#drawerCpu-${agent.id})`}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>

        {/* Live Container Log Tail Preview */}
        <div
          data-testid="drawer-live-log-tail"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 overflow-hidden"
        >
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-[11px]">
            <span className="font-mono font-semibold text-emerald-400 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              Live Container Log Tail (last {logLines.length} lines)
            </span>
            <button
              type="button"
              onClick={() => void fetchLogTail()}
              disabled={logsLoading}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 hover:bg-slate-800 text-[10px] text-slate-300 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-2.5 h-2.5 ${logsLoading ? 'animate-spin' : ''}`} />
              Refresh logs
            </button>
          </div>
          <pre className="p-3 text-[10px] leading-relaxed font-mono max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-slate-300">
            {logLines.length > 0
              ? logLines.join('\n')
              : logsLoading
                ? 'Loading container log tail…'
                : 'No recent log lines reported for this container.'}
          </pre>
        </div>

        {/* Footer metadata + collapse trigger */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-500">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Framework: <strong className="text-slate-700 dark:text-slate-300">{agent.framework}</strong></span>
            <span>Runtime: <strong className="text-slate-700 dark:text-slate-300">{agent.language}</strong></span>
            <span>Version: <strong className="text-slate-700 dark:text-slate-300">{agent.version}</strong></span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-sans text-[11px] font-medium cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
            Collapse drawer
          </button>
        </div>
      </div>
    </section>
  );
};

export default SelectedContainerMetricsDrawer;
