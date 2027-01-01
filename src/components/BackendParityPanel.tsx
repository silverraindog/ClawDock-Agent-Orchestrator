import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Server } from 'lucide-react';
import {
  fetchBackendParityStatus,
  type BackendParityStatus,
} from '../utils/api/envDrift';

export interface BackendParityPanelProps {
  serverVersion?: string;
  pythonFastApiStatus?: 'online' | 'offline' | 'checking';
  initialStatus?: BackendParityStatus | null;
}

export const BackendParityPanel: React.FC<BackendParityPanelProps> = ({
  serverVersion = 'v1.4.0',
  pythonFastApiStatus = 'checking',
  initialStatus = null,
}) => {
  const [status, setStatus] = useState<BackendParityStatus | null>(initialStatus);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setIsChecking(true);
    setError(null);
    try {
      const result = await fetchBackendParityStatus();
      setStatus(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Parity check failed');
    } finally {
      setIsChecking(false);
    }
  }, []);

  useEffect(() => {
    if (initialStatus) return;
    void runCheck();
  }, [initialStatus, runCheck]);

  const effectiveFastApi = status?.fastApiStatus ?? (pythonFastApiStatus === 'checking' ? 'unconfigured' : pythonFastApiStatus);
  const hasMismatch = Boolean(status && status.missingInFastApi.length > 0);
  const isHealthy = !error && !hasMismatch && (effectiveFastApi === 'online' || effectiveFastApi === 'unconfigured');

  const badgeTone = error || effectiveFastApi === 'offline'
    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
    : hasMismatch
      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
      : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30';

  const statusLabel = error
    ? 'Check failed'
    : effectiveFastApi === 'offline'
      ? 'FastAPI offline'
      : hasMismatch
        ? `${status!.missingInFastApi.length} missing`
        : effectiveFastApi === 'online'
          ? `In parity (${status!.matchedCount}/${status!.canonicalRouteCount})`
          : `Express ready (${status ? status.canonicalRouteCount : '—'} core routes)`;

  return (
    <div
      data-testid="backend-parity-panel"
      className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm"
    >
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={`p-2 rounded-xl border shrink-0 ${
            isHealthy
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
              : 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400'
          }`}
        >
          <Server className="w-4 h-4" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Dual-Backend Parity Engine (Express + FastAPI)
            </h3>
            <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${badgeTone}`}>
              {statusLabel} · {serverVersion}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            {error
              ? error
              : effectiveFastApi === 'online'
                ? `Live check verified ${status?.matchedCount}/${status?.canonicalRouteCount} canonical routes against FastAPI (${status?.fastApiRouteCount ?? 0} total /api routes${status?.latencyMs != null ? `, ${status.latencyMs}ms` : ''}).`
                : effectiveFastApi === 'offline'
                  ? `FastAPI backend unreachable${status?.fastApiError ? ` (${status.fastApiError})` : ''}. Running on Express runtime.`
                  : 'EXPRESS runtime active. Set PYTHON_BACKEND_URL to probe live FastAPI route parity.'}
          </p>
          {hasMismatch && (
            <p className="text-[10px] font-mono text-amber-700 dark:text-amber-300 truncate">
              Missing in FastAPI: {status!.missingInFastApi.join(', ')}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono">
          <span
            className={`w-2 h-2 rounded-full ${
              effectiveFastApi === 'online'
                ? 'bg-emerald-500'
                : effectiveFastApi === 'offline'
                  ? 'bg-rose-500'
                  : 'bg-slate-400'
            }`}
          />
          <span className="text-slate-700 dark:text-slate-300">
            FastAPI:{' '}
            <strong>
              {effectiveFastApi === 'online'
                ? 'Online'
                : effectiveFastApi === 'offline'
                  ? 'Offline'
                  : 'Standalone'}
            </strong>
          </span>
        </div>
        <button
          type="button"
          data-testid="backend-parity-refresh-btn"
          onClick={() => void runCheck()}
          disabled={isChecking}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
          Check
        </button>
      </div>
    </div>
  );
};

export default BackendParityPanel;
