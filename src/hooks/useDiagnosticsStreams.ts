import { useCallback, useEffect, useState } from 'react';
import type { LLMHealthReport } from '../types';
import { fetchLLMHealth } from '../utils/apiBridge';
import { getApiAuthHeaders } from '../utils/api/core';

export interface StreamedRequestLog {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  pathname: string;
  status: number;
  durationMs: number;
  clientIp?: string;
  payload?: unknown;
  requestHeaders?: Record<string, string>;
  stackTrace?: string;
}

export interface StreamedApiHealth {
  status: 'ok' | 'unhealthy' | string;
  uptime?: number;
  timestamp?: string;
}

export interface StreamedFleetPayload {
  agentStates?: Record<string, Record<string, unknown>>;
  timestamp?: string;
}

interface DiagnosticsWindow extends Window {
  serverRequestLogs?: StreamedRequestLog[];
  __SERVER_REQUEST_LOGS__?: StreamedRequestLog[];
  __SERVER_REQUEST_LOGS_STORE__?: {
    getLogs: () => StreamedRequestLog[];
    refresh: () => Promise<void>;
    clear: () => Promise<void>;
  };
}

export interface StreamedDockerSocketLog {
  id: string;
  timestamp: string;
  isoTimestamp?: string;
  success: boolean;
  status?: 'connected' | 'failed';
  errorCode?: string | null;
  error?: string | null;
  socketPath: string;
  details: string;
}

type Listener<T> = (data: T, error: string | null) => void;

interface SharedSseChannel<T> {
  source: EventSource | null;
  lastData: T | null;
  lastError: string | null;
  listeners: Set<Listener<T>>;
}

function createSharedSseChannel<T>(url: string, eventName: string) {
  const channel: SharedSseChannel<T> = {
    source: null,
    lastData: null,
    lastError: null,
    listeners: new Set(),
  };

  const notify = () => {
    for (const listener of channel.listeners) {
      try {
        if (channel.lastData !== null) {
          listener(channel.lastData, channel.lastError);
        } else if (channel.lastError) {
          listener([] as unknown as T, channel.lastError);
        }
      } catch {
        // Isolate subscriber errors
      }
    }
  };

  const subscribe = (listener: Listener<T>, onUnavailable?: () => void): (() => void) => {
    channel.listeners.add(listener);
    if (channel.lastData !== null) {
      listener(channel.lastData, channel.lastError);
    }

    if (!channel.source) {
      if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
        try {
          const es = new EventSource(url);
          channel.source = es;

          es.addEventListener(eventName, (evt: MessageEvent) => {
            if (channel.source !== es) return;
            try {
              const parsed = JSON.parse(evt.data);
              channel.lastData = parsed;
              channel.lastError = null;
              notify();
            } catch {
              // Ignore malformed frames
            }
          });

          es.onerror = () => {
            if (channel.source !== es) return;
            if (es.readyState === EventSource.CLOSED) {
              channel.lastError = `SSE stream ${url} closed`;
              notify();
            }
          };
        } catch (err: unknown) {
          channel.lastError =
            err instanceof Error ? err.message : `Unable to open SSE stream ${url}`;
          onUnavailable?.();
        }
      } else {
        onUnavailable?.();
      }
    }

    return () => {
      channel.listeners.delete(listener);
      if (channel.listeners.size === 0 && channel.source) {
        channel.source.close();
        channel.source = null;
      }
    };
  };

  const publish = (data: T) => {
    channel.lastData = data;
    channel.lastError = null;
    notify();
  };

  return { subscribe, publish, getLastData: () => channel.lastData };
}

const requestLogsChannel = createSharedSseChannel<{ logs?: StreamedRequestLog[] }>(
  '/api/diagnostics/request-logs/stream',
  'request-logs'
);

const dockerSocketLogsChannel = createSharedSseChannel<{ logs?: StreamedDockerSocketLog[] }>(
  '/api/docker/socket-logs/stream',
  'socket-logs'
);

const llmHealthChannel = createSharedSseChannel<LLMHealthReport>(
  '/api/health/llm/stream',
  'llm-health'
);

const apiHealthChannel = createSharedSseChannel<StreamedApiHealth>(
  '/api/health/stream',
  'api-health'
);

const fleetStatusChannel = createSharedSseChannel<StreamedFleetPayload>(
  '/api/agents/fleet/stream',
  'fleet'
);

function syncWindowRequestLogs(logs: StreamedRequestLog[]) {
  if (typeof window !== 'undefined') {
    const w = window as DiagnosticsWindow;
    w.serverRequestLogs = logs;
    w.__SERVER_REQUEST_LOGS__ = logs;
    window.dispatchEvent(new CustomEvent('serverRequestLogsUpdated', { detail: logs }));
  }
}

export function useServerRequestLogsStream() {
  const [logs, setLogs] = useState<StreamedRequestLog[]>(() => {
    const cached = requestLogsChannel.getLastData()?.logs;
    if (Array.isArray(cached) && cached.length > 0) return cached;
    if (typeof window !== 'undefined') {
      const w = window as DiagnosticsWindow;
      if (Array.isArray(w.serverRequestLogs)) return w.serverRequestLogs;
    }
    return [];
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/diagnostics/request-logs', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const data = await res.json();
      const nextLogs: StreamedRequestLog[] = Array.isArray(data?.logs) ? data.logs : [];
      setLogs(nextLogs);
      requestLogsChannel.publish({ logs: nextLogs });
      syncWindowRequestLogs(nextLogs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch server request logs');
    } finally {
      setLoading(false);
    }
  }, []);

  const clearLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/diagnostics/clear', {
        method: 'POST',
        headers: { ...getApiAuthHeaders() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      setLogs([]);
      requestLogsChannel.publish({ logs: [] });
      syncWindowRequestLogs([]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear logs');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsub = requestLogsChannel.subscribe(
      (payload, streamErr) => {
        if (streamErr) {
          setError(streamErr);
          return;
        }
        const nextLogs = Array.isArray(payload?.logs) ? payload.logs : [];
        setLogs(nextLogs);
        setError(null);
        syncWindowRequestLogs(nextLogs);
      },
      () => {
        // Fallback already triggered by initial refresh()
      }
    );
    return unsub;
  }, [refresh]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const w = window as DiagnosticsWindow;
      w.serverRequestLogs = logs;
      w.__SERVER_REQUEST_LOGS_STORE__ = {
        getLogs: () => logs,
        refresh,
        clear: clearLogs,
      };
    }
  }, [logs, refresh, clearLogs]);

  return { serverRequestLogs: logs, loading, error, refresh, clearLogs };
}

