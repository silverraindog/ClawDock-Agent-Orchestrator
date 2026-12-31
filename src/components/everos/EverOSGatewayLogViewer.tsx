import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { EverosGatewayLogEntry } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import { apiFetch } from '../../utils/api/core';

export interface EverOSGatewayLogViewerProps {
  apiBase?: string;
  onRunVerification?: () => void;
  refreshSignal?: number;
}

export const EverOSGatewayLogViewer: React.FC<EverOSGatewayLogViewerProps> = ({
  apiBase,
  onRunVerification,
  refreshSignal = 0,
}) => {
  const [logs, setLogs] = useState<EverosGatewayLogEntry[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'ok' | 'error'>('all');
  const [methodFilter, setMethodFilter] = useState<'ALL' | 'GET' | 'POST'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [streamState, setStreamState] = useState<'connecting' | 'streaming' | 'polling' | 'paused'>('connecting');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchLogsSnapshot = useCallback(async () => {
    try {
      const res = await apiFetch('/api/everos/gateway-logs?limit=120', { timeoutMs: 10000 });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        setFetchError(data?.error || `Failed to load gateway logs (HTTP ${res.status})`);
        return;
      }
      const nextLogs = Array.isArray(data.logs) ? (data.logs as EverosGatewayLogEntry[]) : [];
      setLogs(nextLogs);
      setTotalCount(typeof data.totalCount === 'number' ? data.totalCount : nextLogs.length);
      setFetchError(null);
      setSelectedId((prev) => (prev && nextLogs.some((item) => item.id === prev) ? prev : nextLogs[0]?.id ?? null));
    } catch (err: any) {
      setFetchError(err?.message || 'Unable to fetch EverOS gateway logs.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLogsSnapshot();
  }, [fetchLogsSnapshot, refreshSignal]);

  useEffect(() => {
    if (isPaused) {
      setStreamState('paused');
      return;
    }
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      setStreamState('polling');
      const timer = setInterval(() => {
        void fetchLogsSnapshot();
      }, 4000);
      return () => clearInterval(timer);
    }

    setStreamState('connecting');
    const es = new EventSource('/api/everos/gateway-logs/stream');

    es.addEventListener('gateway-snapshot', (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(ev.data);
        const nextLogs = Array.isArray(payload.logs) ? (payload.logs as EverosGatewayLogEntry[]) : [];
        setLogs(nextLogs);
        setTotalCount(typeof payload.totalCount === 'number' ? payload.totalCount : nextLogs.length);
        setSelectedId((prev) => (prev && nextLogs.some((item) => item.id === prev) ? prev : nextLogs[0]?.id ?? null));
        setStreamState('streaming');
        setIsLoading(false);
        setFetchError(null);
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener('gateway-event', (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload?.entry) {
          const entry = payload.entry as EverosGatewayLogEntry;
          setLogs((prev) => {
            if (prev.some((existing) => existing.id === entry.id)) return prev;
            return [entry, ...prev].slice(0, 120);
          });
          setTotalCount((prev) => (typeof payload.totalCount === 'number' ? payload.totalCount : prev + 1));
          setSelectedId((prev) => prev || entry.id);
        }
        setStreamState('streaming');
      } catch {
        // ignore malformed frame
      }
    });

    es.onerror = () => {
      setStreamState('polling');
    };

    return () => {
      es.close();
    };
  }, [isPaused, fetchLogsSnapshot]);

  const handleClearLogs = async () => {
    try {
      const res = await apiFetch('/api/everos/gateway-logs', { method: 'DELETE', timeoutMs: 10000 });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setFetchError(data?.error || `Failed to clear gateway logs (HTTP ${res.status})`);
        return;
      }
      setLogs([]);
      setTotalCount(0);
      setSelectedId(null);
    } catch (err: any) {
      setFetchError(err?.message || 'Failed to clear EverOS gateway logs.');
    }
  };

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((item) => {
      if (outcomeFilter === 'ok' && !item.ok) return false;
      if (outcomeFilter === 'error' && item.ok) return false;
      if (methodFilter !== 'ALL' && item.method !== methodFilter) return false;
      if (!q) return true;
      const haystack = `${item.endpointPath} ${item.operation} ${item.error || ''} ${JSON.stringify(item.requestPayload ?? '')} ${JSON.stringify(item.responsePayload ?? '')}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [logs, outcomeFilter, methodFilter, searchQuery]);

  const selectedEntry = useMemo(
    () => filteredLogs.find((item) => item.id === selectedId) || filteredLogs[0] || null,
    [filteredLogs, selectedId]
  );

  const handleCopyPayload = (text: string, key: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 1800);
      }
    });
  };

  const streamLabel =
    streamState === 'streaming'
      ? 'Live Stream Connected'
      : streamState === 'paused'
        ? 'Stream Paused'
        : streamState === 'polling'
          ? 'Polling Mode'
          : 'Connecting Stream';

  return (
    <section
      aria-label="EverOS API Gateway Request and Response Event Log Viewer"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
    >
      {/* Top Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
              EverOS API Gateway Event Log
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span
                className={`w-2 h-2 rounded-full ${
                  streamState === 'streaming'
                    ? 'bg-emerald-500'
                    : streamState === 'paused'
                      ? 'bg-amber-500'
                      : 'bg-slate-400'
                }`}
              />
              <span
                className={
                  streamState === 'streaming'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : streamState === 'paused'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-600 dark:text-slate-300'
                }
              >
                {streamLabel}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{totalCount} captured exchanges</span>
            {apiBase && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono truncate max-w-xs">{apiBase}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented outcome filter */}
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {(['all', 'ok', 'error'] as const).map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setOutcomeFilter(val)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  outcomeFilter === val
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {val === 'all' ? 'All' : val === 'ok' ? 'Success' : 'Errors'}
              </button>
            ))}
          </div>

          {/* Method filter */}
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {(['ALL', 'GET', 'POST'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethodFilter(m)}
                className={`px-2.5 py-1 rounded-md text-xs font-mono font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  methodFilter === m
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            id="everos-gateway-stream-toggle"
            onClick={() => setIsPaused((prev) => !prev)}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            <span>{isPaused ? 'Resume' : 'Pause'}</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchLogsSnapshot()}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            title="Refresh EverOS gateway logs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => void handleClearLogs()}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-rose-50 dark:hover:bg-rose-950/30 hover:border-rose-300 dark:hover:border-rose-500/40 text-slate-700 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-300 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            title="Clear captured gateway logs"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter events by endpoint path, operation, error, or JSON payload..."
          className="w-full pl-9 pr-3.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
        />
      </div>

      {fetchError && (
        <div
          role="alert"
          className="p-3 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{fetchError}</span>
        </div>
      )}

      {/* Main Split View: Event Feed + Request/Response Inspector */}
      {isLoading ? (
        <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-lg">
          Loading EverOS gateway telemetry...
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="p-8 text-center space-y-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/50 dark:bg-slate-950/40">
          <Radio className="w-6 h-6 text-slate-400 mx-auto" />
          <div className="space-y-1">
            <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No EverOS Gateway Payloads Captured Yet
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Every outbound call from ClawDock to the EverOS gateway (<span className="font-mono">/health</span> and <span className="font-mono">/api/v2/*</span>) appears here in real time with its sanitized request and response JSON payloads.
            </p>
          </div>
          {onRunVerification && (
            <button
              type="button"
              onClick={onRunVerification}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Run Live Probes Now
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* Left Column: Event Stream List */}
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex flex-col max-h-[460px]">
            <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between">
              <span>Gateway Exchange</span>
              <span className="font-mono tabular-nums">Status / Latency</span>
            </div>
            <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80 overflow-y-auto flex-1">
              {filteredLogs.map((entry) => {
                const isSelected = selectedEntry?.id === entry.id;
                const timeStr = new Date(entry.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                });
                const statusLabel = entry.status !== null ? `${entry.status}` : 'ERR';

                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedId(entry.id)}
                    className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50 dark:bg-indigo-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-mono">
                        <span className="font-semibold text-indigo-700 dark:text-indigo-300 shrink-0">
                          {entry.method}
                        </span>
                        <span className="text-slate-900 dark:text-slate-100 truncate">
                          {entry.endpointPath}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                        <span>{timeStr}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{entry.operation}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0 space-y-0.5 font-mono tabular-nums">
                      <div
                        className={`text-xs font-semibold ${
                          entry.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : entry.status !== null
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {entry.ok ? `OK ${statusLabel}` : `FAIL ${statusLabel}`}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {entry.latencyMs} ms
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Column: Payload Inspector */}
          {selectedEntry && (
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/60 dark:bg-slate-950/60 p-4 space-y-4 flex flex-col max-h-[460px] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800 text-xs">
                <div className="font-mono text-slate-800 dark:text-slate-200 break-all">
                  <span className="font-semibold text-indigo-700 dark:text-indigo-300 mr-1.5">
                    {selectedEntry.method}
                  </span>
                  {selectedEntry.targetUrl}
                </div>
                <div className="flex items-center gap-2 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span
                    className={
                      selectedEntry.ok
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : 'text-rose-700 dark:text-rose-400 font-semibold'
                    }
                  >
                    {selectedEntry.ok
                      ? `HTTP ${selectedEntry.status ?? 200}`
                      : selectedEntry.status !== null
                        ? `HTTP ${selectedEntry.status}`
                        : 'Unreachable'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedEntry.latencyMs} ms</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedEntry.operation}</span>
                </div>
              </div>

              {selectedEntry.error && (
                <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 font-mono break-all">
                  {selectedEntry.error}
                </div>
              )}

              {/* Request Payload */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Request Payload</span>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyPayload(
                        selectedEntry.requestPayload !== null && selectedEntry.requestPayload !== undefined
                          ? JSON.stringify(selectedEntry.requestPayload, null, 2)
                          : 'null',
                        `req-${selectedEntry.id}`
                      )
                    }
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {copiedKey === `req-${selectedEntry.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>Copy Request</span>
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto max-h-40">
                  {selectedEntry.requestPayload !== null && selectedEntry.requestPayload !== undefined
                    ? JSON.stringify(selectedEntry.requestPayload, null, 2)
                    : '(No request body)'}
                </pre>
              </div>

              {/* Response Payload */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Response Payload</span>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyPayload(
                        selectedEntry.responsePayload !== null && selectedEntry.responsePayload !== undefined
                          ? JSON.stringify(selectedEntry.responsePayload, null, 2)
                          : 'null',
                        `res-${selectedEntry.id}`
                      )
                    }
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {copiedKey === `res-${selectedEntry.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>Copy Response</span>
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto max-h-48">
                  {selectedEntry.responsePayload !== null && selectedEntry.responsePayload !== undefined
                    ? JSON.stringify(selectedEntry.responsePayload, null, 2)
                    : selectedEntry.error
                      ? `Unavailable: ${selectedEntry.error}`
                      : '(Empty response body)'}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
