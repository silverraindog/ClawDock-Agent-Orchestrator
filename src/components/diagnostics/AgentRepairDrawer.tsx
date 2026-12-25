import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentId } from '../../types';
import { getApiAuthHeaders } from '../../utils/api/core';
import { useModalEscape } from '../../utils/useModalEscape';

export interface AgentRepairDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  initialAgentId?: AgentId;
  isReadOnly?: boolean;
  variant?: 'inline' | 'modal';
  onOpenOpenClawDoctor?: () => void;
  onAddToast?: (type: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
}

interface RepairSourceItem {
  name?: string;
  path?: string;
  label?: string;
}

interface RepairPreviewResponse {
  token?: string;
  diff?: string;
  summary?: string;
  warnings?: string[];
  message?: string;
}

interface GuidedHealthCheck {
  configLoaded: boolean;
  provider?: string;
  model?: string;
  hasBaseUrl: boolean;
  fileName?: string;
  apiHealthy: boolean;
  checkedAt: string;
}

async function readRepairError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string' && data.detail.trim()) return data.detail;
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
    if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  } catch {
    // Use HTTP status fallback
  }
  return res.statusText ? `${fallback} (${res.status} ${res.statusText})` : `${fallback} (${res.status})`;
}

const REPAIR_AGENTS: Array<{ id: AgentId; label: string; mode: 'native' | 'guided' }> = [
  { id: 'zeroclaw', label: 'ZeroClaw', mode: 'native' },
  { id: 'openclaw', label: 'OpenClaw', mode: 'native' },
  { id: 'hermes-agent', label: 'Hermes', mode: 'guided' },
  { id: 'picoclaw', label: 'PicoClaw', mode: 'guided' },
];

