import React, { useEffect, useState } from 'react';
import { RefreshCw, Save, Play } from 'lucide-react';
import { AgentFullConfig, AgentId, AgentInfo, StorageConfig } from '../types';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { fetchMemoryBackendState } from '../utils/apiBridge';
import { EnvFilesEditor } from './EnvFilesEditor';
import { MemoryBackendTab } from './MemoryBackendTab';
import { ZeroClawRepair } from './ZeroClawRepair';

type FieldValue = string | number | boolean | string[] | null;
interface Field {
  label: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'strings';
  value: FieldValue;
}
interface Form {
  revision: string;
  agent: string;
  provider: string;
  fields: Record<string, Field>;
  profiles: Record<string, Record<string, Field>>;
}

export interface ZeroClawSettingsProps {
  initialNative?: boolean;
  embedded?: boolean;
  config?: AgentFullConfig;
  allAgents?: AgentInfo[];
  allConfigs?: Record<AgentId, AgentFullConfig>;
  onChangeConfig?: (nextConfig: AgentFullConfig) => void;
  onUpdateAgentConfig?: (agentId: AgentId, nextCfg: AgentFullConfig) => void;
  onOpenMemoryBackendTab?: () => void;
}

function displayValue(field: Field): string | boolean {
  return field.type === 'boolean' ? Boolean(field.value) : Array.isArray(field.value) ? field.value.join(', ') : String(field.value ?? '');
}

