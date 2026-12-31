import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  HardDrive,
  RefreshCw,
  RotateCw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  EverOSTomlApiKeyStatus,
  EverOSTomlConfig,
  EverOSTomlConfigResponse,
  EverOSTomlDiffResponse,
  EverOSTomlLogLevel,
  EverOSTomlStorageEngine,
} from '../../types';
import { apiFetch } from '../../utils/api/core';

type ConfigSectionKey = 'server' | 'llm' | 'embedding' | 'rerank' | 'multimodal' | 'raw';

const DEFAULT_TOML_CONFIG: EverOSTomlConfig = {
  server: {
    port: 8888,
    log_level: 'info',
    storage_dir: '/data/everos',
    storage_engine: 'markdown_sqlite_lancedb',
    hybrid_mrag_alpha: 0.6,
    case_consolidation: true,
    consolidation_interval_min: 30,
  },
  llm: {
    model: 'openai/gpt-4.1-mini',
    base_url: 'https://openrouter.ai/api/v1',
    api_key: '',
  },
  embedding: {
    enabled: true,
    model: 'Qwen/Qwen3-Embedding-4B',
    base_url: 'https://api.deepinfra.com/v1/openai',
    api_key: '',
    timeout_seconds: 30,
    max_retries: 3,
    batch_size: 10,
  },
  rerank: {
    enabled: false,
    model: 'Qwen/Qwen3-Reranker-4B',
    base_url: 'https://api.deepinfra.com/v1/inference',
    api_key: '',
    timeout_seconds: 30,
    max_retries: 3,
    batch_size: 10,
    max_concurrent: 5,
  },
  multimodal: {
    enabled: false,
    model: 'openai/gpt-4.1-mini',
    base_url: 'https://openrouter.ai/api/v1',
    api_key: '',
    max_concurrency: 4,
    file_uri_max_bytes: 52428800,
    file_uri_allow_dirs: [],
  },
};

const HOST_PREP_CMD = 'mkdir -p /opt/bots/home/everos && touch /opt/bots/home/everos/everos.toml';

const SECTIONS: { id: ConfigSectionKey; label: string }[] = [
  { id: 'server', label: 'Core & Storage' },
  { id: 'llm', label: 'LLM' },
  { id: 'embedding', label: 'Embedding' },
  { id: 'rerank', label: 'Rerank' },
  { id: 'multimodal', label: 'Multimodal' },
  { id: 'raw', label: 'Raw TOML' },
];

export interface EverOSTomlConfigCardProps {
  copiedId: string | null;
  onCopyToClipboard: (text: string, id: string) => void;
}

