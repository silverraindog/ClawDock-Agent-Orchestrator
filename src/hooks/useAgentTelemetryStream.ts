import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../utils/api/core';
import { opsApi } from '../utils/api/enterprise';

export interface TelemetryHistoryPoint {
  time: string;
  cpu: number;
  memoryMb: number;
  memoryPct: number;
}

export interface AgentMetricsSnapshot {
  success: boolean;
  agentId: string;
  status: string;
  containerId?: string;
  available?: boolean;
  reason?: string;
  cpuUsagePct: number;
  memoryUsageMb: number;
  memoryUsagePct: number;
  maxMemoryMb?: number;
  timestamp: string;
  history: TelemetryHistoryPoint[];
}

export type TelemetryStreamStatus = 'sse' | 'reconnecting' | 'paused' | 'unavailable';

export interface TelemetryAlertThresholds {
  cpuWarn: number;
  cpuCrit: number;
  memWarn: number;
  memCrit: number;
}

export const DEFAULT_TELEMETRY_ALERT_THRESHOLDS: TelemetryAlertThresholds = {
  cpuWarn: 65,
  cpuCrit: 85,
  memWarn: 65,
  memCrit: 85,
};

interface StreamEntry {
  source: EventSource | null;
  status: TelemetryStreamStatus;
  lastSnapshot: AgentMetricsSnapshot | null;
  lastError: string | null;
  listeners: Set<(snapshot: AgentMetricsSnapshot | null, status: TelemetryStreamStatus, error: string | null) => void>;
}

const activeStreams = new Map<string, StreamEntry>();

function notifyEntry(entry: StreamEntry) {
  for (const listener of entry.listeners) {
    try {
      listener(entry.lastSnapshot, entry.status, entry.lastError);
    } catch {}
  }
}

export function normalizeMetricsSnapshot(raw: Record<string, unknown> | null | undefined, fallbackAgentId = ''): AgentMetricsSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawHist = Array.isArray(raw.history) ? raw.history : [];
  const history: TelemetryHistoryPoint[] = rawHist
    .filter((pt): pt is Record<string, unknown> => Boolean(pt && typeof pt === 'object'))
    .slice(-24)
    .map((pt) => ({
      time: String(pt.time || new Date().toLocaleTimeString()),
      cpu: Number(pt.cpu ?? 0),
      memoryMb: Number(pt.memoryMb ?? pt.memory ?? 0),
      memoryPct: Number(pt.memoryPct ?? 0),
    }));
  const latest = history.length > 0 ? history[history.length - 1] : null;
  const rawCpu = raw.cpuUsagePct;
  const rawMem = raw.memoryUsageMb;
  const rawMemPct = raw.memoryUsagePct;
  const hasExplicitUnavailable = raw.available === false;
  const hasNumericMetrics =
    !hasExplicitUnavailable &&
    (typeof rawCpu === 'number' || typeof rawMem === 'number' || history.length > 0);
  const status = String(raw.status || 'stopped');
  return {
    success: raw.success !== false,
    agentId: String(raw.agentId || fallbackAgentId),
    status,
    containerId: typeof raw.containerId === 'string' ? raw.containerId : undefined,
    available: hasNumericMetrics,
    reason:
      typeof raw.reason === 'string'
        ? raw.reason
        : hasNumericMetrics
          ? undefined
          : status !== 'running'
            ? 'Agent offline'
            : 'Docker stats unavailable',
    cpuUsagePct: hasNumericMetrics ? Number(rawCpu ?? latest?.cpu ?? 0) : 0,
    memoryUsageMb: hasNumericMetrics ? Number(rawMem ?? latest?.memoryMb ?? 0) : 0,
    memoryUsagePct: hasNumericMetrics ? Number(rawMemPct ?? latest?.memoryPct ?? 0) : 0,
    maxMemoryMb: typeof raw.maxMemoryMb === 'number' ? raw.maxMemoryMb : undefined,
    timestamp: String(raw.timestamp || latest?.time || new Date().toLocaleTimeString()),
    history: hasNumericMetrics ? history : [],
  };
}

