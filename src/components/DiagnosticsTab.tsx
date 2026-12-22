import React, { useState, useEffect, useId, useCallback } from 'react';
import { useModalEscape } from '../utils/useModalEscape';
import { copyTextToClipboard } from '../utils/clipboard';
import { BackendParityPanel } from './BackendParityPanel';
import {
  RefreshCw, Terminal, AlertTriangle, AlertCircle, Clock,
  ChevronDown, ChevronUp, Copy, Check, Activity, Info,
  ShieldAlert, Play, X, ExternalLink, Code, Layers, FileText, Trash2,
  CheckCircle2, Network, ShieldCheck, Download,
} from 'lucide-react';
import { AgentFullConfig, AgentId, AgentInfo, DockerSystemInfo, GatewayOnboardingStatus } from '../types';
import { buildDiagnosticSupportBundle, downloadDiagnosticBundle } from '../utils/diagnosticBundle';
import { DockerSocketReadOnlyDiagnostic } from './diagnostics/DockerSocketReadOnlyDiagnostic';
import { AgentModelDiscovery } from './diagnostics/AgentModelDiscovery';
import { initGlobalRequestInterceptor } from '../utils/requestInterceptorStore';
import { APIRequestInterceptor, type ServerRequestLog, useServerRequestLogs } from './diagnostics/APIRequestInterceptor';
import { AuditTrailPanel } from './diagnostics/AuditTrailPanel';
import { OpenClawDoctorDrawer } from './diagnostics/OpenClawDoctorDrawer';
import { AgentRepairDrawer } from './diagnostics/AgentRepairDrawer';
import { RequestLogsTable } from './RequestLogsTable';
import { useServerRequestLogsStream } from '../hooks/useDiagnosticsStreams';
import { getApiAuthHeaders } from '../utils/api/core';

export { DockerSocketReadOnlyDiagnostic, AgentModelDiscovery, APIRequestInterceptor, useServerRequestLogs, type ServerRequestLog };

