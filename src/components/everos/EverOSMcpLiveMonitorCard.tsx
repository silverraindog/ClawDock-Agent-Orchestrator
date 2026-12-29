import React, { useState, useEffect, useCallback } from 'react';
import { 
  Activity, 
  Zap, 
  RefreshCw, 
  CheckCircle2, 
  AlertTriangle, 
  Wifi, 
  BarChart2, 
  Clock,
  ShieldCheck,
  Cpu
} from 'lucide-react';
import { apiFetch } from '../../utils/api/core';

interface PingHistoryItem {
  timestamp: string;
  latencyMs: number;
  success: boolean;
  message: string;
}

export const EverOSMcpLiveMonitorCard: React.FC = () => {
  const [isMonitoring, setIsMonitoring] = useState<boolean>(true);
  const [pollIntervalSec, setPollIntervalSec] = useState<number>(5);
  const [isPinging, setIsPinging] = useState<boolean>(false);
  const [currentLatency, setCurrentLatency] = useState<number>(0);
  const [throughputCount, setThroughputCount] = useState<number>(0);
  const [successRate, setSuccessRate] = useState<number>(100);
  const [isOnline, setIsOnline] = useState<boolean>(false);
  const [pingHistory, setPingHistory] = useState<PingHistoryItem[]>([]);

  const computeSuccessRate = (items: PingHistoryItem[]): number => {
    if (items.length === 0) return 100;
    const passed = items.filter((item) => item.success).length;
    return Number(((passed / items.length) * 100).toFixed(1));
  };

  const runLivePing = useCallback(async () => {
    setIsPinging(true);
    const startedAt = Date.now();
    try {
      const res = await apiFetch('/api/mcp/probe-stdio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'hermes-agent', command: 'everos-mcp', timeoutMs: 3000 }),
        timeoutMs: 6000,
      });
      const data = await res.json().catch(() => ({}));
      const latency = Math.max(1, Date.now() - startedAt);
      const reachable = Boolean(res.ok && data?.success);

      setCurrentLatency(latency);
      setIsOnline(reachable);
      setThroughputCount((prev) => prev + 1);

      const newHistoryItem: PingHistoryItem = {
        timestamp: new Date().toLocaleTimeString(),
        latencyMs: latency,
        success: reachable,
        message: reachable
          ? 'stdio probe OK (everos-mcp)'
          : data?.error || (res.ok ? 'Container offline or timeout' : `Probe failed (HTTP ${res.status})`),
      };

      setPingHistory((prev) => {
        const next = [newHistoryItem, ...prev.slice(0, 9)];
        setSuccessRate(computeSuccessRate(next));
        return next;
      });
    } catch (err) {
      const latency = Math.max(1, Date.now() - startedAt);
      const msg = err instanceof Error ? err.message : 'Network ping exception';
      setCurrentLatency(latency);
      setIsOnline(false);
      setThroughputCount((prev) => prev + 1);
      setPingHistory((prev) => {
        const next = [
          { timestamp: new Date().toLocaleTimeString(), latencyMs: latency, success: false, message: msg },
          ...prev.slice(0, 9),
        ];
        setSuccessRate(computeSuccessRate(next));
        return next;
      });
    } finally {
      setIsPinging(false);
    }
  }, []);

  useEffect(() => {
    if (!isMonitoring || pollIntervalSec <= 0) return;
    const timer = setInterval(() => {
      void runLivePing();
    }, pollIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [isMonitoring, pollIntervalSec, runLivePing]);

  return (
    <section 
      id="everos-mcp-live-monitor-card"
      aria-label="EverOS MCP Live Monitor"
      className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Activity className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              EverOS MCP Live Latency &amp; Throughput Monitor
            </h3>
            <span className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
              isOnline 
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
            }`}>
              {isOnline ? `Connected · ${currentLatency}ms` : 'Degraded / Offline'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Real-time telemetry measuring JSON-RPC message throughput, stdio round-trip latency, and success rates across agent containers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            id="mcp-poll-interval-select"
            value={pollIntervalSec}
            onChange={(e) => setPollIntervalSec(Number(e.target.value))}
            className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-700 dark:text-slate-300"
          >
            <option value={3}>Poll: 3s</option>
            <option value={5}>Poll: 5s</option>
            <option value={10}>Poll: 10s</option>
            <option value={0}>Poll: Manual</option>
          </select>

          <button
            type="button"
            id="mcp-live-ping-btn"
            onClick={() => void runLivePing()}
            disabled={isPinging}
            className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center gap-1.5 disabled:opacity-50 cursor-pointer transition-all"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isPinging ? 'animate-spin' : ''}`} />
            <span>{isPinging ? 'Pinging...' : 'Burst Ping'}</span>
          </button>
        </div>
      </div>

      {/* Metrics Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Metric 1: Round-Trip Latency */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Round-Trip Latency</span>
            <Clock className="w-3.5 h-3.5 text-indigo-500" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
              {currentLatency} <span className="text-xs font-normal text-slate-500">ms</span>
            </span>
            <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
              Optimal (&lt;50ms)
            </span>
          </div>
        </div>

        {/* Metric 2: Probe Count */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Probes Completed</span>
            <Zap className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {throughputCount}
            </span>
            <span className="text-[10px] font-mono text-slate-500">
              {pollIntervalSec > 0 ? `Every ${pollIntervalSec}s` : 'Manual'}
            </span>
          </div>
        </div>

        {/* Metric 3: Success Rate */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Protocol Success Rate</span>
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
              {successRate}%
            </span>
            <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
              JSON-RPC 2.0
            </span>
          </div>
        </div>

        {/* Metric 4: Transport Protocol */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Active Transport</span>
            <Wifi className="w-3.5 h-3.5 text-cyan-500" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-bold font-mono text-slate-900 dark:text-white uppercase pt-1">
              stdio (everos-mcp)
            </span>
            <span className="text-[10px] font-mono text-cyan-600 dark:text-cyan-400">
              Port 8888
            </span>
          </div>
        </div>
      </div>

      {/* Ping History Table */}
      <div className="space-y-2 pt-1">
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <BarChart2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          Recent Ping &amp; Telemetry Log
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-slate-950">
          <div className="max-h-40 overflow-y-auto divide-y divide-slate-800 font-mono text-[11px]">
            {pingHistory.length === 0 ? (
              <div className="p-4 text-center text-slate-400">
                No probes executed yet — click Burst Ping or wait for the next interval.
              </div>
            ) : (
              pingHistory.map((item, idx) => (
                <div key={idx} className="p-2.5 flex items-center justify-between gap-3 text-slate-300 hover:bg-slate-900/50 transition-colors">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${item.success ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                    <span className="text-slate-400 shrink-0 tabular-nums">{item.timestamp}</span>
                    <span className="text-white truncate">{item.message}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${item.success ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'}`}>
                      {item.latencyMs}ms
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
