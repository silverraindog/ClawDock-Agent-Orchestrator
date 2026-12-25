import React, { useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, RefreshCw, ShieldCheck, Timer, XCircle } from 'lucide-react';
import type { EverosVerificationReport } from '../../types';

export interface EverOSHealthVerificationWidgetProps {
  serverUrl: string;
  apiBase?: string;
  report: EverosVerificationReport | null;
  isProbing: boolean;
  probeError: string | null;
  autoProbeEnabled: boolean;
  onToggleAutoProbe: () => void;
  onRunVerification: () => void;
  onOpenGatewayLogs?: () => void;
}

export const EverOSHealthVerificationWidget: React.FC<EverOSHealthVerificationWidgetProps> = ({
  serverUrl,
  apiBase,
  report,
  isProbing,
  probeError,
  autoProbeEnabled,
  onToggleAutoProbe,
  onRunVerification,
  onOpenGatewayLogs,
}) => {
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  const normalizedBase = (serverUrl || 'http://everos:8888').replace(/\/+$/, '');
  const resolvedApiBase =
    report?.apiBase || apiBase || (/\/api\/v[12]$/i.test(normalizedBase) ? normalizedBase : `${normalizedBase}/api/v2`);

  const overallStatus = report?.overallStatus ?? null;
  const statusLabel =
    overallStatus === 'healthy'
      ? 'Healthy'
      : overallStatus === 'degraded'
        ? 'Degraded'
        : overallStatus === 'offline'
          ? 'Offline'
          : isProbing
            ? 'Probing'
            : 'Pending Check';

  const statusTone =
    overallStatus === 'healthy'
      ? 'text-emerald-700 dark:text-emerald-400'
      : overallStatus === 'degraded'
        ? 'text-amber-700 dark:text-amber-400'
        : overallStatus === 'offline'
          ? 'text-rose-700 dark:text-rose-400'
          : 'text-slate-600 dark:text-slate-400';

  const checkedTimeLabel = report?.checkedAt
    ? new Date(report.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Not run';

  return (
    <section
      aria-label="EverOS Endpoint Connectivity and Health Verification"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
    >
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
              EverOS Endpoint Connectivity &amp; Health Verification
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
            <span className="truncate max-w-xs">{normalizedBase}</span>
            <span aria-hidden="true">/</span>
            <span className="truncate max-w-sm text-indigo-700 dark:text-indigo-300">{resolvedApiBase}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">Last checked {checkedTimeLabel}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onOpenGatewayLogs && (
            <button
              type="button"
              onClick={onOpenGatewayLogs}
              className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              Inspect Gateway Logs
            </button>
          )}
          <button
            type="button"
            id="everos-auto-probe-toggle"
            onClick={onToggleAutoProbe}
            aria-pressed={autoProbeEnabled}
            className={`px-3.5 py-2 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              autoProbeEnabled
                ? 'bg-emerald-600/10 border-emerald-600/40 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-50 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Timer className="w-3.5 h-3.5" />
            {autoProbeEnabled ? 'Auto-Probe On (10s)' : 'Auto-Probe Off'}
          </button>
          <button
            type="button"
            id="everos-run-health-probes-btn"
            onClick={onRunVerification}
            disabled={isProbing}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            {isProbing ? 'Probing Endpoints...' : 'Run Live Probes'}
          </button>
        </div>
      </div>

      {/* 4-Metric Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-slate-200/80 dark:border-slate-800/80">
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">Gateway Verdict</div>
          <div className={`text-sm font-semibold flex items-center gap-1.5 ${statusTone}`}>
            {overallStatus === 'healthy' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : overallStatus === 'degraded' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : overallStatus === 'offline' ? (
              <XCircle className="w-4 h-4 shrink-0" />
            ) : (
              <Activity className="w-4 h-4 shrink-0" />
            )}
            <span>{statusLabel}</span>
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">Endpoints Verified</div>
          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
            {report ? `${report.reachableCount} / ${report.totalEndpoints}` : '0 / 5'}
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">Average Latency</div>
          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
            {report && report.avgLatencyMs !== null ? `${report.avgLatencyMs} ms` : 'N/A'}
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">Peak Latency</div>
          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
            {report && report.maxLatencyMs !== null ? `${report.maxLatencyMs} ms` : 'N/A'}
          </div>
        </div>
      </div>

      {/* Explicit Error Reporting Banner */}
      {(probeError || report?.error) && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2.5"
        >
          <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold">Connectivity Verification Error</div>
            <div className="font-mono break-all text-rose-700 dark:text-rose-300">
              {probeError || report?.error}
            </div>
          </div>
        </div>
      )}

      {/* Per-Endpoint Verification Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 font-medium">
                <th className="py-2.5 px-3.5">Check</th>
                <th className="py-2.5 px-3.5">Method &amp; Endpoint</th>
                <th className="py-2.5 px-3.5">Status</th>
                <th className="py-2.5 px-3.5 text-right">Latency</th>
                <th className="py-2.5 px-3.5">Diagnostics / Error Detail</th>
                <th className="py-2.5 px-3 text-right">Payload</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs">
              {!report && isProbing ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={`skeleton-${idx}`} className="h-10 animate-pulse">
                    <td className="px-3.5 py-2.5 text-slate-400">Checking endpoint...</td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-400">/api/v2/...</td>
                    <td className="px-3.5 py-2.5 text-slate-400">Pending</td>
                    <td className="px-3.5 py-2.5 text-right font-mono text-slate-400">—</td>
                    <td className="px-3.5 py-2.5 text-slate-400">Awaiting response</td>
                    <td className="px-3 py-2.5 text-right text-slate-400">—</td>
                  </tr>
                ))
              ) : !report || report.endpoints.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                    No probe telemetry collected yet. Click <strong className="text-slate-700 dark:text-slate-200">Run Live Probes</strong> to verify all EverOS endpoints under <span className="font-mono">{normalizedBase}</span>.
                  </td>
                </tr>
              ) : (
                report.endpoints.map((ep) => {
                  const isExpanded = expandedRowId === ep.id;
                  const statusText = ep.ok
                    ? `OK (${ep.status ?? 200})`
                    : ep.status !== null
                      ? `HTTP ${ep.status}`
                      : 'Unreachable';

                  return (
                    <React.Fragment key={ep.id}>
                      <tr className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-2.5 px-3.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {ep.label}
                        </td>
                        <td className="py-2.5 px-3.5 font-mono text-slate-700 dark:text-slate-300">
                          <span className="font-semibold text-indigo-700 dark:text-indigo-300 mr-2">{ep.method}</span>
                          <span className="break-all">{ep.url}</span>
                        </td>
                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                          <span
                            className={`font-mono font-semibold ${
                              ep.ok
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : ep.status !== null
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {statusText}
                          </span>
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-800 dark:text-slate-200">
                          {typeof ep.latencyMs === 'number' ? `${ep.latencyMs} ms` : 'N/A'}
                        </td>
                        <td className="py-2.5 px-3.5 font-mono max-w-xs truncate">
                          {ep.error ? (
                            <span className="text-rose-700 dark:text-rose-300" title={ep.error}>
                              {ep.error}
                            </span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400">Verified response received</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setExpandedRowId(isExpanded ? null : ep.id)}
                            className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 font-medium cursor-pointer"
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            <span>{isExpanded ? 'Hide' : 'Inspect'}</span>
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                          <td colSpan={6} className="px-4 py-3 border-t border-slate-200/70 dark:border-slate-800/70">
                            <div className="space-y-1.5">
                              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                                Response Preview ({ep.url})
                              </div>
                              <pre className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto max-h-48">
                                {ep.responsePreview !== null && ep.responsePreview !== undefined
                                  ? JSON.stringify(ep.responsePreview, null, 2)
                                  : ep.error || 'No response body returned'}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