export function useDockerSocketLogsStream(limit = 50) {
  const [logs, setLogs] = useState<StreamedDockerSocketLog[]>(() => {
    const cached = dockerSocketLogsChannel.getLastData()?.logs;
    return Array.isArray(cached) ? cached.slice(0, limit) : [];
  });
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    async (probe = false) => {
      if (probe) setProbing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch(probe ? '/api/docker/socket-logs?probe=1' : '/api/docker/socket-logs', {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const nextLogs: StreamedDockerSocketLog[] = Array.isArray(data?.logs) ? data.logs : [];
        setLogs(nextLogs.slice(0, limit));
        dockerSocketLogsChannel.publish({ logs: nextLogs });
      } catch (err: unknown) {
        setError(
          err instanceof Error ? err.message : 'Failed to fetch Docker socket connection logs'
        );
      } finally {
        setLoading(false);
        setProbing(false);
      }
    },
    [limit]
  );

  useEffect(() => {
    void refresh(false);
    const unsub = dockerSocketLogsChannel.subscribe((payload, streamErr) => {
      if (streamErr) {
        setError(streamErr);
        return;
      }
      const nextLogs = Array.isArray(payload?.logs) ? payload.logs : [];
      setLogs(nextLogs.slice(0, limit));
      setError(null);
    });
    return unsub;
  }, [limit, refresh]);

  return { logs, loading, probing, error, refresh };
}

export function useLLMHealthStream() {
  const [healthReport, setHealthReport] = useState<LLMHealthReport | null>(() => llmHealthChannel.getLastData());
  const [loading, setLoading] = useState(() => !llmHealthChannel.getLastData());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    try {
      const data = await fetchLLMHealth(forceRefresh);
      if (data) {
        setHealthReport(data);
        setError(null);
        llmHealthChannel.publish(data);
      } else {
        setError('Unable to fetch live LLM provider health status from /api/health.');
      }
    } catch (err: unknown) {
      setHealthReport(null);
      setError(err instanceof Error ? err.message : 'LLM health monitor failed to connect.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh(false);
    const unsub = llmHealthChannel.subscribe((payload, streamErr) => {
      if (streamErr) {
        setError(streamErr);
        return;
      }
      if (payload && typeof payload === 'object' && Array.isArray(payload.providers)) {
        setHealthReport(payload);
        setError(null);
        setLoading(false);
      }
    });
    return unsub;
  }, [refresh]);

  return { healthReport, loading, refreshing, error, refresh };
}

export function useApiHealthStream(onUpdate: (data: StreamedApiHealth) => void) {
  useEffect(() => {
    const unsub = apiHealthChannel.subscribe((payload, streamErr) => {
      if (streamErr || !payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      if (typeof payload.status === 'string') {
        onUpdate(payload);
      }
    });
    return unsub;
  }, [onUpdate]);
}

export function useFleetStatusStream(
  onUpdate: (payload: StreamedFleetPayload) => void,
  enabled = true
) {
  useEffect(() => {
    if (!enabled) return;
    const unsub = fleetStatusChannel.subscribe((payload, streamErr) => {
      if (streamErr || !payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      if (payload.agentStates && typeof payload.agentStates === 'object') {
        onUpdate(payload);
      }
    });
    return unsub;
  }, [enabled, onUpdate]);
}

export function useAgentLogStream(agentId: string | undefined, enabled: boolean, tail = 150) {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    if (!enabled || !agentId) return;

    let cancelled = false;
    let buffer: string[] = [];

    const fetchInitial = async () => {
      try {
        const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/logs?tail=${tail}`, {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) return;
        const data = await res.json();
        if (Array.isArray(data?.logs) && !cancelled) {
          buffer = data.logs.slice(-tail).map((l: unknown) => String(l));
          setLines(buffer);
        }
      } catch {
        // Keep last known lines
      }
    };

    void fetchInitial();

    if (typeof window === 'undefined' || typeof window.EventSource !== 'function') {
      return () => {
        cancelled = true;
      };
    }

    let es: EventSource | null = null;
    try {
      es = new EventSource(`/api/agents/${encodeURIComponent(agentId)}/logs/stream?tail=${tail}`);
      es.addEventListener('meta', () => {
        if (cancelled) return;
        buffer = [];
      });
      es.addEventListener('log', (evt: MessageEvent) => {
        if (cancelled) return;
        try {
          const payload = JSON.parse(evt.data);
          if (typeof payload?.line === 'string' && payload.line.length > 0) {
            buffer = [...buffer, payload.line].slice(-tail);
            setLines(buffer);
          }
        } catch {
          // Ignore malformed log line
        }
      });
    } catch {
      // Fallback already fetched once above
    }

    return () => {
      cancelled = true;
      es?.close();
    };
  }, [agentId, enabled, tail]);

  return lines;
}
