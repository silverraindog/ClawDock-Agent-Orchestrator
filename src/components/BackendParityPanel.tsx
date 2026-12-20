import React, { useCallback, useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, RefreshCw, Search, Server } from 'lucide-react';
import { copyTextToClipboard } from '../utils/clipboard';

export interface BackendParityPayload {
  backend: string;
  agents: string[];
  routeCount: number;
  routes: string[];
  preflightSupported?: boolean;
  fleetPreflightSupported?: boolean;
  checkedAt: string;
}

export const BackendParityPanel: React.FC = () => {
  const [payload, setPayload] = useState<BackendParityPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);

  const loadParity = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/system/parity', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as BackendParityPayload;
      setPayload(data);
    } catch (err: any) {
      setError(err?.message || 'Unable to reach /api/system/parity');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadParity();
  }, [loadParity]);

  const filteredRoutes = (payload?.routes || []).filter((r) =>
    !filter.trim() ? true : r.toLowerCase().includes(filter.trim().toLowerCase())
  );

  const handleCopyJson = async () => {
    if (!payload) return;
    const ok = await copyTextToClipboard(JSON.stringify(payload, null, 2));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <section
      data-testid="backend-parity-panel"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 p-4 sm:p-5 space-y-3 shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 dark:text-indigo-400">
            <Server className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Backend Parity &amp; Route Registry</h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Live introspection of active API endpoints, agent coverage, and pre-flight support.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyJson()}
            disabled={!payload}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy JSON'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadParity()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-800 dark:text-indigo-200 border border-indigo-500/40 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
          Parity check failed: {error}
        </div>
      )}

      {payload && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Backend</div>
              <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">{payload.backend}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">API Routes</div>
              <div className="font-mono font-semibold text-indigo-700 dark:text-indigo-300 mt-0.5 tabular-nums">
                {payload.routeCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Agents</div>
              <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-300 mt-0.5">
                {payload.agents.length}/4 ready
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Pre-flight</div>
              <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-300 mt-0.5 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{payload.fleetPreflightSupported ? 'Fleet + Agent' : 'Agent'}</span>
              </div>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter registered /api/* routes..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 font-mono focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 p-2 font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
            {filteredRoutes.map((route) => (
              <div key={route} className="px-2 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-900">
                {route}
              </div>
            ))}
            {filteredRoutes.length === 0 && (
              <div className="px-2 py-3 text-center text-slate-500">No routes match filter.</div>
            )}
          </div>
        </>
      )}
    </section>
  );
};

export default BackendParityPanel;
