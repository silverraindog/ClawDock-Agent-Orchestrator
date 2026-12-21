import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  History,
  Lock,
  LockOpen,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  clearAuditLogs,
  fetchAuditLogs,
  type AuditCategory,
  type AuditLogEntry,
} from '../../utils/api/audit';
import { copyTextToClipboard } from '../../utils/clipboard';
import { downloadDiagnosticBundle, redactObjectSecrets } from '../../utils/diagnosticBundle';

const AUDIT_CATEGORIES: ReadonlyArray<'all' | AuditCategory> = [
  'all',
  'config',
  'container',
  'gateway',
  'env',
  'skills',
  'security',
  'system',
];

export interface AuditTrailPanelProps {
  initialLogs?: AuditLogEntry[];
  initialTokenGuardEnabled?: boolean;
  activeTenantId?: string;
}

export const AuditTrailPanel: React.FC<AuditTrailPanelProps> = ({
  initialLogs,
  initialTokenGuardEnabled,
  activeTenantId,
}) => {
  const [logs, setLogs] = useState<AuditLogEntry[]>(() => initialLogs || []);
  const [tokenGuardEnabled, setTokenGuardEnabled] = useState<boolean>(
    Boolean(initialTokenGuardEnabled)
  );
  const [category, setCategory] = useState<'all' | AuditCategory>('all');
  const [targetFilter, setTargetFilter] = useState('');
  const [showAllTenants, setShowAllTenants] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAuditLogs({
        limit: 200,
        tenantId: showAllTenants ? 'all' : activeTenantId,
      });
      if (res.success) {
        setLogs(res.logs);
        if (typeof res.tokenGuardEnabled === 'boolean') {
          setTokenGuardEnabled(res.tokenGuardEnabled);
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [activeTenantId, showAllTenants]);

  useEffect(() => {
    if (!initialLogs) {
      void loadLogs();
    }
  }, [initialLogs, loadLogs]);

  const filteredLogs = useMemo(() => {
    const q = targetFilter.trim().toLowerCase();
    return (logs || []).filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.target.toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q)
      );
    });
  }, [logs, category, targetFilter]);

  const handleConfirmClear = async () => {
    setClearing(true);
    setError(null);
    try {
      const res = await clearAuditLogs();
      if (!res.success) {
        setError(res.error || 'Failed to clear audit log.');
        return;
      }
      setLogs([]);
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  const handleCopyJson = async () => {
    const payload = JSON.stringify(redactObjectSecrets(filteredLogs), null, 2);
    const ok = await copyTextToClipboard(payload);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownloadJson = () => {
    const payload = JSON.stringify(redactObjectSecrets(filteredLogs), null, 2);
    downloadDiagnosticBundle(
      payload,
      `clawdock-audit-trail-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    );
  };

  return (
    <section
      data-testid="audit-trail-panel"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
    >
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Local Operator Audit Trail
            </h3>
            <span
              data-testid="audit-entry-count"
              className="text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums"
            >
              ({filteredLogs.length} events)
            </span>
            <span
              data-testid="token-guard-status-badge"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                tokenGuardEnabled
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {tokenGuardEnabled ? (
                <Lock className="w-3 h-3" />
              ) : (
                <LockOpen className="w-3 h-3" />
              )}
              <span>
                {tokenGuardEnabled
                  ? 'Token Guard: Active (env)'
                  : 'Token Guard: Open Local Mode'}
              </span>
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
            Records redacted configuration saves, container actions, and gateway operations locally without blocking access.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activeTenantId && (
            <button
              type="button"
              onClick={() => setShowAllTenants((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-mono text-slate-700 dark:text-slate-300"
              title="Toggle between active workspace audit events and all workspaces"
            >
              Scope: {showAllTenants ? 'All Workspaces' : activeTenantId}
            </button>
          )}
          <button
            type="button"
            data-testid="audit-refresh-btn"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            data-testid="audit-copy-btn"
            onClick={() => void handleCopyJson()}
            disabled={filteredLogs.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copied ? 'Copied' : 'Copy JSON'}</span>
          </button>
          <button
            type="button"
            data-testid="audit-download-btn"
            onClick={handleDownloadJson}
            disabled={filteredLogs.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            data-testid="audit-clear-btn"
            onClick={() => setConfirmClear((prev) => !prev)}
            disabled={logs.length === 0 || clearing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 hover:bg-rose-100 dark:hover:bg-rose-900/40 cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {confirmClear && (
        <div
          role="alert"
          data-testid="audit-confirm-clear-bar"
          className="px-4 py-2.5 border-b border-rose-200 dark:border-rose-500/30 bg-rose-50/90 dark:bg-rose-950/25 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span className="inline-flex items-center gap-2 text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Clear all recorded local audit log entries?</span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="audit-confirm-clear-btn"
              onClick={() => void handleConfirmClear()}
              disabled={clearing}
              className="px-2.5 py-1 rounded-lg font-semibold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer disabled:opacity-50"
            >
              {clearing ? 'Clearing...' : 'Confirm Clear'}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-2 border-b border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Filter Bar */}
      <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="audit-target-filter"
            value={targetFilter}
            onChange={(e) => setTargetFilter(e.target.value)}
            placeholder="Filter by target, action, or summary..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <select
          aria-label="Filter audit events by category"
          data-testid="audit-category-filter"
          value={category}
          onChange={(e) => setCategory(e.target.value as 'all' | AuditCategory)}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200"
        >
          {AUDIT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat === 'all' ? 'All Categories' : cat.toUpperCase()}
            </option>
          ))}
        </select>
      </div>

      {/* Audit Entries Table */}
      <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
        {filteredLogs.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No audit events recorded for the current filter.
          </div>
        ) : (
          filteredLogs.slice(0, 100).map((entry) => (
            <div
              key={entry.id}
              data-testid={`audit-row-${entry.id}`}
              className="px-4 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                    {entry.category}
                  </span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {entry.action}
                  </span>
                  <span className="font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                    {entry.target}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                      entry.outcome === 'success'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                        : entry.outcome === 'rejected'
                        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
                        : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                    }`}
                  >
                    {entry.outcome} ({entry.status})
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  {entry.summary}
                  {entry.changedPaths && entry.changedPaths.length > 0
                    ? ` · paths: ${entry.changedPaths.slice(0, 4).join(', ')}`
                    : ''}
                </p>
              </div>
              <div className="text-[10px] font-mono text-slate-500 shrink-0 tabular-nums">
                {new Date(entry.timestamp).toLocaleString()}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
};

export default AuditTrailPanel;
