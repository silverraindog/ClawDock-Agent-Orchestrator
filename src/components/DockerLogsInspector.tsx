import React, { useState, useEffect, useRef } from 'react';
import { 
  Terminal, 
  Play, 
  Pause, 
  RefreshCw, 
  RotateCw,
  Download, 
  Copy, 
  Check, 
  Trash2, 
  Search, 
  Filter, 
  ArrowDown, 
  Clock, 
  AlertCircle, 
  AlertTriangle, 
  CheckCircle2, 
  Info,
  Maximize2,
  Minimize2
} from 'lucide-react';
import { AgentId } from '../types';
import { formatDockerLogsCommand, parseDockerTimestampedLine } from '../utils/dockerLogLine';
import { copyTextToClipboard } from '../utils/clipboard';
import { apiFetch } from '../utils/api/core';

interface DockerLogsInspectorProps {
  agentId: AgentId;
  agentName: string;
  containerId?: string;
  isContainerRunning?: boolean;
  onRestartContainer?: () => void;
  onOpenOpenClawDoctor?: () => void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

type LogLevel = 'all' | 'error' | 'warn' | 'info' | 'docker';

export const DockerLogsInspector: React.FC<DockerLogsInspectorProps> = ({
  agentId,
  agentName,
  containerId,
  isContainerRunning = true,
  onRestartContainer,
  onOpenOpenClawDoctor,
  onAddToast
}) => {
  const [logs, setLogs] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isPolling, setIsPolling] = useState(true);
  const [pollIntervalMs, setPollIntervalMs] = useState<number>(3000);
  const [filterText, setFilterText] = useState('');
  const [excludeText, setExcludeText] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [stripTimestampsOnCopy, setStripTimestampsOnCopy] = useState(false);
  const [manualCopyText, setManualCopyText] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState<LogLevel>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [copiedErrors, setCopiedErrors] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [lastFetchedTime, setLastFetchedTime] = useState<string>('');
  const [fetchLatencyMs, setFetchLatencyMs] = useState<number | null>(null);
  const [resolvedContainerId, setResolvedContainerId] = useState<string>(containerId || '');
  const [dockerCommand, setDockerCommand] = useState<string>(
    formatDockerLogsCommand(containerId, undefined, agentId)
  );
  const [logSource, setLogSource] = useState<'docker_logs' | 'buffer'>('buffer');

  const logsContainerRef = useRef<HTMLDivElement>(null);
  const isMountedRef = useRef(true);
  const eventSourceRef = useRef<EventSource | null>(null);