export const EverOSTomlConfigCard: React.FC<EverOSTomlConfigCardProps> = ({
  copiedId,
  onCopyToClipboard,
}) => {
  const [activeSection, setActiveSection] = useState<ConfigSectionKey>('server');
  const [tomlConfig, setTomlConfig] = useState<EverOSTomlConfig>(DEFAULT_TOML_CONFIG);
  const [rawToml, setRawToml] = useState<string>('');
  const [apiKeyStatus, setApiKeyStatus] = useState<EverOSTomlApiKeyStatus>({
    llm: false,
    embedding: false,
    rerank: false,
    multimodal: false,
  });
  const [clearApiKeys, setClearApiKeys] = useState<Partial<EverOSTomlApiKeyStatus>>({});
  const [allowDirsText, setAllowDirsText] = useState<string>('');
  const [meta, setMeta] = useState<{
    path: string;
    exists: boolean;
    isDirectoryError: boolean;
    updatedAt: string | null;
    mountHostPath: string;
    mountContainerPath: string;
    warnings: string[];
  }>({
    path: '/opt/bots/home/everos/everos.toml',
    exists: false,
    isDirectoryError: false,
    updatedAt: null,
    mountHostPath: '/opt/bots/home/everos/everos.toml',
    mountContainerPath: '/data/everos/everos.toml',
    warnings: [],
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isDiffing, setIsDiffing] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [diffResult, setDiffResult] = useState<EverOSTomlDiffResponse | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const buildPayload = () => {
    const parsedAllowDirs = allowDirsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    return activeSection === 'raw'
      ? { mode: 'raw', rawToml, clearApiKeys }
      : {
          mode: 'structured',
          config: {
            ...tomlConfig,
            multimodal: {
              ...tomlConfig.multimodal,
              file_uri_allow_dirs: parsedAllowDirs,
            },
          },
          clearApiKeys,
        };
  };

  const formatGuardError = (status: number, serverError?: string): string => {
    if (status === 403) {
      return serverError
        ? `${serverError} (Check CLAWDOCK_HERMES_CLIENT_CIDRS or your RBAC role.)`
        : 'Access denied. Check CLAWDOCK_HERMES_CLIENT_CIDRS allowlist or RBAC role.';
    }
    if (status === 503) {
      return serverError
        ? `${serverError} (Configure CLAWDOCK_HERMES_CLIENT_CIDRS to enable remote access.)`
        : 'Endpoint disabled until CLAWDOCK_HERMES_CLIENT_CIDRS is configured.';
    }
    return serverError || `Request failed (HTTP ${status}).`;
  };

  const applyResponse = useCallback((data: EverOSTomlConfigResponse) => {
    setTomlConfig(data.config);
    setRawToml(data.rawToml || '');
    setApiKeyStatus(data.apiKeyStatus);
    setAllowDirsText((data.config.multimodal.file_uri_allow_dirs || []).join('\n'));
    setClearApiKeys({});
    setMeta({
      path: data.path,
      exists: Boolean(data.exists),
      isDirectoryError: Boolean(data.isDirectoryError),
      updatedAt: data.updatedAt || null,
      mountHostPath: data.mountHostPath,
      mountContainerPath: data.mountContainerPath,
      warnings: Array.isArray(data.warnings) ? data.warnings : [],
    });
  }, []);

  const loadTomlConfig = useCallback(async () => {
    setIsLoading(true);
    setNotice(null);
    setDiffResult(null);
    try {
      const res = await apiFetch('/api/everos/toml-config', { timeoutMs: 10000 });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.config) {
        setNotice({ ok: false, text: formatGuardError(res.status, data?.error || `Failed to load everos.toml (HTTP ${res.status}).`) });
        return;
      }
      applyResponse(data as EverOSTomlConfigResponse);
    } catch (err: unknown) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Network error loading everos.toml.' });
    } finally {
      setIsLoading(false);
    }
  }, [applyResponse]);

  useEffect(() => {
    void loadTomlConfig();
  }, [loadTomlConfig]);

  const handlePreviewDiff = async () => {
    setIsDiffing(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/everos/toml-config/diff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload()),
        timeoutMs: 12000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        setDiffResult(null);
        setNotice({ ok: false, text: formatGuardError(res.status, data?.error || `Failed to compute diff (HTTP ${res.status}).`) });
        return;
      }
      setDiffResult(data as EverOSTomlDiffResponse);
    } catch (err: unknown) {
      setDiffResult(null);
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Network error previewing diff.' });
    } finally {
      setIsDiffing(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/everos/toml-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload()),
        timeoutMs: 15000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        setNotice({ ok: false, text: formatGuardError(res.status, data?.error || `Failed to save everos.toml (HTTP ${res.status}).`) });
        return;
      }
      applyResponse(data as EverOSTomlConfigResponse);
      setDiffResult(null);
      setNeedsRestart(true);
      setNotice({
        ok: true,
        text: data.message || `Saved everos.toml to ${data.path}.`,
      });
    } catch (err: unknown) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Network error saving everos.toml.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestartEverOS = async (dryRun = false) => {
    setIsRestarting(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/everos/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun }),
        timeoutMs: 25000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        if (res.status === 503 && !dryRun) {
          setNotice({
            ok: false,
            text: formatGuardError(res.status, data?.error || 'Docker control channel unavailable.'),
          });
          return;
        }
        setNotice({
          ok: false,
          text: formatGuardError(res.status, data?.error || `Failed to restart EverOS (HTTP ${res.status}).`),
        });
        return;
      }
      if (!dryRun) {
        setNeedsRestart(false);
      }
      setNotice({
        ok: true,
        text: data.message || 'EverOS restart request completed.',
      });
    } catch (err: unknown) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Network error restarting EverOS.' });
    } finally {
      setIsRestarting(false);
    }
  };

  const applyPreset = (preset: 'local_keyword' | 'openrouter_deepinfra' | 'ollama_local') => {
    setNotice(null);
    if (preset === 'local_keyword') {
      setTomlConfig((prev) => ({
        ...prev,
        server: {
          ...prev.server,
          storage_engine: 'markdown_sqlite',
          hybrid_mrag_alpha: 0.0,
        },
        embedding: { ...prev.embedding, enabled: false },
        rerank: { ...prev.rerank, enabled: false },
        multimodal: { ...prev.multimodal, enabled: false },
      }));
      setNotice({ ok: true, text: 'Applied Local Keyword-Only preset. Click Save everos.toml to write it.' });
    } else if (preset === 'openrouter_deepinfra') {
      setTomlConfig((prev) => ({
        ...prev,
        server: {
          ...prev.server,
          storage_engine: 'markdown_sqlite_lancedb',
          hybrid_mrag_alpha: 0.6,
        },
        llm: {
          ...prev.llm,
          model: 'openai/gpt-4.1-mini',
          base_url: 'https://openrouter.ai/api/v1',
        },
        embedding: {
          ...prev.embedding,
          enabled: true,
          model: 'Qwen/Qwen3-Embedding-4B',
          base_url: 'https://api.deepinfra.com/v1/openai',
        },
        rerank: {
          ...prev.rerank,
          enabled: true,
          model: 'Qwen/Qwen3-Reranker-4B',
          base_url: 'https://api.deepinfra.com/v1/inference',
        },
      }));
      setNotice({ ok: true, text: 'Applied OpenRouter + DeepInfra preset. Add API keys if needed and click Save everos.toml.' });
    } else {
      setTomlConfig((prev) => ({
        ...prev,
        server: {
          ...prev.server,
          storage_engine: 'markdown_sqlite_lancedb',
          hybrid_mrag_alpha: 0.5,
        },
        llm: {
          ...prev.llm,
          model: 'llama3.2:3b',
          base_url: 'http://host.docker.internal:11434/v1',
        },
        embedding: {
          ...prev.embedding,
          enabled: true,
          model: 'nomic-embed-text',
          base_url: 'http://host.docker.internal:11434/v1',
        },
        rerank: { ...prev.rerank, enabled: false },
      }));
      setNotice({ ok: true, text: 'Applied Ollama local OpenAI-compatible preset. Click Save everos.toml to write it.' });
    }
  };

  const handleDownload = () => {
    const content = rawToml || '';
    if (!content) return;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'everos.toml';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const renderApiKeyField = (section: keyof EverOSTomlApiKeyStatus, label: string) => {
    const isConfigured = apiKeyStatus[section];
    const isClearing = Boolean(clearApiKeys[section]);
    const currentValue = tomlConfig[section].api_key;
    return (
      <div className="space-y-1.5 md:col-span-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">{label}</label>
          <div className="flex items-center gap-2 text-[10px]">
            {isConfigured && !isClearing && (
              <span className="text-emerald-700 dark:text-emerald-400 font-mono">Saved on disk (redacted)</span>
            )}
            {isConfigured && (
              <label className="flex items-center gap-1 text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isClearing}
                  onChange={(e) => setClearApiKeys((prev) => ({ ...prev, [section]: e.target.checked }))}
                  className="rounded border-slate-300 dark:border-slate-600"
                />
                Clear saved key
              </label>
            )}
          </div>
        </div>
        <input
          type="password"
          autoComplete="off"
          disabled={isClearing}
          value={currentValue}
          onChange={(e) =>
            setTomlConfig((prev) => ({
              ...prev,
              [section]: { ...prev[section], api_key: e.target.value },
            }))
          }
          placeholder={
            isClearing
              ? 'Saved key will be removed on save'
              : isConfigured
                ? 'Configured on disk — leave blank to keep existing key'
                : 'Optional API key or ${ENV_VAR_NAME}'
          }
          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono disabled:opacity-50"
        />
        <span className="text-[10px] text-slate-500">
          Stored server-side in <code className="font-mono">everos.toml</code> and masked on reload. Supports env references like <code className="font-mono">{'${OPENROUTER_API_KEY}'}</code>.
        </span>
      </div>
    );
  };

  return (
    <section
      id="everos-toml-config-section"
      aria-label="EverOS TOML Configuration"
      className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <FileCode2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              EverOS Configuration File (<code className="font-mono">everos.toml</code>)
            </h3>
            <span
              className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                meta.isDirectoryError
                  ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                  : meta.exists
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
              }`}
            >
              {meta.isDirectoryError ? 'Mount Error (Directory)' : meta.exists ? 'Loaded from Disk' : 'Defaults (Unsaved)'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Choose options for EverOS storage, LLM, embedding, reranking, and multimodal parsing. Writes directly to the mounted <code className="font-mono">everos.toml</code> config file.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadTomlConfig()}
            disabled={isLoading || isSaving}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Reload
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!rawToml}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download
          </button>
          <button
            type="button"
            id="everos-toml-diff-btn"
            onClick={() => void handlePreviewDiff()}
            disabled={isDiffing || isSaving || isLoading}
            className="px-3 py-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            {isDiffing ? 'Diffing...' : 'Preview Diff'}
          </button>
          <button
            type="button"
            id="everos-toml-save-btn"
            onClick={() => void handleSave()}
            disabled={isSaving || isLoading}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-md shadow-indigo-600/20 flex items-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {isSaving ? 'Saving...' : 'Save everos.toml'}
          </button>
          <button
            type="button"
            id="everos-toml-restart-btn"
            onClick={() => void handleRestartEverOS(false)}
            disabled={isRestarting}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer ${
              needsRestart
                ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                : 'border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
            }`}
          >
            <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} />
            {isRestarting ? 'Restarting...' : 'Restart EverOS'}
          </button>
        </div>
      </div>

      {/* Mount point readout */}
      <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300 font-medium">
            <HardDrive className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Docker Mount Point
          </div>
          {meta.updatedAt && (
            <span className="text-[10px] font-mono text-slate-500">
              Updated {new Date(meta.updatedAt).toLocaleString()}
            </span>
          )}
        </div>
        <div className="font-mono text-[11px] text-indigo-700 dark:text-indigo-300 break-all">
          {meta.mountHostPath}:{meta.mountContainerPath}
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-400">
          <span>
            Active file: <code className="font-mono text-slate-800 dark:text-slate-200">{meta.path}</code>
          </span>
          <button
            type="button"
            onClick={() => onCopyToClipboard(HOST_PREP_CMD, 'everos-toml-prep')}
            className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 font-mono cursor-pointer shrink-0"
          >
            {copiedId === 'everos-toml-prep' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            Copy host prep command
          </button>
        </div>
      </div>

      {/* Warnings & Notice */}
      {meta.warnings.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1">
            {meta.warnings.map((w, idx) => (
              <div key={idx}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`p-3 rounded-xl text-xs border flex items-start gap-2 ${
            notice.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
          }`}
        >
          {notice.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {diffResult && (
        <div
          id="everos-toml-diff-panel"
          className="rounded-xl border border-indigo-500/30 bg-slate-50 dark:bg-slate-950 overflow-hidden"
        >
          <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Diff Preview
              </span>
              <span className="text-emerald-700 dark:text-emerald-400">+{diffResult.addedCount}</span>
              <span className="text-rose-700 dark:text-rose-400">-{diffResult.removedCount}</span>
              {!diffResult.hasChanges && (
                <span className="text-slate-500">(no changes)</span>
              )}
            </div>
            <button
              type="button"
              aria-label="Close diff preview"
              onClick={() => setDiffResult(null)}
              className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <pre className="p-3 max-h-72 overflow-auto text-[11px] font-mono leading-relaxed">
            {diffResult.lines.map((line, idx) => (
              <div
                key={idx}
                className={
                  line.type === 'add'
                    ? 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-200 px-1'
                    : line.type === 'remove'
                      ? 'bg-rose-500/15 text-rose-900 dark:text-rose-200 px-1'
                      : 'text-slate-600 dark:text-slate-400 px-1'
                }
              >
                {line.type === 'add' ? '+ ' : line.type === 'remove' ? '- ' : '  '}
                {line.line}
              </div>
            ))}
          </pre>
        </div>
      )}

      {/* Starter Presets */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5 mr-1">
          <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
          Presets:
        </span>
        <button
          type="button"
          onClick={() => applyPreset('local_keyword')}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
        >
          Local Keyword-Only
        </button>
        <button
          type="button"
          onClick={() => applyPreset('openrouter_deepinfra')}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
        >
          OpenRouter + DeepInfra
        </button>
        <button
          type="button"
          onClick={() => applyPreset('ollama_local')}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
        >
          Ollama Local
        </button>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2.5">
        {SECTIONS.map((sec) => (
          <button
            key={sec.id}
            type="button"
            id={`everos-toml-tab-${sec.id}`}
            onClick={() => setActiveSection(sec.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeSection === sec.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {sec.id === 'raw' && <Code2 className="w-3.5 h-3.5" />}
            {sec.label}
          </button>
        ))}
      </div>

      {/* Active Section Form */}
      <div key={activeSection} className="animate-subtab-panel-enter">
        {activeSection === 'server' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Server Port</label>
              <input
                type="number"
                min={1}
                max={65535}
                value={tomlConfig.server.port}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, port: Number(e.target.value) || 8888 },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Log Level</label>
              <select
                value={tomlConfig.server.log_level}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, log_level: e.target.value as EverOSTomlLogLevel },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              >
                <option value="debug">debug</option>
                <option value="info">info</option>
                <option value="warning">warning</option>
                <option value="error">error</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Storage Directory</label>
              <input
                type="text"
                value={tomlConfig.server.storage_dir}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, storage_dir: e.target.value },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Storage Engine</label>
              <select
                value={tomlConfig.server.storage_engine}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, storage_engine: e.target.value as EverOSTomlStorageEngine },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              >
                <option value="markdown_sqlite_lancedb">markdown_sqlite_lancedb (Full Hybrid)</option>
                <option value="markdown_sqlite">markdown_sqlite (BM25 Keyword Only)</option>
                <option value="markdown_only">markdown_only (Files Only)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Hybrid mRAG Alpha (BM25 &harr; Vector)</span>
                <span className="font-mono text-indigo-600 dark:text-indigo-400">
                  {tomlConfig.server.hybrid_mrag_alpha.toFixed(2)}
                </span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={tomlConfig.server.hybrid_mrag_alpha}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, hybrid_mrag_alpha: Number(e.target.value) },
                  }))
                }
                className="w-full accent-indigo-600"
              />
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>0.0 Keyword</span>
                <span>0.5 Balanced</span>
                <span>1.0 Vector</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Consolidation Interval (min)</label>
              <input
                type="number"
                min={1}
                max={1440}
                value={tomlConfig.server.consolidation_interval_min}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, consolidation_interval_min: Number(e.target.value) || 30 },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>

            <label className="md:col-span-2 flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer">
              <input
                type="checkbox"
                checked={tomlConfig.server.case_consolidation}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    server: { ...prev.server, case_consolidation: e.target.checked },
                  }))
                }
                className="rounded border-slate-300 dark:border-slate-600 accent-indigo-600"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Enable autonomous case-to-skill consolidation (<code className="font-mono">case_consolidation</code>)
              </span>
            </label>
          </div>
        )}

        {activeSection === 'llm' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">LLM Model</label>
              <input
                type="text"
                value={tomlConfig.llm.model}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, llm: { ...prev.llm, model: e.target.value } }))
                }
                placeholder="openai/gpt-4.1-mini"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">OpenAI-Compatible Base URL</label>
              <input
                type="text"
                value={tomlConfig.llm.base_url}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, llm: { ...prev.llm, base_url: e.target.value } }))
                }
                placeholder="https://openrouter.ai/api/v1"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            {renderApiKeyField('llm', 'LLM API Key')}
          </div>
        )}

        {activeSection === 'embedding' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="md:col-span-2 flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer">
              <input
                type="checkbox"
                checked={tomlConfig.embedding.enabled}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, embedding: { ...prev.embedding, enabled: e.target.checked } }))
                }
                className="rounded border-slate-300 dark:border-slate-600 accent-indigo-600"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Enable dense vector embeddings for LanceDB hybrid search
              </span>
            </label>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Embedding Model</label>
              <input
                type="text"
                value={tomlConfig.embedding.model}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, embedding: { ...prev.embedding, model: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Base URL</label>
              <input
                type="text"
                value={tomlConfig.embedding.base_url}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, embedding: { ...prev.embedding, base_url: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            {renderApiKeyField('embedding', 'Embedding API Key')}
            <div className="grid grid-cols-3 gap-3 md:col-span-2">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Timeout (s)</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={tomlConfig.embedding.timeout_seconds}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      embedding: { ...prev.embedding, timeout_seconds: Number(e.target.value) || 30 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Max Retries</label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  value={tomlConfig.embedding.max_retries}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      embedding: { ...prev.embedding, max_retries: Number(e.target.value) || 0 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Batch Size</label>
                <input
                  type="number"
                  min={1}
                  max={256}
                  value={tomlConfig.embedding.batch_size}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      embedding: { ...prev.embedding, batch_size: Number(e.target.value) || 10 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
            </div>
          </div>
        )}

        {activeSection === 'rerank' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="md:col-span-2 flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer">
              <input
                type="checkbox"
                checked={tomlConfig.rerank.enabled}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, rerank: { ...prev.rerank, enabled: e.target.checked } }))
                }
                className="rounded border-slate-300 dark:border-slate-600 accent-indigo-600"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Enable neural reranking over hybrid search candidates
              </span>
            </label>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Rerank Model</label>
              <input
                type="text"
                value={tomlConfig.rerank.model}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, rerank: { ...prev.rerank, model: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Base URL</label>
              <input
                type="text"
                value={tomlConfig.rerank.base_url}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, rerank: { ...prev.rerank, base_url: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            {renderApiKeyField('rerank', 'Rerank API Key')}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 md:col-span-2">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Timeout (s)</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={tomlConfig.rerank.timeout_seconds}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      rerank: { ...prev.rerank, timeout_seconds: Number(e.target.value) || 30 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Max Retries</label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  value={tomlConfig.rerank.max_retries}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      rerank: { ...prev.rerank, max_retries: Number(e.target.value) || 0 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Batch Size</label>
                <input
                  type="number"
                  min={1}
                  max={256}
                  value={tomlConfig.rerank.batch_size}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      rerank: { ...prev.rerank, batch_size: Number(e.target.value) || 10 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Concurrency</label>
                <input
                  type="number"
                  min={1}
                  max={64}
                  value={tomlConfig.rerank.max_concurrent}
                  onChange={(e) =>
                    setTomlConfig((prev) => ({
                      ...prev,
                      rerank: { ...prev.rerank, max_concurrent: Number(e.target.value) || 5 },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
                />
              </div>
            </div>
          </div>
        )}

        {activeSection === 'multimodal' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="md:col-span-2 flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer">
              <input
                type="checkbox"
                checked={tomlConfig.multimodal.enabled}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    multimodal: { ...prev.multimodal, enabled: e.target.checked },
                  }))
                }
                className="rounded border-slate-300 dark:border-slate-600 accent-indigo-600"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Enable multimodal parsing (images, PDFs, audio, Office docs)
              </span>
            </label>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Vision / Audio Model</label>
              <input
                type="text"
                value={tomlConfig.multimodal.model}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, multimodal: { ...prev.multimodal, model: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Base URL</label>
              <input
                type="text"
                value={tomlConfig.multimodal.base_url}
                onChange={(e) =>
                  setTomlConfig((prev) => ({ ...prev, multimodal: { ...prev.multimodal, base_url: e.target.value } }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            {renderApiKeyField('multimodal', 'Multimodal API Key')}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Max Concurrency</label>
              <input
                type="number"
                min={1}
                max={32}
                value={tomlConfig.multimodal.max_concurrency}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    multimodal: { ...prev.multimodal, max_concurrency: Number(e.target.value) || 4 },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Max File Size (bytes)</label>
              <input
                type="number"
                min={1024}
                max={524288000}
                value={tomlConfig.multimodal.file_uri_max_bytes}
                onChange={(e) =>
                  setTomlConfig((prev) => ({
                    ...prev,
                    multimodal: { ...prev.multimodal, file_uri_max_bytes: Number(e.target.value) || 52428800 },
                  }))
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
              <span className="text-[10px] text-slate-500">52428800 bytes = 50 MiB</span>
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Allowed <code className="font-mono">file://</code> Directories (one per line)
              </label>
              <textarea
                rows={2}
                value={allowDirsText}
                onChange={(e) => setAllowDirsText(e.target.value)}
                placeholder="/data/everos/uploads"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
              />
            </div>
          </div>
        )}

        {activeSection === 'raw' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">
                Edit raw <code className="font-mono">everos.toml</code> (saved secrets appear as <code className="font-mono">&lt;REDACTED&gt;</code> and are preserved unless replaced).
              </span>
              <button
                type="button"
                onClick={() => onCopyToClipboard(rawToml, 'everos-toml-raw')}
                className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 font-mono cursor-pointer shrink-0"
              >
                {copiedId === 'everos-toml-raw' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                Copy TOML
              </button>
            </div>
            <textarea
              rows={18}
              spellCheck={false}
              value={rawToml}
              onChange={(e) => setRawToml(e.target.value)}
              className="w-full p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-indigo-800 dark:text-indigo-200 text-xs font-mono leading-relaxed"
            />
          </div>
        )}
      </div>
    </section>
  );
};