export const AgentRepairDrawer: React.FC<AgentRepairDrawerProps> = ({
  isOpen,
  onClose,
  initialAgentId = 'zeroclaw',
  isReadOnly = false,
  variant = 'inline',
  onOpenOpenClawDoctor,
  onAddToast,
}) => {
  const [selectedAgent, setSelectedAgent] = useState<AgentId>(initialAgentId);
  const [sources, setSources] = useState<string[]>([]);
  const [selectedSource, setSelectedSource] = useState('');
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<RepairPreviewResponse | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [guidedCheck, setGuidedCheck] = useState<GuidedHealthCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'load' | 'preview' | 'apply' | 'restart' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useModalEscape(isOpen && variant === 'modal', onClose, false, dialogRef);

  useEffect(() => {
    if (isOpen && initialAgentId) {
      setSelectedAgent(initialAgentId);
    }
  }, [isOpen, initialAgentId]);

  const isNativeRepairAgent = selectedAgent === 'zeroclaw' || selectedAgent === 'openclaw';
  const apiBase = selectedAgent === 'zeroclaw' ? '/api/zeroclaw/repair' : '/api/openclaw/repair';

  const loadNativeSource = useCallback(
    async (sourceName: string) => {
      if (!sourceName) return;
      setBusyAction('load');
      setError(null);
      setPreview(null);
      setConfirmApply(false);
      try {
        const res = await fetch(`${apiBase}/source?name=${encodeURIComponent(sourceName)}`, {
          headers: { Accept: 'application/json', ...getApiAuthHeaders() },
          cache: 'no-store',
        });
        if (!res.ok) {
          setError(await readRepairError(res, `Failed to load ${sourceName}`));
          return;
        }
        const data = await res.json();
        setContent(typeof data?.content === 'string' ? data.content : JSON.stringify(data, null, 2));
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load repair source file.');
      } finally {
        setBusyAction(null);
      }
    },
    [apiBase]
  );

  const loadAgentState = useCallback(async () => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    setPreview(null);
    setConfirmApply(false);

    try {
      if (isNativeRepairAgent) {
        const res = await fetch(`${apiBase}/sources`, {
          headers: { Accept: 'application/json', ...getApiAuthHeaders() },
          cache: 'no-store',
        });
        if (!res.ok) {
          setSources([]);
          setSelectedSource('');
          setContent('');
          setError(await readRepairError(res, `Unable to list ${selectedAgent} repair sources`));
          return;
        }
        const data = await res.json();
        const rawSources: unknown[] = Array.isArray(data?.sources) ? data.sources : [];
        const names = rawSources
          .map((item) => {
            if (typeof item === 'string') return item;
            const obj = item as RepairSourceItem;
            return obj?.name || obj?.path || obj?.label || '';
          })
          .filter(Boolean);
        const defaultName =
          names[0] || (selectedAgent === 'zeroclaw' ? 'config.toml' : 'openclaw.json');
        setSources(names.length > 0 ? names : [defaultName]);
        setSelectedSource(defaultName);
        await loadNativeSource(defaultName);
      } else {
        const [cfgRes, healthRes] = await Promise.all([
          fetch(`/api/agents/${encodeURIComponent(selectedAgent)}/config`, {
            headers: { Accept: 'application/json', ...getApiAuthHeaders() },
            cache: 'no-store',
          }),
          fetch('/api/health', { cache: 'no-store' }),
        ]);
        const cfgPayload = cfgRes.ok ? await cfgRes.json() : null;
        const model = cfgPayload?.config?.model || {};
        setGuidedCheck({
          configLoaded: cfgRes.ok,
          provider: typeof model.provider === 'string' ? model.provider : undefined,
          model: typeof model.model === 'string' ? model.model : undefined,
          hasBaseUrl: typeof model.baseUrl === 'string' && model.baseUrl.trim().length > 0,
          fileName: typeof cfgPayload?.fileName === 'string' ? cfgPayload.fileName : undefined,
          apiHealthy: healthRes.ok,
          checkedAt: new Date().toLocaleTimeString(),
        });
        if (!cfgRes.ok) {
          setError(await readRepairError(cfgRes, `Could not inspect ${selectedAgent} configuration`));
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reach repair backend endpoint.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, isNativeRepairAgent, isOpen, loadNativeSource, selectedAgent]);

  useEffect(() => {
    void loadAgentState();
  }, [loadAgentState]);

  const handlePreview = async () => {
    if (!isNativeRepairAgent || isReadOnly) return;
    setBusyAction('preview');
    setError(null);
    setStatusMessage(null);
    setConfirmApply(false);
    try {
      const res = await fetch(`${apiBase}/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) {
        const msg = await readRepairError(res, 'Repair preview failed');
        setError(msg);
        onAddToast?.('error', 'Repair Preview Failed', msg);
        return;
      }
      const data = (await res.json()) as RepairPreviewResponse;
      setPreview(data);
      onAddToast?.('info', 'Repair Preview Ready', `Review ${selectedAgent} diff before applying.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Repair preview request failed.';
      setError(msg);
      onAddToast?.('error', 'Repair Preview Failed', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApply = async () => {
    if (!isNativeRepairAgent || !preview?.token || isReadOnly) return;
    setBusyAction('apply');
    setError(null);
    try {
      const res = await fetch(`${apiBase}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ token: preview.token, confirmed: true }),
      });
      if (!res.ok) {
        const msg = await readRepairError(res, 'Repair apply failed');
        setError(msg);
        onAddToast?.('error', 'Repair Apply Failed', msg);
        return;
      }
      const data = (await res.json()) as { message?: string };
      setPreview(null);
      setConfirmApply(false);
      const msg = data?.message || `Applied verified ${selectedAgent} repair configuration.`;
      setStatusMessage(msg);
      onAddToast?.('success', 'Repair Applied', msg);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to apply repair.';
      setError(msg);
      onAddToast?.('error', 'Repair Apply Failed', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleGuidedRestart = async () => {
    if (isReadOnly) return;
    setBusyAction('restart');
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(selectedAgent)}/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
      });
      if (!res.ok) {
        const msg = await readRepairError(res, `Failed to restart ${selectedAgent}`);
        setError(msg);
        onAddToast?.('error', 'Restart Failed', msg);
        return;
      }
      const msg = `${selectedAgent} container restarted cleanly.`;
      setStatusMessage(msg);
      onAddToast?.('success', 'Agent Restarted', msg);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Restart request failed.';
      setError(msg);
      onAddToast?.('error', 'Restart Failed', msg);
    } finally {
      setBusyAction(null);
    }
  };

  if (!isOpen) return null;

  const panel = (
    <div
      data-testid="agent-repair-drawer"
      className={`rounded-2xl border border-indigo-500/30 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden ${
        variant === 'modal' ? 'w-full max-w-3xl max-h-[90vh] flex flex-col' : ''
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-indigo-50/70 dark:bg-indigo-950/20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 shrink-0">
            <Wrench className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 id={titleId} className="text-sm font-bold text-slate-900 dark:text-white">
              Multi-Agent Guided Repair Studio
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Preview &amp; apply native config repairs for ZeroClaw/OpenClaw, or run guided health recovery for Hermes/PicoClaw.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close agent repair drawer"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-5 pt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {REPAIR_AGENTS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelectedAgent(item.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                selectedAgent === item.id
                  ? 'bg-indigo-600 text-white border-indigo-500'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {item.label}
              <span className="ml-1.5 text-[10px] opacity-75">
                {item.mode === 'native' ? 'Repair' : 'Guided'}
              </span>
            </button>
          ))}
        </div>

        {selectedAgent === 'openclaw' && onOpenOpenClawDoctor && (
          <button
            type="button"
            onClick={onOpenOpenClawDoctor}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer"
          >
            <Stethoscope className="w-3.5 h-3.5" />
            OpenClaw Doctor
          </button>
        )}
      </div>

      <div className="p-5 space-y-4 overflow-y-auto flex-1">
        {isReadOnly && (
          <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>Viewer operators can inspect configuration diagnostics but cannot apply repairs or restart containers.</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap">{error}</span>
          </div>
        )}

        {statusMessage && (
          <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}

        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <RefreshCw className="w-4 h-4 animate-spin" />
            Loading {selectedAgent} repair state...
          </div>
        ) : isNativeRepairAgent ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <FileCode2 className="w-3.5 h-3.5" />
                Source File
              </label>
              <select
                value={selectedSource}
                onChange={(e) => {
                  setSelectedSource(e.target.value);
                  void loadNativeSource(e.target.value);
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-800 dark:text-slate-200"
              >
                {sources.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setPreview(null);
                setConfirmApply(false);
              }}
              readOnly={isReadOnly}
              rows={10}
              spellCheck={false}
              aria-label={`${selectedAgent} repair configuration content`}
              className="w-full p-3 rounded-xl bg-slate-950 text-slate-100 border border-slate-800 font-mono text-[11px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />

            {preview && (
              <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-950/20 space-y-2 text-xs">
                <div className="font-semibold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  Preview Validated
                </div>
                {preview.summary && <p className="text-slate-700 dark:text-slate-300">{preview.summary}</p>}
                {Array.isArray(preview.warnings) && preview.warnings.length > 0 && (
                  <ul className="list-disc list-inside text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
                    {preview.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
                {preview.diff && (
                  <pre className="p-2.5 rounded-lg bg-slate-950 text-slate-200 border border-slate-800 font-mono text-[10px] overflow-x-auto max-h-48 whitespace-pre-wrap">
                    {preview.diff}
                  </pre>
                )}
              </div>
            )}

            {confirmApply && preview?.token && !isReadOnly && (
              <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-100 space-y-2">
                <p className="font-semibold">Apply validated repair changes to {selectedAgent}?</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleApply()}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {busyAction === 'apply' ? 'Applying...' : 'Confirm & Apply'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmApply(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                  >
                    Back
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] uppercase font-bold text-slate-500">Config File</div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-1">
                  {guidedCheck?.fileName || (selectedAgent === 'hermes-agent' ? 'config.yaml' : 'config.json')}
                </div>
                <div className={`text-[11px] mt-1 ${guidedCheck?.configLoaded ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                  {guidedCheck?.configLoaded ? 'Readable' : 'Unavailable'}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] uppercase font-bold text-slate-500">Provider / Model</div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-1 truncate">
                  {guidedCheck?.provider || 'unset'} / {guidedCheck?.model || 'unset'}
                </div>
                <div className={`text-[11px] mt-1 ${guidedCheck?.hasBaseUrl ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                  {guidedCheck?.hasBaseUrl ? 'Endpoint configured' : 'Default endpoint'}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] uppercase font-bold text-slate-500">API Health</div>
                <div className={`font-semibold mt-1 ${guidedCheck?.apiHealthy ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                  {guidedCheck?.apiHealthy ? 'Healthy' : 'Degraded'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Checked {guidedCheck?.checkedAt || '—'}
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              {selectedAgent === 'hermes-agent'
                ? 'Hermes uses YAML configuration managed directly via Config Studio and Snapshot Checkpoints. Re-run health checks or restart the container safely after fixing provider credentials or endpoints.'
                : 'PicoClaw uses JSON configuration with automated schema migration. Verify the config probe above or restart the container to apply refreshed environment values.'}
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAgentState()}
            disabled={loading || busyAction !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Reload
          </button>

          {isNativeRepairAgent ? (
            <>
              <button
                type="button"
                data-testid="agent-repair-preview-btn"
                onClick={() => void handlePreview()}
                disabled={isReadOnly || busyAction !== null || !content.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {busyAction === 'preview' ? 'Validating...' : 'Preview Repair'}
              </button>
              {preview?.token && !confirmApply && (
                <button
                  type="button"
                  onClick={() => setConfirmApply(true)}
                  disabled={isReadOnly || busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  Apply Repair
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              data-testid="agent-repair-restart-btn"
              onClick={() => void handleGuidedRestart()}
              disabled={isReadOnly || busyAction !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'restart' ? 'animate-spin' : ''}`} />
              {busyAction === 'restart' ? 'Restarting...' : 'Safe Restart Agent'}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer"
        >
          Close
        </button>
      </div>
    </div>
  );

  if (variant === 'modal') {
    return (
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={onClose}
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm"
      >
        <div onClick={(e) => e.stopPropagation()} className="w-full max-w-3xl">
          {panel}
        </div>
      </div>
    );
  }

  return panel;
};

export default AgentRepairDrawer;
