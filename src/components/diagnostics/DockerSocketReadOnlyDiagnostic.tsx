import React, { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw, Terminal, AlertTriangle, AlertCircle, Clock,
  ChevronDown, ChevronUp, Copy, Check, Activity, Info,
  ShieldAlert, Play, X, ExternalLink, Code, Layers, FileText, Trash2,
  CheckCircle2, Network, ShieldCheck,
} from 'lucide-react';
import { copyTextToClipboard } from '../../utils/clipboard';
import { apiFetch } from '../../utils/api/core';

export const DockerSocketReadOnlyDiagnostic: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [diagnosticResult, setDiagnosticResult] = useState<any>(null);
  const [socketHealth, setSocketHealth] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const runDiagnostic = async () => {
    setLoading(true);
    setError(null);
    try {
      const [diagRes, healthRes] = await Promise.all([
        apiFetch('/api/docker/socket-diagnostic-readonly', { timeoutMs: 10000 }),
        apiFetch('/api/docker/socket-health', { timeoutMs: 10000 })
      ]);
      if (!diagRes.ok) throw new Error(`HTTP ${diagRes.status}: ${diagRes.statusText}`);
      const diagData = await diagRes.json();
      setDiagnosticResult(diagData);
      if (healthRes.ok) {
        const healthData = await healthRes.json();
        setSocketHealth(healthData);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to run read-only Docker socket diagnostic');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runDiagnostic();
  }, []);

  return (
    <div className="bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
        <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-2">
          <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Docker UNIX Socket Read-Only Diagnostic
        </h3>
        <button
          onClick={runDiagnostic}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition-all shadow disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Run Socket Probe
        </button>
      </div>

      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
        Performs a non-destructive read-only health check on <code className="text-indigo-700 dark:text-indigo-300 font-mono">{diagnosticResult?.socketPath || '/tmp/clawdock.sock'}</code> and inspects <code className="text-indigo-700 dark:text-indigo-300 font-mono">/var/run/docker.sock</code> file permissions, size, and last modified timestamp.
      </p>

      {error && (
        <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-500/30 rounded-xl text-xs text-red-600 dark:text-red-400 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
          {error}
        </div>
      )}

      {diagnosticResult && (
        <div className={`p-4 rounded-xl border space-y-3 ${diagnosticResult.permissionsAdequate ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-500/30' : 'bg-rose-50 dark:bg-rose-950/20 border-rose-500/30'}`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {diagnosticResult.permissionsAdequate ? (
                <Check className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              )}
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                {diagnosticResult.permissionsAdequate ? 'Docker Socket Permissions Adequate (R/W)' : 'Docker Socket Access Restricted or Missing'}
              </span>
            </div>
            <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${diagnosticResult.permissionsAdequate ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'}`}>
              {diagnosticResult.socketPath}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">Socket Presence</span>
              <span className={diagnosticResult.exists ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>{diagnosticResult.exists ? 'Found' : 'Missing'}</span>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">Read Permission</span>
              <span className={diagnosticResult.readOk ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>{diagnosticResult.readOk ? 'OK' : 'Denied'}</span>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">Write Permission</span>
              <span className={diagnosticResult.writeOk ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>{diagnosticResult.writeOk ? 'OK' : 'Denied'}</span>
            </div>
          </div>

          {diagnosticResult.error && (
            <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-rose-700 dark:text-rose-300 space-y-1">
              <span className="text-slate-500 block text-[10px] uppercase font-bold">Exact Error Message</span>
              <code>{diagnosticResult.error}</code>
            </div>
          )}

          {!diagnosticResult.permissionsAdequate && diagnosticResult.troubleshootingGuideUrl && (
            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
              <span className="text-xs text-amber-700 dark:text-amber-300">Access denied or socket missing. Review troubleshooting guidelines.</span>
              <a
                href={diagnosticResult.troubleshootingGuideUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold transition-colors shadow"
              >
                <span>Docker Troubleshooting Guide</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          )}
        </div>
      )}

      {socketHealth && (
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                Socket File Health (<code className="font-mono text-indigo-700 dark:text-indigo-300">{socketHealth.command || 'ls -l /var/run/docker.sock'}</code>)
              </span>
            </div>
            <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${socketHealth.exists ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'}`}>
              {socketHealth.exists ? 'SOCKET PRESENT' : (socketHealth.errorCode || 'MISSING')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">Permissions</span>
              <span className="text-indigo-700 dark:text-indigo-300 font-bold">{socketHealth.permissions || 'N/A'}</span>
              {socketHealth.owner && (
                <span className="text-[10px] text-slate-600 dark:text-slate-400 block mt-0.5">
                  {socketHealth.owner}:{socketHealth.group}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">File Size</span>
              <span className="text-slate-800 dark:text-slate-200 font-bold">
                {socketHealth.size !== null && socketHealth.size !== undefined ? `${socketHealth.size} bytes` : 'N/A'}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-slate-500 block text-[10px]">Last Modified</span>
              <span className="text-slate-800 dark:text-slate-200 font-bold">{socketHealth.lastModified || 'N/A'}</span>
              {socketHealth.lastModifiedIso && (
                <span className="text-[10px] text-slate-600 dark:text-slate-400 block mt-0.5 truncate" title={socketHealth.lastModifiedIso}>
                  {socketHealth.lastModifiedIso}
                </span>
              )}
            </div>
          </div>

          {socketHealth.rawOutput && (
            <pre className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto">
              {socketHealth.rawOutput}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