async function request<T>(init?: RequestInit): Promise<T> {
  const response = await fetch('/api/zeroclaw/repair/form', { ...init, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'ZeroClaw configuration request failed.');
  return body as T;
}

export const ZeroClawSettings: React.FC<ZeroClawSettingsProps> = ({
  initialNative,
  embedded = false,
  config,
  allAgents,
  allConfigs,
  onChangeConfig,
  onUpdateAgentConfig,
  onOpenMemoryBackendTab,
}) => {
  const [view, setView] = useState<'config' | 'native' | 'memory' | 'env'>(initialNative ? 'native' : 'config');
  const [form, setForm] = useState<Form | null>(null);
  const [provider, setProvider] = useState('');
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmRestartPending, setConfirmRestartPending] = useState(false);
  const [standaloneStorage, setStandaloneStorage] = useState<StorageConfig>(
    () => config?.storage || DEFAULT_CONFIGS.zeroclaw.storage
  );

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await request<Form>();
      setForm(next);
      setProvider(next.provider);
      setDraft(Object.fromEntries(Object.entries({ ...next.fields, ...next.profiles[next.provider] }).map(([key, field]) => [key, displayValue(field)])));
    } catch (err) {
      setForm(null);
      setError(err instanceof Error ? err.message : 'Could not load configuration.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (config?.storage) {
      setStandaloneStorage(config.storage);
      return;
    }
    let active = true;
    void fetchMemoryBackendState().then(res => {
      const zero = res?.agents?.zeroclaw?.storage;
      if (active && zero && typeof zero === 'object') {
        setStandaloneStorage(prev => ({ ...prev, ...zero }));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [config?.storage]);

  const selectProvider = (next: string) => {
    if (!form) return;
    setProvider(next);
    setConfirmRestartPending(false);
    setDraft(previous => ({
      ...previous,
      ...Object.fromEntries(Object.entries<Field>(form.profiles[next]).map(([key, field]) => [key, displayValue(field)])),
    }));
  };

  const save = async (restart: boolean) => {
    if (!form) return;
    if (restart && !confirmRestartPending) {
      setConfirmRestartPending(true);
      return;
    }
    setConfirmRestartPending(false);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const changes: Record<string, FieldValue> = {};
      for (const [key, field] of Object.entries<Field>({ ...form.profiles[provider], ...form.fields })) {
        const input = draft[key];
        const original = displayValue(field);
        if (input === original) continue;
        if (field.type === 'boolean') changes[key] = input === true;
        else if (field.type === 'strings') changes[key] = String(input).split(',').map(item => item.trim()).filter(Boolean);
        else if (field.type === 'number' || field.type === 'integer') {
          const text = String(input).trim();
          const number = Number(text);
          if (text && (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number)))) {
            throw new Error(`${field.label} must be a valid ${field.type}.`);
          }
          changes[key] = text ? number : null;
        } else changes[key] = String(input);
      }
      if (!Object.keys(changes).length && provider === form.provider) throw new Error('No changes to save.');
      const result = await request<{ message: string; backup: string }>({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: form.revision, changes, provider, restart }),
      });
      setMessage(`${result.message} Backup: ${result.backup}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save configuration.');
    } finally {
      setBusy(false);
    }
  };

  const resolvedStorage = config?.storage || standaloneStorage;
  const resolvedConfigs: Record<AgentId, AgentFullConfig> = {
    ...DEFAULT_CONFIGS,
    ...(allConfigs || {}),
    zeroclaw: {
      ...(allConfigs?.zeroclaw || DEFAULT_CONFIGS.zeroclaw),
      ...(config || {}),
      storage: resolvedStorage,
    },
  };

  const renderEmbeddedMemoryBackend = () => (
    <MemoryBackendTab
      embedded
      agents={allAgents && allAgents.length > 0 ? allAgents : INITIAL_AGENTS}
      selectedAgentId="zeroclaw"
      configs={resolvedConfigs}
      onUpdateAgentStorage={(targetId, storage) => {
        if (targetId === 'zeroclaw') {
          setStandaloneStorage(storage);
          if (config && onChangeConfig) {
            onChangeConfig({ ...config, storage });
            return;
          }
        }
        if (onUpdateAgentConfig) {
          const base = resolvedConfigs[targetId] || DEFAULT_CONFIGS[targetId];
          onUpdateAgentConfig(targetId, { ...base, storage });
        }
      }}
    />
  );

  const activeView = embedded ? (view === 'memory' ? 'memory' : 'config') : view;

  return (
    <div className="space-y-4">
      {!embedded && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 p-4 sm:p-5">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">ZeroClaw Configuration</h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Live TOML profile fields and environment settings for ZeroClaw
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy || !form || activeView !== 'config'}
                onClick={() => void save(false)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Save File</span>
              </button>
              <button
                type="button"
                disabled={busy || !form || activeView !== 'config'}
                onClick={() => void save(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{confirmRestartPending ? 'Confirm Save & Restart' : 'Save & Apply to Agent'}</span>
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <button type="button" onClick={() => setView('config')} aria-pressed={view === 'config'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${view === 'config' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Configuration</button>
            <button type="button" onClick={() => setView('memory')} aria-pressed={view === 'memory'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${view === 'memory' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Memory Backend</button>
            <button type="button" onClick={() => setView('native')} aria-pressed={view === 'native'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${view === 'native' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Native (config.toml)</button>
            <button type="button" onClick={() => setView('env')} aria-pressed={view === 'env'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${view === 'env' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Environment Files</button>
          </div>
        </>
      )}

      {activeView === 'env' ? (
        <EnvFilesEditor agentId="zeroclaw" />
      ) : activeView === 'native' ? (
        <ZeroClawRepair />
      ) : activeView === 'memory' ? (
        <div className="space-y-4">
          {embedded && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 p-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">ZeroClaw Runtime Profile Fields</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Configure ZeroClaw&apos;s storage engine, vector embedding cache size, and live ping checks.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setView('config')}
                  aria-pressed={false}
                  className="rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-600 px-3 py-1.5 text-xs text-slate-900 dark:text-white cursor-pointer"
                >
                  Runtime Profile
                </button>
                <button
                  type="button"
                  data-testid="zeroclaw-settings-memory-backend-btn"
                  onClick={() => setView('memory')}
                  aria-pressed={true}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white cursor-pointer"
                >
                  Memory Backend ({resolvedStorage.memoryBackend})
                </button>
                {onOpenMemoryBackendTab && (
                  <button
                    type="button"
                    onClick={onOpenMemoryBackendTab}
                    className="rounded-lg border border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-1.5 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 cursor-pointer"
                  >
                    Full Memory Tab
                  </button>
                )}
              </div>
            </div>
          )}
          {renderEmbeddedMemoryBackend()}
        </div>
      ) : (
        <div className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">ZeroClaw Runtime Profile Fields</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Inspect and save live ZeroClaw TOML profile settings; secrets and unshown sections remain untouched.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {embedded && (
                <>
                  <button
                    type="button"
                    onClick={() => setView('config')}
                    aria-pressed={true}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white cursor-pointer"
                  >
                    Runtime Profile
                  </button>
                  <button
                    type="button"
                    data-testid="zeroclaw-settings-memory-backend-btn"
                    onClick={() => setView('memory')}
                    aria-pressed={false}
                    className="rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-600 px-3 py-1.5 text-xs text-slate-900 dark:text-white cursor-pointer"
                  >
                    Memory Backend ({resolvedStorage.memoryBackend})
                  </button>
                  {onOpenMemoryBackendTab && (
                    <button
                      type="button"
                      onClick={onOpenMemoryBackendTab}
                      className="rounded-lg border border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-1.5 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 cursor-pointer"
                    >
                      Full Memory Tab
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void load()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Reload Live Form</span>
              </button>
              {embedded && (
                <>
                  <button
                    type="button"
                    disabled={busy || !form}
                    onClick={() => void save(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Save Runtime Form</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || !form}
                    onClick={() => void save(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{confirmRestartPending ? 'Confirm Save & Restart' : 'Save Form & Restart'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {confirmRestartPending && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-50 dark:bg-amber-950/25 p-3 flex items-center justify-between gap-3 flex-wrap text-xs text-amber-800 dark:text-amber-200">
              <span>Click the restart button again to save these profile changes and restart ZeroClaw.</span>
              <button
                type="button"
                onClick={() => setConfirmRestartPending(false)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          {form && (
            <>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
                <span>Agent: <strong className="text-slate-800 dark:text-slate-200 font-mono">{form.agent}</strong></span>
                <span aria-hidden="true">·</span>
                <span>Revision: <code className="font-mono text-slate-700 dark:text-slate-300 tabular-nums">{form.revision.slice(0, 12)}</code></span>
              </div>
              <label className="block space-y-1.5 text-xs text-slate-700 dark:text-slate-300 max-w-sm">
                <span className="block font-semibold">Provider Profile</span>
                <select
                  value={provider}
                  disabled={busy}
                  onChange={event => selectProvider(event.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                >
                  {Object.keys(form.profiles).map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                {Object.entries<Field>({ ...form.profiles[provider], ...form.fields }).map(([key, field]) => (
                  <label key={key} className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                    <span className="block font-medium">{field.label}</span>
                    {field.type === 'boolean' ? (
                      <span className="inline-flex items-center gap-2 pt-1">
                        <input
                          type="checkbox"
                          checked={draft[key] === true}
                          onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.checked }))}
                          disabled={busy}
                          className="h-4 w-4 accent-indigo-500"
                        />
                        <span className="text-slate-600 dark:text-slate-400">{draft[key] === true ? 'Enabled' : 'Disabled'}</span>
                      </span>
                    ) : (
                      <input
                        type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                        step={field.type === 'number' ? 'any' : undefined}
                        value={String(draft[key] ?? '')}
                        onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.value }))}
                        disabled={busy}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                      />
                    )}
                    {field.type === 'strings' && <span className="block text-[11px] text-slate-500">Comma-separated IDs</span>}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/20 p-3 whitespace-pre-wrap text-xs text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/20 p-3 text-xs text-emerald-700 dark:text-emerald-300">
          {message}
        </p>
      )}
    </div>
  );
};

