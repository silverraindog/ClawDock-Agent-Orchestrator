import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Eye,
  KeyRound,
  Link2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  UserCheck,
  Wand2,
} from 'lucide-react';
import type { AgentId } from '../../types';
import {
  rotateEverosAuthClient,
  verifyEverosAuthTokens,
  type EverosAuthRotateResponse,
  type EverosAuthVerificationReport,
} from '../../utils/api/everos';

export interface EverosAuthCheckCardProps {
  refreshTrigger?: number;
  onOpenAgentConfig?: (agentId: AgentId) => void;
  onOpenEverosHub?: () => void;
}

export const EverosAuthCheckCard: React.FC<EverosAuthCheckCardProps> = ({
  refreshTrigger = 0,
  onOpenAgentConfig,
  onOpenEverosHub,
}) => {
  const [report, setReport] = useState<EverosAuthVerificationReport | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [overrideUrl, setOverrideUrl] = useState('');
  const [overrideUserId, setOverrideUserId] = useState('');
  const [showRotateWizard, setShowRotateWizard] = useState(false);
  const [rotateTokenInput, setRotateTokenInput] = useState('');
  const [rotateAlignNamespaces, setRotateAlignNamespaces] = useState(true);
  const [rotateRestartContainers, setRotateRestartContainers] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [rotateResult, setRotateResult] = useState<EverosAuthRotateResponse | null>(null);
  const overrideUrlRef = useRef(overrideUrl);
  const overrideUserIdRef = useRef(overrideUserId);
  overrideUrlRef.current = overrideUrl;
  overrideUserIdRef.current = overrideUserId;

  const runCheck = useCallback(async () => {
    setIsChecking(true);
    setErrorMsg(null);
    const urlVal = overrideUrlRef.current.trim();
    const userVal = overrideUserIdRef.current.trim();
    try {
      const data = await verifyEverosAuthTokens({
        ...(urlVal ? { serverUrl: urlVal } : {}),
        ...(userVal ? { userId: userVal } : {}),
      });
      setReport(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to verify EverOS authentication.');
    } finally {
      setIsChecking(false);
    }
  }, []);

  const handleRotate = useCallback(async (dryRun: boolean) => {
    setIsRotating(true);
    setErrorMsg(null);
    const urlVal = overrideUrlRef.current.trim();
    const userVal = overrideUserIdRef.current.trim();
    const customToken = rotateTokenInput.trim();
    try {
      const res = await rotateEverosAuthClient({
        ...(urlVal ? { serverUrl: urlVal } : {}),
        ...(userVal ? { userId: userVal } : {}),
        ...(customToken ? { apiToken: customToken, generateNewToken: false } : { generateNewToken: true }),
        alignNamespaces: rotateAlignNamespaces,
        dryRun,
        restartContainers: !dryRun && rotateRestartContainers,
      });
      setRotateResult(res);
      if (!dryRun && res.verification) {
        setReport(res.verification);
        setRotateTokenInput('');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rotate EverOS authentication.');
    } finally {
      setIsRotating(false);
    }
  }, [rotateTokenInput, rotateAlignNamespaces, rotateRestartContainers]);

  useEffect(() => {
    void runCheck();
  }, [runCheck, refreshTrigger]);

  const statusBadge = (() => {
    if (!report) {
      return {
        label: isChecking ? 'Verifying...' : 'Pending check',
        cls: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      };
    }
    if (report.overallStatus === 'verified') {
      return {
        label: 'Verified',
        cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
    }
    if (report.overallStatus === 'warning') {
      return {
        label: 'Attention Needed',
        cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
      };
    }
    return {
      label: 'Auth Failed',
      cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30',
    };
  })();

  return (
    <section
      data-testid="fleet-everos-auth-card"
      aria-label="EverOS Authentication and Token Verification"
      className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              EverOS Authentication &amp; API Token Verification
            </h2>
            <span
              data-testid="fleet-everos-auth-status"
              className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${statusBadge.cls}`}
            >
              {statusBadge.label}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Validates <code className="font-mono">EVEROS_BASE_URL</code>,{' '}
            <code className="font-mono">EVEROS_USER_ID</code> namespace alignment, masked API token readiness, and live EverOS handshake across all four agents.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenEverosHub && (
            <button
              type="button"
              onClick={onOpenEverosHub}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              Open EverOS Hub
            </button>
          )}
          <button
            type="button"
            data-testid="fleet-everos-rotate-toggle"
            onClick={() => setShowRotateWizard((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30 transition-colors cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>{showRotateWizard ? 'Hide Rotate Wizard' : 'Rotate & Align Tokens'}</span>
          </button>
          <button
            type="button"
            data-testid="fleet-everos-auth-run-btn"
            onClick={() => void runCheck()}
            disabled={isChecking}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
            <span>{isChecking ? 'Verifying...' : 'Verify Auth & Tokens'}</span>
          </button>
        </div>
      </div>

      {/* Optional Override Inputs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="fleet-everos-url-override"
            className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
          >
            EVEROS_BASE_URL Override (optional)
          </label>
          <input
            id="fleet-everos-url-override"
            data-testid="fleet-everos-url-input"
            type="text"
            value={overrideUrl}
            onChange={(e) => setOverrideUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void runCheck();
              }
            }}
            placeholder={report?.baseUrl.value || 'http://everos:8888'}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
        <div>
          <label
            htmlFor="fleet-everos-userid-override"
            className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
          >
            EVEROS_USER_ID Override (optional)
          </label>
          <input
            id="fleet-everos-userid-override"
            data-testid="fleet-everos-userid-input"
            type="text"
            value={overrideUserId}
            onChange={(e) => setOverrideUserId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void runCheck();
              }
            }}
            placeholder={report?.userId.value || 'clawdock'}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
      </div>

      {showRotateWizard && (
        <div
          data-testid="fleet-everos-rotate-wizard"
          className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-50/40 dark:bg-amber-950/15 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <RotateCw className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Token Rotation &amp; Namespace Alignment Wizard</span>
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Preview masked <code className="font-mono">.env</code> changes across all four agent workspaces before applying token rotation and <code className="font-mono">EVEROS_USER_ID</code> alignment.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="fleet-everos-rotate-token"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                New API Token (leave blank to auto-generate evk_...)
              </label>
              <input
                id="fleet-everos-rotate-token"
                data-testid="fleet-everos-rotate-token-input"
                type="password"
                autoComplete="off"
                value={rotateTokenInput}
                onChange={(e) => setRotateTokenInput(e.target.value)}
                placeholder="Auto-generate cryptographically random evk_ token"
                className="w-full px-3 py-1.5 rounded-lg text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>

            <div className="flex flex-col justify-end gap-1.5 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotateAlignNamespaces}
                  onChange={(e) => setRotateAlignNamespaces(e.target.checked)}
                />
                <span>Align per-agent EVEROS_USER_ID &amp; EVEROS_BASE_URL</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotateRestartContainers}
                  onChange={(e) => setRotateRestartContainers(e.target.checked)}
                />
                <span>Restart agent containers after applying rotation</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="fleet-everos-rotate-preview-btn"
              onClick={() => void handleRotate(true)}
              disabled={isRotating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 cursor-pointer disabled:opacity-50"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{isRotating ? 'Computing Diff...' : 'Preview Diff (Dry Run)'}</span>
            </button>
            <button
              type="button"
              data-testid="fleet-everos-rotate-apply-btn"
              onClick={() => void handleRotate(false)}
              disabled={isRotating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white cursor-pointer disabled:opacity-50"
            >
              <RotateCw className={`w-3.5 h-3.5 ${isRotating ? 'animate-spin' : ''}`} />
              <span>{isRotating ? 'Rotating...' : 'Apply Rotation & Alignment'}</span>
            </button>
          </div>

          {rotateResult && (
            <div data-testid="fleet-everos-rotate-diff-panel" className="space-y-2.5 pt-1">
              <div className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span>{rotateResult.message}</span>
                {rotateResult.tokenMasked && (
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    Token: {rotateResult.tokenMasked}
                  </span>
                )}
              </div>

              {rotateResult.diffs.length > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                  {rotateResult.diffs.map((diff) => (
                    <div
                      key={`${diff.agentId}-${diff.filePath}`}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 overflow-hidden"
                    >
                      <div className="px-2.5 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-[11px] font-mono">
                        <span className="font-semibold text-white">{diff.agentId}</span>
                        <span className="text-slate-400">
                          +{diff.addedCount} / -{diff.removedCount}
                        </span>
                      </div>
                      <div className="p-2 max-h-36 overflow-y-auto font-mono text-[10px] space-y-0.5">
                        {diff.lines.map((entry, idx) => (
                          <div
                            key={`${diff.agentId}-line-${idx}`}
                            className={`px-1.5 rounded ${
                              entry.type === 'add'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : entry.type === 'remove'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'text-slate-400'
                            }`}
                          >
                            {entry.type === 'add' ? '+ ' : entry.type === 'remove' ? '- ' : '  '}
                            {entry.line}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="px-3 py-2.5 rounded-lg border border-rose-200 dark:border-rose-500/35 bg-rose-50 dark:bg-rose-950/25 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <AlertOctagon className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {report && (
        <>
          {/* 3 Verification Pillars */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-indigo-500" />
                  <span>EVEROS_BASE_URL</span>
                </span>
                <span className={report.baseUrl.valid ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                  {report.baseUrl.valid ? 'Valid URL' : 'Invalid'}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate" title={report.baseUrl.value}>
                {report.baseUrl.value}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
                <span>Source: {report.baseUrl.source}</span>
                <span>
                  {report.daemon.reachable
                    ? `Live · ${report.daemon.latencyMs ?? 0}ms`
                    : 'Daemon offline'}
                </span>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-cyan-500" />
                  <span>EVEROS_USER_ID</span>
                </span>
                <span className={report.userId.valid ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                  {report.userId.valid ? 'Valid ID' : 'Invalid ID'}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
                {report.userId.value}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {report.userId.alignedCount}/{report.userId.totalAgents} agent namespaces aligned · {report.userId.source}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-500" />
                  <span>API Token &amp; Handshake</span>
                </span>
                <span className={report.token.authAccepted ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  {report.token.authAccepted ? 'Accepted' : report.token.configured ? 'Pending Daemon' : 'Not Set'}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
                {report.token.masked || 'No bearer token set'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Mode: {report.token.authMode}
                {report.token.httpStatus !== null ? ` (HTTP ${report.token.httpStatus})` : ''}
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-700 dark:text-slate-300 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
            {report.summary}
          </div>

          {/* Per-agent matrix */}
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 px-3">Agent</th>
                  <th className="py-2 px-3">EVEROS_BASE_URL</th>
                  <th className="py-2 px-3">EVEROS_USER_ID</th>
                  <th className="py-2 px-3">API Token</th>
                  <th className="py-2 px-3">Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {report.agents.map((ag) => (
                  <tr key={ag.agentId} data-testid={`fleet-everos-agent-${ag.agentId}`}>
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      <div>{ag.agentId}</div>
                      <div className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                        {ag.transport} · {ag.envFilesFound.length > 0 ? ag.envFilesFound.join(', ') : 'no .env on disk'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      {ag.configuredBaseUrl ? (
                        <span className={ag.baseUrlValid ? 'text-slate-800 dark:text-slate-200' : 'text-rose-600 dark:text-rose-400'}>
                          {ag.configuredBaseUrl}
                        </span>
                      ) : (
                        <span className="text-slate-400">Inherits hub default</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      <span className={ag.userIdAligned ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
                        {ag.configuredUserId || 'missing'}
                      </span>
                      {!ag.userIdAligned && (
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          expected: {ag.expectedUserId}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      {ag.tokenConfigured ? (
                        <span className="text-slate-800 dark:text-slate-200">
                          {ag.tokenMasked} <span className="text-slate-400">({ag.tokenSource})</span>
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">Not configured</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          {ag.status === 'verified' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                          ) : ag.status === 'warning' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertOctagon className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                          )}
                          <span className="text-[11px] text-slate-600 dark:text-slate-300">
                            {ag.issues.length === 0 ? 'Aligned & ready' : ag.issues[0]}
                          </span>
                        </div>
                        {ag.issues.length > 0 && onOpenAgentConfig && (
                          <button
                            type="button"
                            onClick={() => onOpenAgentConfig(ag.agentId as AgentId)}
                            className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};
