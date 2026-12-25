import React, { useState, useId, useRef } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Layers,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
export interface ServerRequestLog {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  pathname: string;
  status: number;
  durationMs: number;
  clientIp?: string;
  payload?: any;
  requestHeaders?: Record<string, string>;
  stackTrace?: string;
}

import { copyTextToClipboard } from '../utils/clipboard';
import { useModalEscape } from '../utils/useModalEscape';

export interface RequestLogsTableProps {
  logs?: ServerRequestLog[];
  onSelectLog?: (log: ServerRequestLog) => void;
  selectedLogId?: string | null;
  onClearLogs?: () => void;
  onRefreshLogs?: () => void;
  isLoading?: boolean;
}

export function filterRequestLogs(
  logs: ServerRequestLog[],
  filterQuery = '',
  statusFilter: 'all' | 'errors' | 'success' = 'all'
): ServerRequestLog[] {
  return logs.filter((log) => {
    if (statusFilter === 'errors' && log.status < 400) return false;
    if (statusFilter === 'success' && log.status >= 400) return false;
    if (!filterQuery) return true;
    const q = filterQuery.toLowerCase();
    return (
      log.url.toLowerCase().includes(q) ||
      log.pathname.toLowerCase().includes(q) ||
      log.method.toLowerCase().includes(q) ||
      String(log.status).includes(q) ||
      (log.id && log.id.toLowerCase().includes(q))
    );
  });
}

export const filterLogs = filterRequestLogs;

export function getMethodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    case 'POST':
      return 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30';
    case 'PUT':
    case 'PATCH':
      return 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30';
    case 'DELETE':
      return 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30';
    default:
      return 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/30';
  }
}

export function getStatusCategory(status: number): 'error' | 'warning' | 'success' {
  if (status >= 500) return 'error';
  if (status >= 400) return 'warning';
  return 'success';
}

export const RequestLogsTable: React.FC<RequestLogsTableProps> = ({
  logs = [],
  onSelectLog,
  selectedLogId,
  onClearLogs,
  onRefreshLogs,
  isLoading = false,
}) => {
  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'errors' | 'success'>('all');
  const [inspectingLog, setInspectingLog] = useState<ServerRequestLog | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const modalTitleId = useId();
  const inspectDialogRef = useRef<HTMLDivElement | null>(null);

  useModalEscape(Boolean(inspectingLog), () => setInspectingLog(null), false, inspectDialogRef);

  const handleCopy = (content: unknown, key: string) => {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 1500);
      }
    });
  };

  const filteredLogs = filterRequestLogs(logs, filterQuery, statusFilter);

  const getStatusBadge = (status: number) => {
    if (status >= 500) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30">
          <AlertCircle className="w-3 h-3" />
          {status}
        </span>
      );
    }
    if (status >= 400) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/30">
          <AlertTriangle className="w-3 h-3" />
          {status}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
        <CheckCircle2 className="w-3 h-3" />
        {status}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Table Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
        <div className="flex items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter by method, pathname, status..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'errors' | 'success')}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          >
            <option value="all">All statuses</option>
            <option value="errors">Errors (≥400)</option>
            <option value="success">Success (&lt;400)</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          {onRefreshLogs && (
            <button
              type="button"
              onClick={onRefreshLogs}
              disabled={isLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          {onClearLogs && (
            <button
              type="button"
              onClick={onClearLogs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-xs font-semibold text-rose-700 dark:text-rose-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Time</th>
                <th className="px-4 py-2.5">Method</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Path</th>
                <th className="px-4 py-2.5">Duration</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-xs font-mono">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500 text-xs italic">
                    {logs.length === 0 ? 'No HTTP request logs captured yet.' : 'No logs matching current filter.'}
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => {
                  const isSelected = selectedLogId === log.id;
                  return (
                    <tr
                      key={log.id}
                      onClick={() => onSelectLog?.(log)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors ${
                        isSelected ? 'bg-indigo-50/60 dark:bg-indigo-950/30' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                        <span className="flex items-center gap-1.5">
                          <Clock className="w-3 h-3 text-slate-400" />
                          {log.timestamp}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${getMethodBadgeClass(
                            log.method
                          )}`}
                        >
                          {log.method}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">{getStatusBadge(log.status)}</td>
                      <td className="px-4 py-2.5 max-w-xs truncate text-slate-800 dark:text-slate-200" title={log.url}>
                        {log.pathname || log.url}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                        <span className="flex items-center gap-1">
                          <Activity className="w-3 h-3 text-indigo-400" />
                          {log.durationMs}ms
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopy(log, `copy-${log.id}`);
                            }}
                            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Copy JSON entry"
                          >
                            {copiedKey === `copy-${log.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectingLog(log);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-sans font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Inspect
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inspect Modal with full ARIA dialog attributes */}
      {inspectingLog && (
        <div
          ref={inspectDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={modalTitleId}
          onClick={() => setInspectingLog(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl p-6 space-y-4 font-sans"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 dark:text-indigo-400">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <h3 id={modalTitleId} className="text-sm font-bold text-slate-900 dark:text-white">
                    Request Inspection: {inspectingLog.method} {inspectingLog.pathname}
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    Captured at {inspectingLog.timestamp} · {inspectingLog.durationMs}ms duration
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectingLog(null)}
                aria-label="Close inspection modal"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <span className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">Status Code</span>
                <div>{getStatusBadge(inspectingLog.status)}</div>
              </div>

              <div>
                <span className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">Target URL</span>
                <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-950 font-mono text-[11px] break-all border border-slate-200 dark:border-slate-800">
                  {inspectingLog.url}
                </div>
              </div>

              {inspectingLog.payload && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Payload / Body</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(inspectingLog.payload, 'payload')}
                      className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'payload' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      Copy JSON
                    </button>
                  </div>
                  <pre className="p-3 rounded-lg bg-slate-950 text-slate-200 font-mono text-[10px] overflow-x-auto max-h-48 border border-slate-800">
                    {JSON.stringify(inspectingLog.payload, null, 2)}
                  </pre>
                </div>
              )}

              {inspectingLog.stackTrace && (
                <div>
                  <span className="font-semibold text-rose-600 dark:text-rose-400 block mb-1">Stack Trace</span>
                  <pre className="p-3 rounded-lg bg-rose-950/20 text-rose-300 font-mono text-[10px] overflow-x-auto max-h-40 border border-rose-900/40 whitespace-pre-wrap">
                    {inspectingLog.stackTrace}
                  </pre>
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setInspectingLog(null)}
                className="px-4 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RequestLogsTable;
