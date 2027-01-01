import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clipboard,
  Container,
  FileWarning,
  GitCompare,
  Layers,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { MainTab } from '../../config/navigation';
import type { ToastKind } from '../../hooks/useToastQueue';
import { apiFetch } from '../../utils/api/core';
import { useModalEscape } from '../../utils/useModalEscape';

interface AgentDirStatus {
  agentId: string;
  hostDir: string;
  dirExists: boolean;
  configPath: string;
  configExists: boolean;
  status: string;
}

interface HostStatusPayload {
  ready?: boolean;
  dockerAvailable?: boolean;
  socketPath?: string;
  agentDirs?: AgentDirStatus[];
  everosToml?: {
    path?: string;
    exists?: boolean;
    isRegularFile?: boolean;
    isDirectory?: boolean;
    status?: string;
    warning?: string | null;
  };
  envSecrets?: Array<{ key: string; present: boolean; source?: string | null; requiredFor?: string }>;
  remediationCommands?: string[];
  checkedAt?: string;
}

interface EnvDriftPayload {
  hasDrift?: boolean;
  driftedCount?: number;
  files?: Array<{ agentId?: string; status?: string; missingKeys?: string[] }>;
}

interface ParityStatusPayload {
  fastApiStatus?: 'online' | 'offline' | 'unconfigured';
  fastApiConfigured?: boolean;
  latencyMs?: number | null;
  matchedCount?: number;
  canonicalRouteCount?: number;
  inParity?: boolean;
  fastApiError?: string | null;
}

interface GatewayStatusPayload {
  modeExists?: boolean;
  needsSetup?: boolean;
  mode?: string | null;
  missingFiles?: string[];
  containerLogBlocked?: boolean;
}

export interface HostSetupWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateTab: (tab: MainTab) => void;
  onSetupGateway?: () => void;
  onRefreshDetect?: () => void;
  onAddToast?: (type: ToastKind, title: string, description?: string) => void;
}