  const fetchLogs = async (isManual = false) => {
    if (isManual) setIsLoading(true);
    const start = performance.now();
    try {
      const timestamp = Date.now();
      const res = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/logs?tail=100&t=${timestamp}`, {
        headers: { 'Accept': 'application/json' },
        cache: 'no-store'
      });
      const elapsed = Math.round(performance.now() - start);
      setFetchLatencyMs(elapsed);

      if (res.ok) {
        const data = await res.json();
        if (data) {
          const cid = data.containerId || containerId || '';
          setResolvedContainerId(cid);
          setDockerCommand(data.command || formatDockerLogsCommand(cid, data.containerName, agentId));
          setLogSource(data.source === 'docker_logs' ? 'docker_logs' : 'buffer');
        }
        if (data && Array.isArray(data.logs)) {
          setLogs(data.logs.slice(-100));
          setLastFetchedTime(new Date().toLocaleTimeString());
        }
      }
    } catch (err: any) {
      if (isManual && onAddToast) {
        onAddToast('error', 'Log Fetch Failed', `Could not reach logs endpoint: ${err?.message || 'Error'}`);
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoading(false);
      }
    }
  };

  const hasMigrationError = logs.some(l => 
    l.includes('OpenClawStateDatabaseSchemaMigrationRequiredError') || 
    l.includes('audit-events-v2') || 
    l.includes('openclaw doctor --fix')
  );

  // Initial fetch + live SSE docker logs -f -t stream with polling fallback
  useEffect(() => {
    isMountedRef.current = true;
    setResolvedContainerId(containerId || '');
    setDockerCommand(formatDockerLogsCommand(containerId, undefined, agentId));
    fetchLogs(true);

    if (!isPolling) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return () => {
        isMountedRef.current = false;
      };
    }

    let intervalId: ReturnType<typeof setInterval> | null = null;
    let streamLines: string[] = [];
    let cancelled = false;

    const startFallbackPolling = () => {
      if (cancelled || intervalId) return;
      intervalId = setInterval(() => {
        fetchLogs(false);
      }, pollIntervalMs);
    };

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(`/api/agents/${encodeURIComponent(agentId)}/logs/stream?tail=100`);
        eventSourceRef.current = es;

        es.addEventListener('meta', (evt: MessageEvent) => {
          if (cancelled || !isMountedRef.current) return;
          try {
            const meta = JSON.parse(evt.data);
            streamLines = [];
            const cid = meta.containerId || containerId || '';
            setResolvedContainerId(cid);
            setDockerCommand(meta.command || formatDockerLogsCommand(cid, meta.containerName, agentId));
            setLogSource(meta.source === 'docker_logs' ? 'docker_logs' : 'buffer');
          } catch {}
        });

        es.addEventListener('log', (evt: MessageEvent) => {
          if (cancelled || !isMountedRef.current) return;
          try {
            const payload = JSON.parse(evt.data);
            if (typeof payload?.line === 'string' && payload.line.length > 0) {
              streamLines = [...streamLines, payload.line].slice(-100);
              setLogs(streamLines);
              setLastFetchedTime(new Date().toLocaleTimeString());
            }
          } catch {}
        });

        es.onerror = () => {
          if (cancelled) return;
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
          startFallbackPolling();
        };
      } catch {
        startFallbackPolling();
      }
    } else {
      startFallbackPolling();
    }

    return () => {
      cancelled = true;
      isMountedRef.current = false;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      if (intervalId) clearInterval(intervalId);
    };
  }, [agentId, containerId, isPolling, pollIntervalMs]);

  // Auto-scroll to bottom on new logs
  useEffect(() => {
    if (autoScroll && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  // Categorize log line severity
  const getLogSeverity = (log: string): 'error' | 'warn' | 'info' | 'docker' | 'normal' => {
    const l = log.toLowerCase();
    if (l.includes('error') || l.includes('fatal') || l.includes('exception') || l.includes('fail')) return 'error';
    if (l.includes('warn') || l.includes('warning')) return 'warn';
    if (l.includes('docker') || l.includes('engine') || l.includes('container')) return 'docker';
    if (l.includes('info') || l.includes('starting') || l.includes('ready') || l.includes('listening')) return 'info';
    return 'normal';
  };

  // Build safe matcher for search (plain substring or regex)
  let searchRegex: RegExp | null = null;
  let invalidRegex = false;
  if (useRegex && filterText.trim()) {
    try {
      searchRegex = new RegExp(filterText.trim(), 'i');
    } catch {
      invalidRegex = true;
    }
  }

  const excludeTerms = excludeText
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  // Filter logs based on search text, regex, exclude terms, and level filter
  const filteredLogs = logs.filter((log) => {
    const lower = log.toLowerCase();
    const matchesSearch = !filterText.trim()
      ? true
      : useRegex
      ? searchRegex ? searchRegex.test(log) : true
      : lower.includes(filterText.trim().toLowerCase());
    if (!matchesSearch) return false;

    if (excludeTerms.some((term) => lower.includes(term))) {
      return false;
    }

    if (levelFilter === 'all') return true;
    const severity = getLogSeverity(log);
    if (levelFilter === 'error') return severity === 'error';
    if (levelFilter === 'warn') return severity === 'warn';
    if (levelFilter === 'info') return severity === 'info';
    if (levelFilter === 'docker') return severity === 'docker';
    return true;
  });

  const formatLinesForCopy = (lines: string[]): string => {
    if (!stripTimestampsOnCopy) return lines.join('\n');
    return lines
      .map((line) => {
        const parsed = parseDockerTimestampedLine(line);
        return parsed.hasTimestamp ? parsed.message : line;
      })
      .join('\n');
  };

  const handleCopyLogs = async () => {
    const textToCopy = formatLinesForCopy(filteredLogs);
    const ok = await copyTextToClipboard(textToCopy);
    if (ok) {
      setCopied(true);
      setManualCopyText(null);
      if (onAddToast) onAddToast('info', 'Logs Copied', `${filteredLogs.length} log lines copied to clipboard.`);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setManualCopyText(textToCopy);
      if (onAddToast) onAddToast('info', 'Clipboard Blocked', 'Select the text below to copy manually.');
    }
  };

  const handleCopyErrors = async () => {
    const errorLines = logs.filter((l) => getLogSeverity(l) === 'error');
    const textToCopy = formatLinesForCopy(errorLines);
    const ok = await copyTextToClipboard(textToCopy);
    if (ok) {
      setCopiedErrors(true);
      setManualCopyText(null);
      if (onAddToast) onAddToast('info', 'Errors Copied', `${errorLines.length} error line(s) copied.`);
      setTimeout(() => setCopiedErrors(false), 2000);
    } else {
      setManualCopyText(textToCopy);
    }
  };

  const handleDownloadLogs = () => {
    const content = filteredLogs.join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${agentId}-docker-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    if (onAddToast) onAddToast('success', 'Logs Exported', `Saved log snapshot to disk.`);
  };

  const handleClearLogs = () => {
    setLogs([]);
    if (onAddToast) onAddToast('info', 'View Cleared', 'Log view cleared. New logs will appear on next poll.');
  };

  // Counts for badge metrics
  const errorCount = logs.filter(l => getLogSeverity(l) === 'error').length;
  const warnCount = logs.filter(l => getLogSeverity(l) === 'warn').length;

  return (
    <div className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 shadow-xl overflow-hidden transition-all ${
      isFullscreen ? 'fixed inset-4 z-50 flex flex-col bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur-md' : 'flex flex-col'
    }`}>
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 dark:text-indigo-400">
            <Terminal className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                Docker Live Logs Inspector
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 border border-slate-300 dark:border-slate-700">
                {agentName}
              </span>
              {isContainerRunning ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Live Container Stream
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                  Container Inactive
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 font-mono mt-0.5">
              $ {dockerCommand}
              {(resolvedContainerId || containerId) && (
                <span className="ml-2 text-slate-500">[{(resolvedContainerId || containerId || '').slice(0, 12)}]</span>
              )}
              <span className="ml-2 text-emerald-400/90">
                ({logSource === 'docker_logs' ? 'Docker -f -t' : 'Buffer'})
              </span>
              {fetchLatencyMs !== null && (
                <span className="ml-2 text-slate-600 dark:text-slate-400">({fetchLatencyMs}ms)</span>
              )}
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Polling Toggle */}
          <button
            id="docker-logs-pause-resume-btn"
            onClick={() => setIsPolling(!isPolling)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-all ${
              isPolling
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
            }`}
            title={isPolling ? 'Pause background polling' : 'Resume background polling'}
          >
            {isPolling ? (
              <>
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <Pause className="w-3 h-3" />
                <span className="hidden sm:inline">Streaming</span>
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-current" />
                <span className="hidden sm:inline">Paused</span>
              </>
            )}
          </button>

          {/* Polling Interval Select */}
          <select
            id="docker-logs-poll-interval"
            value={pollIntervalMs}
            onChange={(e) => setPollIntervalMs(Number(e.target.value))}
            className="appearance-none bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs px-2.5 py-1.5 rounded-lg focus:outline-none focus:border-indigo-500 font-mono cursor-pointer"
            title="Polling frequency"
          >
            <option value={1000}>1s poll</option>
            <option value={2000}>2s poll</option>
            <option value={3000}>3s poll</option>
            <option value={5000}>5s poll</option>
            <option value={10000}>10s poll</option>
          </select>

          {/* Restart Container Action */}
          {onRestartContainer && (
            <button
              id="docker-logs-restart-container-btn"
              onClick={onRestartContainer}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-700 dark:text-indigo-300 hover:text-slate-900 dark:hover:text-white border border-indigo-500/40 transition-colors text-xs font-medium"
              title={isContainerRunning ? `Restart ${agentName} Container` : `Start ${agentName} Container`}
            >
              <RotateCw className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span className="hidden md:inline">{isContainerRunning ? `Restart ${agentName}` : `Start ${agentName}`}</span>
            </button>
          )}

          {/* Force Refresh */}
          <button
            id="docker-logs-refresh-now"
            onClick={() => fetchLogs(true)}
            disabled={isLoading}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 transition-colors disabled:opacity-50 text-xs font-medium"
            title="Fetch logs from /api/agents/:agentId/logs now"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {/* Auto-scroll toggle */}
          <button
            id="docker-logs-autoscroll-toggle"
            onClick={() => setAutoScroll(!autoScroll)}
            className={`p-1.5 rounded-lg border text-xs transition-colors ${
              autoScroll 
                ? 'bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/40' 
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
            title={autoScroll ? 'Auto-scroll is ON' : 'Auto-scroll is OFF'}
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>

          {/* Copy Errors Quick Action */}
          {errorCount > 0 && (
            <button
              id="docker-logs-copy-errors-btn"
              onClick={() => void handleCopyErrors()}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-50 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-500/30 transition-colors text-[11px] font-medium"
              title="Copy only error lines"
            >
              {copiedErrors ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span className="hidden sm:inline">{copiedErrors ? 'Copied' : 'Copy Errors'}</span>
            </button>
          )}

          {/* Copy Logs */}
          <button
            id="docker-logs-copy-btn"
            onClick={() => void handleCopyLogs()}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 transition-colors"
            title="Copy visible logs"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>

          {/* Download Logs */}
          <button
            id="docker-logs-download-btn"
            onClick={handleDownloadLogs}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 transition-colors"
            title="Download log file"
          >
            <Download className="w-3.5 h-3.5" />
          </button>

          {/* Clear logs view */}
          <button
            id="docker-logs-clear-btn"
            onClick={handleClearLogs}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-900/30 text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 border border-slate-300 dark:border-slate-700 transition-colors text-xs font-medium"
            title="Clear current view"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Clear Logs</span>
          </button>

          {/* Fullscreen Toggle */}
          <button
            id="docker-logs-fullscreen-btn"
            onClick={() => setIsFullscreen(!isFullscreen)}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 transition-colors hidden sm:inline-flex"
            title={isFullscreen ? 'Exit Fullscreen' : 'Expand Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Migration Error Action Banner for OpenClaw */}
      {hasMigrationError && (
        <div className="p-3.5 bg-amber-500/10 border-b border-amber-500/30 flex flex-col sm:flex-row items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-2.5 text-amber-700 dark:text-amber-300 text-xs font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>OpenClaw logs suggest running doctor. Review the report and approve fixes in the Native configuration tab.</span>
          </div>
          <button
            id="openclaw-doctor-fix-btn"
            onClick={onOpenOpenClawDoctor}
            disabled={!onOpenOpenClawDoctor}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-sm transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>Open OpenClaw doctor</span>
          </button>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Search + Regex + Exclude Inputs */}
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              id="docker-logs-search-input"
              type="text"
              placeholder={useRegex ? 'Regex pattern (e.g. error|timeout)...' : 'Search container logs...'}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              className={`w-full pl-8 pr-14 py-1.5 rounded-lg bg-white dark:bg-slate-900 border text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none font-mono ${
                invalidRegex ? 'border-amber-500/70 focus:border-amber-400' : 'border-slate-300 dark:border-slate-700 focus:border-indigo-500'
              }`}
            />
            <div className="absolute right-1.5 top-1 flex items-center gap-1">
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  className="text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 text-xs px-1"
                  title="Clear search"
                >
                  ×
                </button>
              )}
              <button
                type="button"
                id="docker-logs-regex-toggle"
                onClick={() => setUseRegex((prev) => !prev)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border transition-colors ${
                  useRegex
                    ? 'bg-indigo-600/30 border-indigo-400/60 text-indigo-800 dark:text-indigo-200'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
                title="Toggle regular expression search"
              >
                .*
              </button>
            </div>
          </div>

          <input
            id="docker-logs-exclude-input"
            type="text"
            placeholder="Exclude (comma-sep)..."
            value={excludeText}
            onChange={(e) => setExcludeText(e.target.value)}
            className="w-40 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-500 font-mono"
            title="Hide lines matching any comma-separated term"
          />

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={stripTimestampsOnCopy}
              onChange={(e) => setStripTimestampsOnCopy(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-indigo-500"
            />
            <span>Strip timestamps on copy</span>
          </label>
        </div>

        {/* Severity Category Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto text-xs">
          <button
            onClick={() => setLevelFilter('all')}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              levelFilter === 'all'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            All ({logs.length})
          </button>

          <button
            onClick={() => setLevelFilter('error')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-all font-medium ${
              levelFilter === 'error'
                ? 'bg-rose-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30'
            }`}
          >
            <AlertCircle className="w-3 h-3" />
            Errors ({errorCount})
          </button>

          <button
            onClick={() => setLevelFilter('warn')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-all font-medium ${
              levelFilter === 'warn'
                ? 'bg-amber-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30'
            }`}
          >
            <AlertTriangle className="w-3 h-3" />
            Warnings ({warnCount})
          </button>

          <button
            onClick={() => setLevelFilter('docker')}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              levelFilter === 'docker'
                ? 'bg-cyan-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-cyan-600 dark:text-cyan-400 hover:bg-cyan-50 dark:hover:bg-cyan-950/30'
            }`}
          >
            Engine
          </button>
        </div>
      </div>

      {manualCopyText !== null && (
        <div className="p-3 bg-slate-50 dark:bg-slate-950 border-b border-indigo-500/30 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-indigo-800 dark:text-indigo-200">
            <span>Clipboard access is blocked. Select all and press Ctrl+C / Cmd+C to copy:</span>
            <button
              type="button"
              onClick={() => setManualCopyText(null)}
              className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800"
            >
              Close
            </button>
          </div>
          <textarea
            readOnly
            value={manualCopyText}
            onFocus={(e) => e.currentTarget.select()}
            rows={4}
            className="w-full rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-2 font-mono text-[11px] text-slate-800 dark:text-slate-200"
          />
        </div>
      )}

      {/* Terminal Content Body */}
      <div
        ref={logsContainerRef}
        id="docker-logs-console-window"
        className={`bg-slate-50 dark:bg-slate-950 font-mono text-xs text-slate-700 dark:text-slate-300 p-4 overflow-y-auto leading-relaxed select-text ${
          isFullscreen ? 'flex-1 min-h-[400px]' : 'h-80 max-h-96'
        }`}
      >
        {filteredLogs.length > 0 ? (
          <div className="space-y-1">
            {filteredLogs.map((log, idx) => {
              const severity = getLogSeverity(log);
              const parsed = parseDockerTimestampedLine(log);
              return (
                <div 
                  key={idx} 
                  className={`group flex items-start gap-2 px-1.5 py-0.5 rounded hover:bg-slate-100/60 dark:hover:bg-slate-900/60 transition-colors font-mono ${
                    severity === 'error'
                      ? 'bg-rose-50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300 border-l-2 border-rose-500 pl-2'
                      : severity === 'warn'
                      ? 'bg-amber-50 dark:bg-amber-950/20 text-amber-700 dark:text-amber-300 border-l-2 border-amber-500 pl-2'
                      : severity === 'docker'
                      ? 'text-cyan-700 dark:text-cyan-300'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="text-slate-600 select-none text-[10px] w-8 text-right shrink-0 pt-0.5">
                    {idx + 1}
                  </span>
                  {parsed.hasTimestamp && (
                    <span className="text-indigo-300/75 text-[10px] shrink-0 pt-0.5">
                      {parsed.timestamp}
                    </span>
                  )}
                  <span className="break-all whitespace-pre-wrap flex-1">
                    {parsed.hasTimestamp ? parsed.message : log}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-center py-12 text-slate-500">
            <Terminal className="w-8 h-8 mb-2 opacity-40 text-indigo-600 dark:text-indigo-400" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">No logs found matching your filter criteria.</p>
            <p className="text-xs text-slate-600 mt-1">
              Container is active and polling `/api/agents/{agentId}/logs`.
            </p>
            {filterText && (
              <button
                onClick={() => setFilterText('')}
                className="mt-3 px-3 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 text-xs font-sans hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                Clear Search Filter
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <div className="flex items-center justify-between px-4 py-2 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 font-mono">
        <div className="flex items-center gap-3">
          <span>Total: <strong className="text-slate-700 dark:text-slate-300">{logs.length}</strong> lines</span>
          <span>Showing: <strong className="text-indigo-700 dark:text-indigo-300">{filteredLogs.length}</strong></span>
          {lastFetchedTime && (
            <span className="hidden sm:inline flex items-center gap-1">
              <Clock className="w-3 h-3 text-slate-600" />
              Last polled: {lastFetchedTime}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500">
            {isPolling ? `Auto-polling every ${pollIntervalMs / 1000}s` : 'Polling paused'}
          </span>
          <span className={`w-2 h-2 rounded-full ${isPolling ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
        </div>
      </div>
    </div>
  );
};