function subscribeSharedAgentSse(
  agentId: string,
  listener: (snapshot: AgentMetricsSnapshot | null, status: TelemetryStreamStatus, error: string | null) => void
): () => void {
  let entry = activeStreams.get(agentId);
  if (!entry) {
    entry = {
      source: null,
      status: 'sse',
      lastSnapshot: null,
      lastError: null,
      listeners: new Set(),
    };
    activeStreams.set(agentId, entry);
  }
  entry.listeners.add(listener);

  if (entry.lastSnapshot) {
    listener(entry.lastSnapshot, entry.status, entry.lastError);
  }

  if (!entry.source) {
    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        const src = new EventSource(`/api/agents/${encodeURIComponent(agentId)}/metrics/stream`);
        entry.source = src;
        entry.status = 'sse';

        src.onopen = () => {
          const cur = activeStreams.get(agentId);
          if (!cur || cur.source !== src) return;
          cur.status = 'sse';
          cur.lastError = null;
          notifyEntry(cur);
        };

        src.addEventListener('metrics', (evt: MessageEvent) => {
          const cur = activeStreams.get(agentId);
          if (!cur || cur.source !== src) return;
          try {
            const parsed = JSON.parse(evt.data);
            const normalized = normalizeMetricsSnapshot(parsed, agentId);
            if (normalized) {
              cur.lastSnapshot = normalized;
              cur.status = 'sse';
              cur.lastError = null;
              notifyEntry(cur);
            }
          } catch {}
        });

        src.onerror = () => {
          const cur = activeStreams.get(agentId);
          if (!cur || cur.source !== src) return;
          cur.status = 'reconnecting';
          if (src.readyState === EventSource.CLOSED) {
            cur.lastError = 'SSE telemetry stream closed cleanly';
          }
          notifyEntry(cur);
        };
      } catch (err: unknown) {
        entry.status = 'unavailable';
        entry.lastError =
          err instanceof Error ? err.message : 'Unable to connect SSE telemetry stream';
        notifyEntry(entry);
      }
    } else {
      entry.status = 'unavailable';
      notifyEntry(entry);
    }
  }

  return () => {
    const cur = activeStreams.get(agentId);
    if (!cur) return;
    cur.listeners.delete(listener);
    if (cur.listeners.size === 0) {
      cur.source?.close();
      cur.source = null;
      activeStreams.delete(agentId);
    }
  };
}