export const HostSetupWizardModal: React.FC<HostSetupWizardModalProps> = ({
  isOpen,
  onClose,
  onNavigateTab,
  onSetupGateway,
  onRefreshDetect,
  onAddToast,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);

  const [loading, setLoading] = useState(false);
  const [repairingEnv, setRepairingEnv] = useState(false);
  const [onboardingGw, setOnboardingGw] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [hostStatus, setHostStatus] = useState<HostStatusPayload | null>(null);
  const [envDrift, setEnvDrift] = useState<EnvDriftPayload | null>(null);
  const [parity, setParity] = useState<ParityStatusPayload | null>(null);
  const [gateway, setGateway] = useState<GatewayStatusPayload | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const runChecks = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const [hostRes, driftRes, parityRes, gwRes] = await Promise.allSettled([
        apiFetch('/api/setup/host-status'),
        apiFetch('/api/env-files/drift'),
        apiFetch('/api/parity/status'),
        apiFetch('/api/gateway/status'),
      ]);

      if (hostRes.status === 'fulfilled' && hostRes.value.ok) {
        setHostStatus(await hostRes.value.json());
      } else {
        setHostStatus(null);
      }
      if (driftRes.status === 'fulfilled' && driftRes.value.ok) {
        setEnvDrift(await driftRes.value.json());
      }
      if (parityRes.status === 'fulfilled' && parityRes.value.ok) {
        setParity(await parityRes.value.json());
      }
      if (gwRes.status === 'fulfilled' && gwRes.value.ok) {
        setGateway(await gwRes.value.json());
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Unable to probe host readiness endpoints.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void runChecks();
    }
  }, [isOpen, runChecks]);

  if (!isOpen) return null;

  const handleRepairEnvDrift = async () => {
    setRepairingEnv(true);
    try {
      const res = await apiFetch('/api/env-files/drift/repair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.detail || `HTTP ${res.status}`);
      }
      onAddToast?.(
        'success',
        'Bot .env Files Repaired',
        `Synchronized ${data?.repairedCount ?? 0} environment file(s) with EverOS :8888 defaults.`
      );
      await runChecks();
    } catch (err) {
      onAddToast?.('error', 'Env Repair Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setRepairingEnv(false);
    }
  };

  const handleInitializeGateway = async () => {
    setOnboardingGw(true);
    try {
      const res = await apiFetch('/api/gateway/onboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'local', port: 8082, bind: 'lan', auto: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.detail || `HTTP ${res.status}`);
      }
      onAddToast?.('success', 'OpenClaw Gateway Initialized', data?.message || 'Gateway onboarded successfully.');
      onSetupGateway?.();
      await runChecks();
    } catch (err) {
      onAddToast?.('error', 'Gateway Onboarding Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setOnboardingGw(false);
    }
  };

  const remediationCommands = hostStatus?.remediationCommands || [];
  const handleCopyCommands = () => {
    if (remediationCommands.length === 0) return;
    navigator.clipboard?.writeText(remediationCommands.join('\n')).catch(() => {});
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  const dockerOk = Boolean(hostStatus?.dockerAvailable);
  const dirsOk = Boolean(hostStatus?.agentDirs?.length && hostStatus.agentDirs.every((d) => d.dirExists));
  const everosConflict = hostStatus?.everosToml?.status === 'directory_conflict';
  const everosOk = hostStatus?.everosToml?.status === 'ready';
  const driftOk = envDrift ? !envDrift.hasDrift : true;
  const gatewayOk = gateway ? Boolean(gateway.modeExists) : true;
  const sidecarOk = parity?.fastApiStatus === 'online' && parity?.inParity !== false;

  const passedSteps = [dockerOk, sidecarOk, driftOk, gatewayOk, dirsOk && !everosConflict].filter(Boolean).length;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto outline-none"
    >
      <div className="w-full max-w-3xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-4">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center shrink-0">
              <Wrench className="w-4.5 h-4.5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold text-slate-900 dark:text-white truncate">
                Host Setup &amp; Failure Remediation Wizard
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Inspect socket mounts, FastAPI sidecar parity, bot env drift, and one-click recovery steps.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold tabular-nums border ${
                passedSteps === 5
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
              }`}
            >
              {passedSteps}/5 Checks Ready
            </span>
            <button
              type="button"
              onClick={() => {
                void runChecks();
                onRefreshDetect?.();
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Re-check</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Host Setup Wizard"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-3 max-h-[75vh] overflow-y-auto">
          {fetchError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{fetchError}</span>
            </div>
          )}

          {/* 1. Docker Control Channel */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {dockerOk ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Container className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Docker Socket &amp; Socket Relay</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 font-mono">
                  {hostStatus?.socketPath || '/tmp/clawdock.sock'} ·{' '}
                  {dockerOk ? 'Connected to Docker daemon' : 'Offline — containers run in simulated preview'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateTab('docker');
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer shrink-0"
            >
              Open Docker Hub
            </button>
          </div>

          {/* 2. FastAPI Managed Sidecar */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {sidecarOk ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
              ) : (
                <Server className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <GitCompare className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Managed FastAPI Sidecar (clawdock-python)</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                  {parity?.fastApiStatus === 'online'
                    ? `Online (${parity.latencyMs ?? 0}ms) · ${parity.matchedCount ?? 0}/${parity.canonicalRouteCount ?? 0} canonical routes in parity`
                    : parity?.fastApiConfigured
                      ? `Unreachable (${parity.fastApiError || 'sidecar booting'})`
                      : 'PYTHON_BACKEND_URL not set in local preview (automatically configured in Compose)'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateTab('diagnostics');
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer shrink-0"
            >
              View Parity
            </button>
          </div>

          {/* 3. Bot .env Drift & EverOS :8888 */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {driftOk ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
              ) : (
                <FileWarning className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  Bot Environment &amp; EverOS Port (:8888) Parity
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                  {driftOk
                    ? 'All per-bot .env files match canonical EverOS (:8888) and token schema.'
                    : `${envDrift?.driftedCount ?? 1} bot .env file(s) need key synchronization or repair.`}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="wizard-repair-env-btn"
              onClick={handleRepairEnvDrift}
              disabled={repairingEnv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>{repairingEnv ? 'Repairing…' : 'Repair Bot .env Files'}</span>
            </button>
          </div>

          {/* 4. OpenClaw Gateway Readiness */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {gatewayOk ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  OpenClaw Gateway Mode &amp; Runtime Seed
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  {gatewayOk
                    ? `Initialized (mode="${gateway?.mode || 'local'}") and verified in persistence.`
                    : `Gateway setup incomplete (${gateway?.missingFiles?.length || 1} pending file/setting).`}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="wizard-onboard-gateway-btn"
              onClick={handleInitializeGateway}
              disabled={onboardingGw}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{onboardingGw ? 'Initializing…' : gatewayOk ? 'Re-Sync Gateway' : 'Initialize Gateway'}</span>
            </button>
          </div>

          {/* 5. Host Bind Mounts & everos.toml Conflict Check */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                {dirsOk && !everosConflict && everosOk ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                ) : (
                  <Layers className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    Host Bot Home Directories &amp; everos.toml Guard
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 font-mono">
                    {hostStatus?.everosToml?.path || '/opt/bots/home/everos/data/everos.toml'} · status:{' '}
                    {hostStatus?.everosToml?.status || 'unchecked'}
                  </p>
                </div>
              </div>
            </div>

            {hostStatus?.everosToml?.warning && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
                {hostStatus.everosToml.warning}
              </div>
            )}

            {hostStatus?.agentDirs && hostStatus.agentDirs.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {hostStatus.agentDirs.map((dir) => (
                  <div
                    key={dir.agentId}
                    className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]"
                  >
                    <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{dir.agentId}</div>
                    <div className={dir.dirExists ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                      {dir.status}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {remediationCommands.length > 0 && (
              <div className="rounded-xl bg-slate-900 text-slate-100 p-3 space-y-2 border border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-indigo-400" />
                    Host Shell Remediation Commands
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCommands}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    <Clipboard className="w-3 h-3" />
                    <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="text-[11px] font-mono overflow-x-auto text-emerald-300 leading-relaxed">
                  {remediationCommands.join('\n')}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HostSetupWizardModal;
