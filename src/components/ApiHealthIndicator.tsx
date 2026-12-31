import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Activity,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  Server,
} from 'lucide-react';
import { probeApiHealth, getLastKnownApiHealth, ApiHealthStatus } from '../utils/apiBridge';
import { useApiHealthStream, type StreamedApiHealth } from '../hooks/useDiagnosticsStreams';

export const ApiHealthIndicator: React.FC = () => {
  const [health, setHealth] = useState<ApiHealthStatus>(getLastKnownApiHealth());
  const [isPinging, setIsPinging] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [relativeTime, setRelativeTime] = useState<string>('Just now');
  const popoverRef = useRef<HTMLDivElement>(null);

  // Helper to format relative time
  const formatRelativeTime = (isoString?: string) => {
    if (!isoString) return 'Never';
    const diffSec = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
    if (diffSec < 5) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr}h ago`;
  };

  // Helper to format server uptime in human-readable format
  const formatUptime = (seconds: number | null) => {
    if (seconds === null || seconds === undefined) return 'N/A';
    const totalSec = Math.floor(seconds);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
  };

  const mountedRef = useRef(true);

  // Trigger active probe
  const handlePing = async (e?: React.MouseEvent, manual = true) => {
    if (e) e.stopPropagation();
    setIsPinging(true);
    try {
      const res = await probeApiHealth({ manual });
      if (mountedRef.current) {
        setHealth(res);
        setRelativeTime('Just now');
      }
    } finally {
      if (mountedRef.current) {
        setIsPinging(false);
      }
    }
  };

  const healthTimestampRef = useRef<string | undefined>(health.timestamp);
  healthTimestampRef.current = health.timestamp;

  const handleStreamedHealth = useCallback((payload: StreamedApiHealth) => {
    if (!mountedRef.current) return;
    setHealth((prev) => ({
      ...prev,
      status: payload.status === 'ok' ? 'healthy' : 'unhealthy',
      uptime: typeof payload.uptime === 'number' ? payload.uptime : prev.uptime,
      timestamp: payload.timestamp || new Date().toISOString(),
      statusCode: payload.status === 'ok' ? 200 : prev.statusCode,
      errorMessage: payload.status === 'ok' ? null : prev.errorMessage,
    }));
    setRelativeTime('Just now');
  }, []);

  useApiHealthStream(handleStreamedHealth);

  // Initial ping and event listeners
  useEffect(() => {
    mountedRef.current = true;
    void handlePing(undefined, false);

    const timerId = setInterval(() => {
      if (healthTimestampRef.current) {
        const nextText = formatRelativeTime(healthTimestampRef.current);
        setRelativeTime((prev) => (prev === nextText ? prev : nextText));
      }
    }, 5000);

    // Synchronize with any global health events dispatched across the app
    const handleGlobalHealthEvent = (event: Event) => {
      const customEvent = event as CustomEvent<ApiHealthStatus>;
      if (customEvent.detail) {
        setHealth(customEvent.detail);
        setRelativeTime('Just now');
      }
    };

    const handleOnline = () => {
      void handlePing();
    };
    const handleOffline = () => {
      setHealth((prev) => ({
        ...prev,
        status: 'unhealthy',
        statusCode: 0,
        errorMessage: 'Browser offline',
      }));
    };

    window.addEventListener('clawdock:api-health', handleGlobalHealthEvent);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      mountedRef.current = false;
      clearInterval(timerId);
      window.removeEventListener('clawdock:api-health', handleGlobalHealthEvent);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Update relative time whenever health timestamp changes
  useEffect(() => {
    if (health.timestamp) {
      const nextText = formatRelativeTime(health.timestamp);
      setRelativeTime(prev => (prev === nextText ? prev : nextText));
    }
  }, [health.timestamp]);

  // Click outside listener for popover
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const isHealthy = health.status === 'healthy';
  const isChecking = isPinging || health.status === 'checking';

  return (
    <div className="relative inline-flex items-center" ref={popoverRef}>
      {/* Persistent Badge Button in Navbar */}
      <button
        id="navbar-api-health-btn"
        onClick={() => setPopoverOpen(!popoverOpen)}
        className={`group flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs font-medium transition-all duration-300 ease-out cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500/40 ${
          isChecking
            ? 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
            : isHealthy
            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25 hover:bg-emerald-500/15'
            : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30 hover:bg-rose-500/15'
        }`}
        title={`API Health: ${isHealthy ? 'Online (200 OK)' : 'Offline / Unreachable'} - Click for details`}
      >
        {/* Glowing/Pulsing Dot */}
        <span className="relative inline-flex items-center justify-center h-2 w-2 shrink-0">
          {(isHealthy || !isChecking) && (
            <span
              className={`animate-health-ring absolute inset-0 rounded-full transition-colors duration-300 ${
                isHealthy ? 'bg-emerald-400/70' : 'bg-rose-500/75'
              }`}
            />
          )}
          <span
            className={`relative inline-flex rounded-full h-2 w-2 transition-all duration-300 ease-out ${
              isChecking
                ? 'bg-cyan-400 animate-health-beat'
                : isHealthy
                ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]'
                : 'bg-rose-500 animate-health-beat shadow-[0_0_6px_rgba(244,63,94,0.75)]'
            }`}
          />
        </span>

        {/* Status Text with Latency or Short Label */}
        <div className="flex items-center gap-1.5">
          <span className="font-semibold tracking-tight text-[11px] sm:text-xs">
            {isChecking ? (
              'API: Probing'
            ) : isHealthy ? (
              <>
                <span className="hidden sm:inline text-emerald-400/80 font-normal">API</span>
                <span>Health:</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">
                  {health.latencyMs !== null ? `${health.latencyMs}ms` : 'OK'}
                </span>
              </>
            ) : (
              <>
                <span className="hidden sm:inline">API:</span>
                <span className="font-bold text-rose-600 dark:text-rose-400">Offline</span>
              </>
            )}
          </span>

          <RefreshCw
            className={`w-3 h-3 opacity-60 group-hover:opacity-100 transition-opacity ${
              isPinging ? 'animate-spin text-cyan-600 dark:text-cyan-400' : 'text-slate-600 dark:text-slate-400'
            }`}
          />
        </div>
      </button>

      {/* Health Details Dropdown Card */}
      {popoverOpen && (
        <div
          id="api-health-popover"
          className="absolute right-0 top-full mt-2 w-72 sm:w-80 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl shadow-black/90 p-3.5 z-50 animate-in fade-in zoom-in-95"
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div
                className={`w-6 h-6 rounded-md flex items-center justify-center ${
                  isHealthy ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/20 text-rose-600 dark:text-rose-400'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white tracking-tight">API Health Monitor</h4>
                <p className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">/api/health</p>
              </div>
            </div>

            <button
              id="api-health-ping-now-btn"
              onClick={handlePing}
              disabled={isPinging}
              className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-750 text-slate-800 dark:text-slate-200 text-[11px] font-medium border border-slate-300 dark:border-slate-700 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3 h-3 text-indigo-600 dark:text-indigo-400 ${isPinging ? 'animate-spin' : ''}`} />
              <span>Ping</span>
            </button>
          </div>

          {/* Metric Rows */}
          <div className="py-2.5 space-y-2 text-xs">
            {/* Status */}
            <div className="flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Server className="w-3 h-3 text-slate-500" />
                Backend Status
              </span>
              <span
                title={isHealthy ? '200 OK (Reachable)' : health.errorMessage || 'Unreachable'}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold max-w-[175px] ${
                  isHealthy
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30'
                }`}
              >
                {isHealthy ? <CheckCircle2 className="w-3 h-3 shrink-0" /> : <AlertCircle className="w-3 h-3 shrink-0" />}
                <span className="truncate">{isHealthy ? '200 OK (Reachable)' : health.errorMessage || 'Unreachable'}</span>
              </span>
            </div>

            {/* Latency */}
            <div className="flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Activity className="w-3 h-3 text-slate-500" />
                Roundtrip Latency
              </span>
              <span className="font-mono text-[11px] text-slate-800 dark:text-slate-200 font-medium">
                {health.latencyMs !== null ? `${health.latencyMs} ms` : '—'}
              </span>
            </div>

            {/* Server Uptime */}
            <div className="flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Clock className="w-3 h-3 text-slate-500" />
                Server Uptime
              </span>
              <span className="font-mono text-[11px] text-slate-800 dark:text-slate-200">
                {formatUptime(health.uptime)}
              </span>
            </div>

            {/* Last Checked */}
            <div className="flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-400 text-[11px]">Last Checked</span>
              <span className="text-slate-600 dark:text-slate-400 text-[11px] font-mono">{relativeTime}</span>
            </div>
          </div>

          {/* Footer Note */}
          <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between text-[10px] text-slate-500">
            <span>Auto-polls every 30s</span>
            <span className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer" onClick={handlePing}>
              Force Refresh
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