export const DiagnosticsTab = ({
  currentAgentId,
  agent,
  config,
  onFixOpenClaw,
  gatewayStatus,
  onSetupGateway,
  handleSetupGateway,
  isSettingUpGateway = false,
  onOpenGatewayTab,
  onRefreshGatewayCheck,
  agents,
  configs,
  savedConfigs,
  dockerInfo,
  containerLogs,
  activeTenantId,
  onAddToast,
  isReadOnly = false,
  autoOpenDoctor = false,
  onDoctorDrawerClosed,
}: {
  currentAgentId: string;
  agent: AgentInfo;
  config: AgentFullConfig;
  onFixOpenClaw: () => Promise<void> | void;
  gatewayStatus?: GatewayOnboardingStatus;
  onSetupGateway?: () => Promise<void>;
  handleSetupGateway?: () => Promise<void>;
  isSettingUpGateway?: boolean;
  onOpenGatewayTab?: () => void;
  onRefreshGatewayCheck?: () => Promise<void>;
  agents?: AgentInfo[];
  configs?: Partial<Record<AgentId, AgentFullConfig>>;
  savedConfigs?: Partial<Record<AgentId, AgentFullConfig>>;
  dockerInfo?: Partial<DockerSystemInfo> | null;
  containerLogs?: string[];
  activeTenantId?: string;
  onAddToast?: (type: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
  isReadOnly?: boolean;
  autoOpenDoctor?: boolean;
  onDoctorDrawerClosed?: () => void;
}) => {
  const {
    serverRequestLogs: logs,
    loading,
    error,
    refresh: fetchLogs,
    clearLogs,
  } = useServerRequestLogsStream();
  const [activityViewMode, setActivityViewMode] = useState<'table' | 'feed'>('table');
  const [isDoctorOpen, setIsDoctorOpen] = useState(Boolean(autoOpenDoctor));
  const [doctorAutoPreview, setDoctorAutoPreview] = useState(Boolean(autoOpenDoctor));
  const [isRepairDrawerOpen, setIsRepairDrawerOpen] = useState(false);

  useEffect(() => {
    if (autoOpenDoctor) {
      setIsDoctorOpen(true);
      setDoctorAutoPreview(true);
    }
  }, [autoOpenDoctor]);
  const [verboseLogging, setVerboseLogging] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('verboseLogging') === 'true';
    } catch {
      return false;
    }
  });
  const [activeSubTab, setActiveSubTab] = useState<'activity' | 'errors' | 'interceptor' | 'discovery' | 'audit'>('discovery');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [bundleBusy, setBundleBusy] = useState<'download' | 'copy' | null>(null);
  const [bundleStatusNote, setBundleStatusNote] = useState<string | null>(null);
  const [localGatewaySetupBusy, setLocalGatewaySetupBusy] = useState(false);
  const [fallbackGatewayStatus, setFallbackGatewayStatus] = useState<GatewayOnboardingStatus | undefined>(undefined);

  useEffect(() => {
    initGlobalRequestInterceptor();
  }, []);

  useEffect(() => {
    if (gatewayStatus !== undefined) return;
    let cancelled = false;
    fetch('/api/persistence', { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const gw = payload?.data?.gateway || payload?.data?.configs?.openclaw?.gateway;
        const mode = typeof gw?.mode === 'string' ? gw.mode.trim() : '';
        const valid = ['local', 'remote', 'gateway'].includes(mode);
        setFallbackGatewayStatus({
          checked: true,
          modeExists: Boolean(mode),
          needsSetup: !valid,
          validationFailed: !valid,
          clobbered: Boolean(mode && !valid),
          mode: mode || undefined,
          port: gw?.port || 8082,
          bind: gw?.bind || 'lan',
          message: valid
            ? `Gateway mode "${mode}" verified in persistence.json.`
            : mode
              ? `Gateway config clobbered (invalid gateway.mode="${mode}"). Click Reset/Re-onboard to recover.`
              : `Missing gateway.mode in persistence.json. Click Reset/Re-onboard to initialize.`
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gatewayStatus]);

  const effectiveGatewayStatus = gatewayStatus ?? fallbackGatewayStatus;
  const setupGatewayAction = onSetupGateway || handleSetupGateway;

  useEffect(() => {
    localStorage.setItem('verboseLogging', String(verboseLogging));
  }, [verboseLogging]);

  const handleCopy = (id: string, payload: any) => {
    void copyTextToClipboard(JSON.stringify(payload, null, 2)).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1500);
      }
    });
  };

  const handleExportSupportBundle = useCallback(
    async (mode: 'download' | 'copy') => {
      setBundleBusy(mode);
      setBundleStatusNote(null);
      try {
        const effectiveAgents: AgentInfo[] =
          agents && agents.length > 0 ? agents : agent ? [agent as AgentInfo] : [];
        const effectiveConfigs: Partial<Record<AgentId, AgentFullConfig>> =
          configs && Object.keys(configs).length > 0
            ? configs
            : config
              ? ({ [currentAgentId as AgentId]: config as AgentFullConfig } as Partial<Record<AgentId, AgentFullConfig>>)
              : {};

        const result = await buildDiagnosticSupportBundle({
          agents: effectiveAgents,
          configs: effectiveConfigs,
          savedConfigs,
          dockerInfo,
          containerLogs,
        });

        const serverNote = result.serverIncluded ? 'includes server telemetry' : 'client snapshot only';
        if (mode === 'download') {
          downloadDiagnosticBundle(result.json, result.fileName);
          const msg = `Downloaded ${result.fileName} (${result.redactedConfigFields} secret field${result.redactedConfigFields === 1 ? '' : 's'} redacted, ${serverNote}).`;
          setBundleStatusNote(msg);
          onAddToast?.('success', 'Support Bundle Downloaded', msg);
        } else {
          const ok = await copyTextToClipboard(result.json);
          if (ok) {
            const msg = `Copied redacted support bundle JSON (${result.redactedConfigFields} secret field${result.redactedConfigFields === 1 ? '' : 's'} redacted, ${serverNote}).`;
            setBundleStatusNote(msg);
            setCopiedId('support-bundle');
            setTimeout(() => setCopiedId(null), 2000);
            onAddToast?.('success', 'Support Bundle Copied', msg);
          } else {
            throw new Error('Clipboard write failed in this browser context.');
          }
        }
      } catch (err: any) {
        const msg = err?.message || 'Unable to generate diagnostic support bundle.';
        setBundleStatusNote(msg);
        onAddToast?.('error', 'Support Bundle Failed', msg);
      } finally {
        setBundleBusy(null);
      }
    },
    [agents, agent, configs, config, currentAgentId, savedConfigs, dockerInfo, containerLogs, onAddToast]
  );

  // Filter logs for Latency & Errors view (405, 500, or exceptionally high latency > 200ms)
  const errorLogs = logs.filter(log => log.status === 405 || log.status >= 500 || log.durationMs > 200);

  // Filter logs specifically for failed request interceptor (405 or 500 status codes)
  const failedLogs = logs.filter(log => log.status === 405 || log.status >= 500);

  const isGatewayClobbered = Boolean(
    effectiveGatewayStatus?.checked &&
      (effectiveGatewayStatus?.clobbered || effectiveGatewayStatus?.validationFailed) &&
      effectiveGatewayStatus?.modeExists
  );
  const isGatewayMissing = Boolean(
    effectiveGatewayStatus?.checked && !effectiveGatewayStatus?.modeExists
  );
  const isGatewayValidationFailed = Boolean(
    effectiveGatewayStatus?.validationFailed ||
      effectiveGatewayStatus?.clobbered ||
      effectiveGatewayStatus?.needsSetup ||
      isGatewayMissing
  );
  const gatewayHealthState: 'checking' | 'clobbered' | 'missing' | 'valid' = !effectiveGatewayStatus?.checked
    ? 'checking'
    : isGatewayClobbered
      ? 'clobbered'
      : isGatewayMissing
        ? 'missing'
        : isGatewayValidationFailed
          ? 'clobbered'
          : 'valid';

  const triggerGatewaySetupOrReset = async () => {
    if (setupGatewayAction) {
      await setupGatewayAction();
      return;
    }
    setLocalGatewaySetupBusy(true);
    try {
      await fetch('/api/gateway/onboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ mode: 'local', port: 8082, bind: 'lan' })
      });
      await fetch('/api/persistence', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({
          gateway: { mode: 'local', port: 8082, bind: 'lan', onboardedAt: new Date().toISOString() }
        })
      }).catch(() => {});
      setFallbackGatewayStatus({
        checked: true,
        modeExists: true,
        needsSetup: false,
        validationFailed: false,
        clobbered: false,
        mode: 'local',
        port: 8082,
        bind: 'lan',
        message: 'Gateway mode "local" recovered and saved to persistence.json.'
      });
      onRefreshGatewayCheck?.();
    } finally {
      setLocalGatewaySetupBusy(false);
    }
  };

  return (
    <div className="space-y-4 p-6">
      <BackendParityPanel />

      {/* Redacted Diagnostic Support Bundle Bar */}
      <div
        data-testid="diagnostics-support-bundle-bar"
        className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 flex flex-col md:flex-row md:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400 shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Redacted Diagnostic Support Bundle
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
              Packages server telemetry, all four agent configs, pre-flight checks, unsaved drift keys, and recent logs into a single JSON file with API keys, tokens, webhooks, and passwords stripped.
            </p>
            {bundleStatusNote && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-mono mt-1">
                {bundleStatusNote}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            data-testid="diagnostics-copy-bundle-btn"
            disabled={bundleBusy !== null}
            onClick={() => void handleExportSupportBundle('copy')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {copiedId === 'support-bundle' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied JSON</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>{bundleBusy === 'copy' ? 'Copying...' : 'Copy Redacted JSON'}</span>
              </>
            )}
          </button>
          <button
            type="button"
            data-testid="diagnostics-download-bundle-btn"
            disabled={bundleBusy !== null}
            onClick={() => void handleExportSupportBundle('download')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className={`w-3.5 h-3.5 ${bundleBusy === 'download' ? 'animate-pulse' : ''}`} />
            <span>{bundleBusy === 'download' ? 'Building...' : 'Download Support Bundle'}</span>
          </button>
        </div>
      </div>
      {/* Top Gateway Validation Failure / Clobbered Config Alert Banner */}
      {isGatewayValidationFailed && (
        <div
          role="alert"
          data-testid="diagnostics-gateway-clobbered-banner"
          className="p-4 rounded-2xl bg-gradient-to-r from-rose-50 dark:from-rose-950/60 via-amber-50 dark:via-amber-950/40 to-white dark:to-slate-900 border border-rose-500/40 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-rose-500/20 border border-rose-500/30 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-xs font-bold text-rose-800 dark:text-rose-200 uppercase tracking-wide">
                  {gatewayHealthState === 'missing'
                    ? 'Gateway Config Missing — Initialization Required'
                    : 'Gateway Config Clobbered — Validation Failed'}
                </h3>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-rose-500/25 text-rose-800 dark:text-rose-200 border border-rose-500/40 uppercase">
                  {gatewayHealthState}
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-50/80 dark:bg-slate-950/60 text-amber-800 dark:text-amber-200 border border-amber-500/30">
                  {effectiveGatewayStatus?.mode ? `mode="${effectiveGatewayStatus.mode}"` : 'gateway.mode missing'}
                </span>
              </div>
              <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                {effectiveGatewayStatus?.error ||
                  effectiveGatewayStatus?.message ||
                  "Existing gateway configuration is missing or clobbered. Restore the environment to initialize gateway.mode='local'."}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onRefreshGatewayCheck && (
              <button
                type="button"
                onClick={onRefreshGatewayCheck}
                disabled={isSettingUpGateway || localGatewaySetupBusy}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${(isSettingUpGateway || localGatewaySetupBusy) ? 'animate-spin' : ''}`} />
                <span>Re-validate</span>
              </button>
            )}
            <button
              type="button"
              id="diagnostics-reset-reonboard-btn"
              onClick={triggerGatewaySetupOrReset}
              disabled={isSettingUpGateway || localGatewaySetupBusy}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white shadow-lg shadow-rose-600/25 transition-all cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${(isSettingUpGateway || localGatewaySetupBusy) ? 'animate-spin' : ''}`} />
              <span>Reset/Re-onboard</span>
            </button>
          </div>
        </div>
      )}

      {/* Header section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Terminal className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Vite API Diagnostics &amp; Monitoring
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            Analyze real-time server activity, inspect detailed request payloads, and audit HTTP method mismatches.
          </p>
        </div>
        
        <div className="flex flex-wrap items-center gap-3">
          {/* Explicit Gateway Config Visual Indicator */}
          <div
            data-testid="diagnostics-gateway-indicator"
            className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-[11px] font-mono font-semibold ${
              gatewayHealthState === 'clobbered'
                ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-500/40 text-rose-700 dark:text-rose-300'
                : gatewayHealthState === 'missing'
                  ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-500/40 text-amber-700 dark:text-amber-300'
                  : gatewayHealthState === 'valid'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                    : 'bg-slate-100/75 dark:bg-slate-800/40 border-slate-300/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                gatewayHealthState === 'clobbered'
                  ? 'bg-rose-500 animate-pulse'
                  : gatewayHealthState === 'missing'
                    ? 'bg-amber-400 animate-pulse'
                    : gatewayHealthState === 'valid'
                      ? 'bg-emerald-500'
                      : 'bg-slate-400 animate-pulse'
              }`}
            />
            <span>
              Gateway:{' '}
              {gatewayHealthState === 'clobbered'
                ? 'CLOBBERED'
                : gatewayHealthState === 'missing'
                  ? 'MISSING'
                  : gatewayHealthState === 'valid'
                    ? `OK (${effectiveGatewayStatus?.mode || 'local'})`
                    : 'CHECKING'}
            </span>
          </div>

          <div className="flex items-center gap-2 bg-slate-100/75 dark:bg-slate-800/40 px-3 py-1.5 rounded-xl border border-slate-300/50 dark:border-slate-700/50">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            <span className="text-[11px] text-slate-700 dark:text-slate-300 font-mono">Agent: {agent?.name || currentAgentId}</span>
          </div>
          <button
            onClick={clearLogs}
            className="px-3 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/20 hover:bg-red-50 dark:hover:bg-red-900/30 text-xs text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/30 transition-colors"
          >
            Clear History
          </button>
          <button
            onClick={fetchLogs}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition-all disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Sync Logs
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-500/20 text-red-600 dark:text-red-400 text-xs flex items-center gap-2 animate-pulse">
          <AlertTriangle className="w-4 h-4" />
          {error}
        </div>
      )}

      {/* Gateway Mode & Onboarding Environment Check */}
      <div
        data-testid="diagnostics-gateway-panel"
        className={`p-4 rounded-xl border flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-all ${
          isGatewayValidationFailed
            ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-500/40 text-amber-100'
            : 'bg-white/90 dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
        }`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`p-2 rounded-xl border shrink-0 mt-0.5 ${
              isGatewayValidationFailed
                ? 'bg-amber-500/20 border-amber-500/30 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {isGatewayValidationFailed ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <CheckCircle2 className="w-5 h-5" />
            )}
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                Gateway Onboarding Check (<code className="font-mono text-indigo-700 dark:text-indigo-300">gateway.mode</code>)
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                  !isGatewayValidationFailed && effectiveGatewayStatus?.modeExists
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : gatewayHealthState === 'clobbered'
                      ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/30'
                      : 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/30'
                }`}
              >
                {!isGatewayValidationFailed && effectiveGatewayStatus?.modeExists
                  ? `mode="${effectiveGatewayStatus.mode || 'local'}" (${effectiveGatewayStatus.autoOnboarded ? 'auto-onboarded' : 'persisted'})`
                  : gatewayHealthState === 'clobbered'
                    ? 'Clobbered Config Detected'
                    : 'Missing gateway.mode'}
              </span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300">
              {effectiveGatewayStatus?.message ||
                "Verify gateway.mode in persistence.json and initialize OpenClaw with gateway.mode='local' to prevent blocked gateway starts."}
            </p>
            {effectiveGatewayStatus?.error && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400 font-mono">Error: {effectiveGatewayStatus.error}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onRefreshGatewayCheck && (
            <button
              type="button"
              onClick={onRefreshGatewayCheck}
              disabled={isSettingUpGateway || localGatewaySetupBusy}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Re-check</span>
            </button>
          )}
          {onOpenGatewayTab && (
            <button
              type="button"
              onClick={onOpenGatewayTab}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 transition-colors cursor-pointer"
            >
              <Network className="w-3.5 h-3.5" />
              <span>Open Gateway</span>
            </button>
          )}
          <button
            type="button"
            id="diagnostics-setup-gateway-btn"
            disabled={isSettingUpGateway || localGatewaySetupBusy}
            onClick={triggerGatewaySetupOrReset}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 shadow-indigo-500/20 transition-all cursor-pointer disabled:opacity-50 shadow"
          >
            <ShieldCheck className={`w-3.5 h-3.5 ${(isSettingUpGateway || localGatewaySetupBusy) ? 'animate-spin' : ''}`} />
            <span>Setup Gateway</span>
          </button>
          <button
            type="button"
            id="diagnostics-panel-reset-reonboard-btn"
            disabled={isSettingUpGateway || localGatewaySetupBusy}
            onClick={triggerGatewaySetupOrReset}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-900 dark:text-white transition-all cursor-pointer disabled:opacity-50 shadow ${
              isGatewayValidationFailed
                ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-500/25'
                : 'bg-amber-600/90 hover:bg-amber-500 shadow-amber-500/20'
            }`}
            title="Reset and re-onboard gateway.mode='local' in persistence.json"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${(isSettingUpGateway || localGatewaySetupBusy) ? 'animate-spin' : ''}`} />
            <span>Reset/Re-onboard</span>
          </button>
          <button
            type="button"
            data-testid="diagnostics-openclaw-doctor-btn"
            onClick={() => {
              setIsDoctorOpen(true);
              setDoctorAutoPreview(true);
              if (typeof onFixOpenClaw === 'function') {
                onFixOpenClaw();
              }
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 transition-colors cursor-pointer"
            title="Review and apply OpenClaw doctor report"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Open OpenClaw doctor</span>
          </button>
          <button
            type="button"
            data-testid="diagnostics-agent-repair-btn"
            onClick={() => setIsRepairDrawerOpen((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer"
            title="Open multi-agent guided repair studio"
          >
            <Code className="w-3.5 h-3.5" />
            <span>Repair Studio</span>
          </button>
        </div>
      </div>

      <OpenClawDoctorDrawer
        isOpen={isDoctorOpen}
        onClose={() => {
          setIsDoctorOpen(false);
          setDoctorAutoPreview(false);
          onDoctorDrawerClosed?.();
        }}
        autoStartPreview={doctorAutoPreview}
        isReadOnly={isReadOnly}
        variant="inline"
        onAddToast={onAddToast}
      />

      <AgentRepairDrawer
        isOpen={isRepairDrawerOpen}
        onClose={() => setIsRepairDrawerOpen(false)}
        initialAgentId={(currentAgentId as AgentId) || 'zeroclaw'}
        isReadOnly={isReadOnly}
        variant="inline"
        onOpenOpenClawDoctor={() => {
          setIsRepairDrawerOpen(false);
          setIsDoctorOpen(true);
          setDoctorAutoPreview(true);
        }}
        onAddToast={onAddToast}
      />

      {/* Navigation tabs for diagnostics sub-views */}
      <div className="flex border-b border-slate-200 dark:border-slate-800">
        <button
          onClick={() => setActiveSubTab('interceptor')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
            activeSubTab === 'interceptor'
              ? 'border-amber-500 text-amber-600 dark:text-amber-400 bg-amber-500/5'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          API Request Interceptor
          {failedLogs.length > 0 && (
            <span className="ml-1 bg-amber-50 dark:bg-amber-950 px-1.5 py-0.5 rounded text-[10px] text-amber-600 dark:text-amber-400 border border-amber-500/20 animate-pulse font-mono">
              {failedLogs.length} Intercepted
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveSubTab('activity')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
            activeSubTab === 'activity'
              ? 'border-indigo-500 text-slate-900 dark:text-white bg-indigo-500/5'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
          API Activity Feed
          <span className="ml-1 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded text-[10px] text-slate-600 dark:text-slate-400">
            {logs.length}
          </span>
        </button>
        <button
          onClick={() => setActiveSubTab('errors')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
            activeSubTab === 'errors'
              ? 'border-red-500 text-red-600 dark:text-red-400 bg-red-500/5'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          API Latency &amp; Errors
          {errorLogs.length > 0 && (
            <span className="ml-1 bg-red-50 dark:bg-red-950/60 px-1.5 py-0.5 rounded text-[10px] text-red-600 dark:text-red-400 border border-red-500/20">
              {errorLogs.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveSubTab('discovery')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
            activeSubTab === 'discovery'
              ? 'border-indigo-400 text-indigo-700 dark:text-indigo-300 bg-indigo-500/5'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          Model Discovery &amp; Socket Probe
        </button>
        <button
          data-testid="diagnostics-audit-subtab"
          onClick={() => setActiveSubTab('audit')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
            activeSubTab === 'audit'
              ? 'border-indigo-500 text-indigo-700 dark:text-indigo-300 bg-indigo-500/5'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          Audit Trail
        </button>
      </div>

      {/* Main active sub-tab view */}
      {activeSubTab === 'audit' ? (
        <AuditTrailPanel activeTenantId={activeTenantId} />
      ) : activeSubTab === 'discovery' ? (
        <div className="space-y-6">
          <AgentModelDiscovery currentAgentId={currentAgentId} />
          <DockerSocketReadOnlyDiagnostic />
        </div>
      ) : activeSubTab === 'interceptor' ? (
        /* API Request Interceptor UI Component */
        <APIRequestInterceptor currentAgentId={currentAgentId} />
      ) : activeSubTab === 'activity' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 px-1">
            <span>Showing the last 50 requests streamed live from server middleware</span>
            <div className="flex items-center gap-3">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setActivityViewMode('table')}
                  className={`px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                    activityViewMode === 'table'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Table View
                </button>
                <button
                  type="button"
                  onClick={() => setActivityViewMode('feed')}
                  className={`px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                    activityViewMode === 'feed'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Compact Feed
                </button>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-slate-600 dark:text-slate-400">Verbose Payload Logging:</label>
                <input
                  type="checkbox"
                  checked={verboseLogging}
                  onChange={(e) => setVerboseLogging(e.target.checked)}
                  className="accent-indigo-500 rounded cursor-pointer"
                />
              </div>
            </div>
          </div>

          {activityViewMode === 'table' ? (
            <RequestLogsTable
              logs={logs.slice(0, 50) as ServerRequestLog[]}
              onClearLogs={() => void clearLogs()}
              onRefreshLogs={() => void fetchLogs()}
              isLoading={loading}
            />
          ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 overflow-hidden shadow-xl">
            <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
              <thead className="bg-slate-100/90 dark:bg-slate-800/80 uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3 font-semibold">Method</th>
                  <th className="px-4 py-3 font-semibold">Pathname</th>
                  <th className="px-4 py-3 font-semibold">Status Code</th>
                  <th className="px-4 py-3 font-semibold">Duration</th>
                  <th className="px-4 py-3 font-semibold text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/50 font-mono">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-slate-500 text-xs italic">
                      No server-side request history found. Perform a configuration save or test a connection to populate.
                    </td>
                  </tr>
                ) : (
                  logs.slice(0, 50).map((log) => {
                    const isSlow = log.durationMs > 150;
                    return (
                      <tr key={log.id} className="hover:bg-slate-200/70 dark:hover:bg-slate-800/30 transition-colors">
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            log.method === 'GET' ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400' :
                            log.method === 'POST' ? 'bg-blue-50 dark:bg-blue-950 text-indigo-600 dark:text-indigo-400' :
                            log.method === 'PUT' ? 'bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400' :
                            'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                          }`}>
                            {log.method}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-800 dark:text-slate-200 text-xs truncate max-w-xs sm:max-w-md" title={log.url}>
                          {log.pathname}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`font-semibold text-xs ${
                            log.status >= 500 ? 'text-rose-500' :
                            log.status === 405 ? 'text-amber-500' :
                            log.status >= 400 ? 'text-red-600 dark:text-red-400' :
                            'text-emerald-600 dark:text-emerald-400'
                          }`}>
                            {log.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`flex items-center gap-1 text-xs ${isSlow ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-600 dark:text-slate-400'}`}>
                            <Clock className="w-3 h-3 text-slate-500" />
                            {log.durationMs}ms
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-500 text-[11px]">
                          {new Date(log.timestamp).toLocaleTimeString([], { hour12: false })}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      ) : (
        /* API Latency & Errors View */
        <div className="space-y-4">
          <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-950/10 border border-red-500/10 rounded-xl text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            <span>
              Below are API transactions that failed with <strong>405 Method Not Allowed</strong>, <strong>500 Server Error</strong>, or exhibited exceptionally high latency. Inspect their payloads to audit state mutation issues.
            </span>
          </div>

          <div className="space-y-3">
            {errorLogs.length === 0 ? (
              <div className="text-center py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white/65 dark:bg-slate-900/30">
                <Terminal className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                <p className="text-xs text-slate-600 dark:text-slate-400 font-medium">No HTTP anomalies detected</p>
                <p className="text-[10px] text-slate-500 mt-1">Excellent! All recent backend route triggers returned successful status codes.</p>
              </div>
            ) : (
              errorLogs.map((log) => {
                const isExpanded = expandedLogId === log.id;
                const is405 = log.status === 405;
                const is500 = log.status >= 500;
                
                return (
                  <div key={log.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 overflow-hidden shadow-lg hover:border-slate-300 dark:hover:border-slate-700 transition-all">
                    {/* Log Row Header */}
                    <div 
                      onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                      className="p-4 flex items-center justify-between gap-4 cursor-pointer hover:bg-slate-200/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className={`px-2.5 py-1 rounded-lg text-xs font-black ${
                          is500 ? 'bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-400 border border-rose-500/20' :
                          is405 ? 'bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400 border border-amber-500/20' :
                          'bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 border border-indigo-500/10'
                        }`}>
                          {log.status}
                        </span>
                        
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-mono font-bold">
                          {log.method}
                        </span>

                        <span className="font-mono text-xs text-slate-900 dark:text-white truncate max-w-xs sm:max-w-md">
                          {log.pathname}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1 font-mono">
                          <Clock className="w-3.5 h-3.5 text-slate-500" />
                          {log.durationMs}ms
                        </span>
                        <span className="text-[11px] text-slate-500 font-mono hidden sm:inline">
                          {new Date(log.timestamp).toLocaleTimeString([], { hour12: false })}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                        )}
                      </div>
                    </div>

                    {/* Expandable Debugging Payload view */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 p-5 space-y-4">
                        <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex gap-3 text-xs">
                          <Info className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold text-slate-800 dark:text-slate-200 block mb-1">Developer Debugging Recommendations:</span>
                            {is405 ? (
                              <p className="text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
                                CORS Preflight or HTTP Method Mismatch. The route exists but rejects <code className="text-amber-600 dark:text-amber-400 bg-slate-50 dark:bg-slate-950 px-1 py-0.5 rounded font-mono">{log.method}</code> requests. 
                                Verify that both <strong className="text-emerald-600 dark:text-emerald-400">POST</strong> and <strong className="text-amber-600 dark:text-amber-400">PUT</strong> are registered in <code className="text-indigo-700 dark:text-indigo-300 font-mono">server.ts</code>.
                              </p>
                            ) : is500 ? (
                              <p className="text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
                                Internal Server Failure. Inspect the stack trace below or server terminal output.
                              </p>
                            ) : (
                              <p className="text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
                                High response latency. Generally caused by intensive file IO or network latency.
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Request metadata */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider block mb-1.5">Request Headers</span>
                            <pre className="p-3 rounded-xl bg-white dark:bg-slate-900 text-[10px] text-slate-600 dark:text-slate-400 font-mono overflow-auto max-h-40 border border-slate-200 dark:border-slate-800">
                              {JSON.stringify(log.requestHeaders || { 'Content-Type': 'application/json' }, null, 2)}
                            </pre>
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider block">Request Payload</span>
                              {log.payload && (
                                <button
                                  onClick={() => handleCopy(log.id, log.payload)}
                                  className="text-[10px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 transition-colors"
                                >
                                  {copiedId === log.id ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy Payload
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                            <pre className="p-3 rounded-xl bg-white dark:bg-slate-900 text-[10px] text-indigo-800 dark:text-indigo-200 font-mono overflow-auto max-h-40 border border-slate-200 dark:border-slate-800">
                              {log.payload 
                                ? JSON.stringify(log.payload, null, 2)
                                : '// Empty request body (no payload received)'}
                            </pre>
                          </div>
                        </div>

                        {/* Stack Trace Section */}
                        {log.stackTrace && (
                          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 mt-2">
                            <span className="text-[10px] uppercase font-bold text-red-600 dark:text-red-400 tracking-wider block mb-1.5 flex items-center gap-1.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse"></span>
                              Captured Stack Trace
                            </span>
                            <pre className="p-3 rounded-xl bg-red-50 dark:bg-red-950/20 text-[10px] text-red-700 dark:text-red-300 font-mono overflow-auto max-h-48 border border-red-200 dark:border-red-900/30 whitespace-pre-wrap leading-relaxed">
                              {log.stackTrace}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