export function useAgentTelemetryStream(
  agentId: string | undefined,
  options: { enabled?: boolean; paused?: boolean; initialHistory?: TelemetryHistoryPoint[] } = {}
) {
  const { enabled = true, paused = false, initialHistory } = options;
  const [snapshot, setSnapshot] = useState<AgentMetricsSnapshot | null>(() => {
    if (initialHistory && agentId) {
      const last = initialHistory[initialHistory.length - 1];
      return {
        success: true,
        agentId,
        status: 'running',
        cpuUsagePct: last?.cpu ?? 0,
        memoryUsageMb: last?.memoryMb ?? 0,
        memoryUsagePct: last?.memoryPct ?? 0,
        timestamp: last?.time ?? '',
        history: initialHistory,
      };
    }
    return agentId ? activeStreams.get(agentId)?.lastSnapshot || null : null;
  });
  const [streamStatus, setStreamStatus] = useState<TelemetryStreamStatus>(() =>
    paused || !enabled ? 'paused' : 'sse'
  );
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refreshOnce = useCallback(async () => {
    if (!agentId || agentId === 'undefined') return;
    setRefreshing(true);
    try {
      const res = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/metrics`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const norm = normalizeMetricsSnapshot(data, agentId);
      if (norm) {
        setSnapshot(norm);
        const entry = activeStreams.get(agentId);
        if (entry) {
          entry.lastSnapshot = norm;
          entry.lastError = null;
        }
        setError(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to fetch container metrics');
    } finally {
      setRefreshing(false);
    }
  }, [agentId]);

  useEffect(() => {
    if (!agentId || agentId === 'undefined' || !enabled || paused) {
      setStreamStatus('paused');
      return;
    }
    if (initialHistory) {
      const last = initialHistory[initialHistory.length - 1];
      setSnapshot({
        success: true,
        agentId,
        status: 'running',
        cpuUsagePct: last?.cpu ?? 0,
        memoryUsageMb: last?.memoryMb ?? 0,
        memoryUsagePct: last?.memoryPct ?? 0,
        timestamp: last?.time ?? '',
        history: initialHistory,
      });
      setStreamStatus('sse');
      return;
    }

    const unsub = subscribeSharedAgentSse(agentId, (nextSnap, nextStatus, nextErr) => {
      if (nextSnap) setSnapshot(nextSnap);
      setStreamStatus(nextStatus);
      setError(nextErr);
      if (nextStatus === 'unavailable' && !nextSnap) {
        void refreshOnce();
      }
    });

    return unsub;
  }, [agentId, enabled, paused, initialHistory, refreshOnce]);

  return {
    snapshot,
    history: snapshot?.history || [],
    streamStatus,
    error,
    refreshing,
    refreshOnce,
  };
}

const THRESHOLDS_STORAGE_KEY = 'clawdock_telemetry_thresholds_v1';

function readStoredThresholds(scopeKey: string): TelemetryAlertThresholds | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(THRESHOLDS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const hit = parsed?.[scopeKey];
    if (hit && typeof hit === 'object') {
      return {
        cpuWarn: Number(hit.cpuWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuWarn),
        cpuCrit: Number(hit.cpuCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuCrit),
        memWarn: Number(hit.memWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memWarn),
        memCrit: Number(hit.memCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memCrit),
      };
    }
  } catch {}
  return null;
}

function writeStoredThresholds(scopeKey: string, value: TelemetryAlertThresholds) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const raw = window.localStorage.getItem(THRESHOLDS_STORAGE_KEY);
    const existing = raw ? JSON.parse(raw) : {};
    existing[scopeKey] = value;
    window.localStorage.setItem(THRESHOLDS_STORAGE_KEY, JSON.stringify(existing));
  } catch {}
}

export function usePersistedTelemetryThresholds(
  agentId: string | undefined,
  tenantId: string | undefined,
  propOverrides?: Partial<TelemetryAlertThresholds>
) {
  const scopeKey = `${tenantId || 'default'}:${agentId || 'global'}`;
  const [thresholds, setThresholds] = useState<TelemetryAlertThresholds>(() => {
    const local = readStoredThresholds(scopeKey);
    return {
      cpuWarn: propOverrides?.cpuWarn ?? local?.cpuWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuWarn,
      cpuCrit: propOverrides?.cpuCrit ?? local?.cpuCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuCrit,
      memWarn: propOverrides?.memWarn ?? local?.memWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memWarn,
      memCrit: propOverrides?.memCrit ?? local?.memCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memCrit,
    };
  });

  useEffect(() => {
    if (propOverrides && (
      propOverrides.cpuWarn !== undefined ||
      propOverrides.cpuCrit !== undefined ||
      propOverrides.memWarn !== undefined ||
      propOverrides.memCrit !== undefined
    )) {
      return;
    }
    const local = readStoredThresholds(scopeKey);
    if (local) setThresholds(local);

    if (typeof window === 'undefined') return;
    let cancelled = false;
    opsApi
      .getTelemetryThresholds(tenantId, agentId)
      .then((res) => {
        if (cancelled || !res?.thresholds) return;
        const next: TelemetryAlertThresholds = {
          cpuWarn: Number(res.thresholds.cpuWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuWarn),
          cpuCrit: Number(res.thresholds.cpuCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.cpuCrit),
          memWarn: Number(res.thresholds.memWarn ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memWarn),
          memCrit: Number(res.thresholds.memCrit ?? DEFAULT_TELEMETRY_ALERT_THRESHOLDS.memCrit),
        };
        setThresholds(next);
        writeStoredThresholds(scopeKey, next);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [agentId, tenantId, scopeKey, propOverrides?.cpuWarn, propOverrides?.cpuCrit, propOverrides?.memWarn, propOverrides?.memCrit]);

  const updateThresholds = useCallback(
    (patch: Partial<TelemetryAlertThresholds>) => {
      setThresholds((prev) => {
        const cpuWarn = Math.min(95, Math.max(10, Math.round(patch.cpuWarn ?? prev.cpuWarn)));
        const cpuCrit = Math.min(100, Math.max(cpuWarn + 1, Math.round(patch.cpuCrit ?? prev.cpuCrit)));
        const memWarn = Math.min(95, Math.max(10, Math.round(patch.memWarn ?? prev.memWarn)));
        const memCrit = Math.min(100, Math.max(memWarn + 1, Math.round(patch.memCrit ?? prev.memCrit)));
        const next = { cpuWarn, cpuCrit, memWarn, memCrit };
        writeStoredThresholds(scopeKey, next);
        void opsApi
          .saveTelemetryThresholds({ ...next, tenantId: tenantId || 'default', agentId: agentId || 'global' })
          .catch(() => {});
        return next;
      });
    },
    [agentId, tenantId, scopeKey]
  );

  return { thresholds, updateThresholds };
}
