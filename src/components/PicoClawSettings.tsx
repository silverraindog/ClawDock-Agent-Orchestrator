import React, { useEffect, useState } from 'react';
import { AgentFullConfig, AgentId, AgentInfo, StorageConfig } from '../types';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { apiFetch, fetchMemoryBackendState } from '../utils/apiBridge';
import { EnvFilesEditor } from './EnvFilesEditor';
import { MemoryBackendTab } from './MemoryBackendTab';
import { NativeSchemaEditor } from './NativeSchemaEditor';
import { ConfirmActionModal, useConfirmDialog } from './ConfirmActionModal';
import { loadNativeSchema, picoClawSchema } from '../utils/nativeSchema';

const BASE = '/api/picoclaw/launcher';
type Section = 'config' | 'models' | 'channels' | 'tools' | 'gateway' | 'skills' | 'credentials' | 'memory';
type JsonObject = Record<string, unknown>;

export interface PicoClawSettingsProps {
  embedded?: boolean;
  config?: AgentFullConfig;
  allAgents?: AgentInfo[];
  allConfigs?: Record<AgentId, AgentFullConfig>;
  onChangeConfig?: (nextConfig: AgentFullConfig) => void;
  onUpdateAgentConfig?: (agentId: AgentId, nextCfg: AgentFullConfig) => void;
  onOpenMemoryBackendTab?: () => void;
}

function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function containsMaskedSecret(value: unknown): boolean {
  if (value === '[NOT_HERE]') return true;
  if (Array.isArray(value)) return value.some(containsMaskedSecret);
  return object(value) && Object.values(value).some(containsMaskedSecret);
}

export function configPatch(before: unknown, after: unknown): unknown {
  if (Array.isArray(before) && containsMaskedSecret(before) &&
      JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('Arrays containing masked secrets must be edited in the PicoClaw launcher.');
  }
  if (!object(before) || !object(after)) return after;
  const patch: JsonObject = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(key in after)) patch[key] = null;
    else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      patch[key] = configPatch(before[key], after[key]);
    }
  }
  return patch;
}

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await apiFetch(`${BASE}/${path}`, {
    method,
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let result: unknown;
  try { result = text ? JSON.parse(text) : null; } catch { result = text; }
  if (!response.ok) {
    const data = result && typeof result === 'object' ? result as JsonObject : {};
    const errors = Array.isArray(data.errors) ? data.errors.join('; ') : undefined;
    throw new Error(errors || String(data.detail || data.error || text || `Request failed (${response.status})`));
  }
  return result as T;
}

export const PicoClawSettings: React.FC<PicoClawSettingsProps> = ({
  embedded = false,
  config,
  allAgents,
  allConfigs,
  onChangeConfig,
  onUpdateAgentConfig,
  onOpenMemoryBackendTab,
}) => {
  const [view, setView] = useState<'launcher' | 'memory' | 'env'>('launcher');
  const [authenticated, setAuthenticated] = useState(false);
  const [initialized, setInitialized] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [section, setSection] = useState<Section>('config');
  const [data, setData] = useState<JsonObject | null>(null);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState('');
  const [modelDraft, setModelDraft] = useState('{\n  "model_name": "",\n  "model": "",\n  "api_base": "",\n  "api_key": ""\n}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [exampleSections, setExampleSections] = useState<string[]>([]);
  const [standaloneStorage, setStandaloneStorage] = useState<StorageConfig>(
    () => config?.storage || DEFAULT_CONFIGS.picoclaw.storage
  );
  const { openConfirm, confirmProps } = useConfirmDialog(busy);

  const status = async () => {
    const result = await request<{ authenticated: boolean; initialized: boolean }>('auth/status');
    setAuthenticated(result.authenticated);
    setInitialized(result.initialized);
  };
  useEffect(() => { void status().catch(err => setError(err instanceof Error ? err.message : 'Launcher unavailable.')); }, []);
  useEffect(() => {
    loadNativeSchema('picoclaw').then(example => {
      const schema = picoClawSchema(example);
      setExampleSections(object(schema.properties) ? Object.keys(schema.properties) : []);
    })
      .catch(err => setError(err instanceof Error ? err.message : 'Could not load PicoClaw example.'));
  }, []);
  useEffect(() => {
    if (config?.storage) {
      setStandaloneStorage(config.storage);
      return;
    }
    let active = true;
    void fetchMemoryBackendState().then(res => {
      const pico = res?.agents?.picoclaw?.storage;
      if (active && pico && typeof pico === 'object') {
        setStandaloneStorage(prev => ({ ...prev, ...pico }));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [config?.storage]);

  const paths: Record<Exclude<Section, 'memory'>, string> = {
    config: 'config', models: 'models', channels: 'channels/catalog', tools: 'tools',
    gateway: 'gateway/status', skills: 'skills', credentials: 'oauth/providers',
  };
  const load = async (target: Section) => {
    if (target === 'memory') {
      setError('');
      setData(null);
      return;
    }
    setBusy(true);
    setError('');
    setData(null);
    try {
      const result = await request<JsonObject>(paths[target]);
      setData(result);
      setSelected('');
      setDraft('');
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Could not load PicoClaw.');
    } finally { setBusy(false); }
  };
  useEffect(() => { if (authenticated && view === 'launcher') void load(section); }, [authenticated, section, view]);

  const authenticate = async () => {
    setBusy(true);
    setError('');
    try {
      if (!initialized) await request('auth/setup', 'POST', { password, confirm: confirmation });
      await request('auth/login', 'POST', { password });
      setPassword('');
      setConfirmation('');
      await status();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally { setBusy(false); }
  };
  const action = async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await request(path, method, body);
      setMessage('PicoClaw accepted the change. A gateway restart may be required.');
      await load(section);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PicoClaw request failed.');
      return false;
    } finally { setBusy(false); }
  };
  const saveConfig = () => {
    if (!selected) return;
    try {
      const value: unknown = JSON.parse(draft);
      if (value === null) throw new Error('Deleting entire configuration sections is not supported.');
      if (JSON.stringify(data?.[selected]) === JSON.stringify(value)) throw new Error('No changes to save.');
      const targetSection = selected;
      const previousValue = data?.[targetSection];
      openConfirm({
        title: `Apply ${targetSection} section`,
        message: `Apply changes to the PicoClaw ${targetSection} section?`,
        confirmLabel: 'Apply Changes',
        tone: 'warning',
        onConfirm: async () => {
          setBusy(true);
          try {
            const current = await request<JsonObject>('config');
            if (JSON.stringify(current[targetSection]) !== JSON.stringify(previousValue)) {
              throw new Error('This section changed since it was loaded. Refresh before editing again.');
            }
            await action('config', 'PATCH', { [targetSection]: configPatch(previousValue, value) });
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save section.');
          } finally {
            setBusy(false);
          }
        },
      });
    } catch (err) { setError(err instanceof Error ? err.message : 'Invalid JSON.'); }
  };
  const saveModel = () => {
    try {
      const model: unknown = JSON.parse(modelDraft);
      if (!object(model)) throw new Error('Model must be a JSON object.');
      openConfirm({
        title: 'Add PicoClaw model',
        message: 'Add this model to PicoClaw?',
        confirmLabel: 'Add Model',
        tone: 'default',
        onConfirm: () => {
          void action('models', 'POST', model).then(saved => {
            if (saved) {
              setModelDraft('{\n  "model_name": "",\n  "model": "",\n  "api_base": "",\n  "api_key": ""\n}');
            }
          });
        },
      });
    } catch (err) { setError(err instanceof Error ? err.message : 'Invalid model JSON.'); }
  };

  const resolvedStorage = config?.storage || standaloneStorage;
  const resolvedConfigs: Record<AgentId, AgentFullConfig> = {
    ...DEFAULT_CONFIGS,
    ...(allConfigs || {}),
    picoclaw: {
      ...(allConfigs?.picoclaw || DEFAULT_CONFIGS.picoclaw),
      ...(config || {}),
      storage: resolvedStorage,
    },
  };

  const renderEmbeddedMemoryBackend = () => (
    <MemoryBackendTab
      embedded
      agents={allAgents && allAgents.length > 0 ? allAgents : INITIAL_AGENTS}
      selectedAgentId="picoclaw"
      configs={resolvedConfigs}
      onUpdateAgentStorage={(targetId, storage) => {
        if (targetId === 'picoclaw') {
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

  const button = 'rounded-lg bg-slate-700 px-3 py-2 text-xs text-white disabled:opacity-50 cursor-pointer';
  const activeButton = 'rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white cursor-pointer';
  const input = 'w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-sm text-white';
  const activeView = embedded ? (view === 'memory' ? 'memory' : 'launcher') : view;

  return <div className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 p-5 text-slate-800 dark:text-slate-200">
    {!embedded && (
      <>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">PicoClaw Configuration</h2>
        <p className="text-xs text-slate-600 dark:text-slate-400">Changes are validated and saved by the PicoClaw launcher.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={view === 'launcher' ? activeButton : button} aria-pressed={view === 'launcher'} onClick={() => setView('launcher')}>Launcher Settings</button>
          <button type="button" className={view === 'memory' ? activeButton : button} aria-pressed={view === 'memory'} onClick={() => setView('memory')}>Memory Backend</button>
          <button type="button" className={view === 'env' ? activeButton : button} aria-pressed={view === 'env'} onClick={() => setView('env')}>Environment Files</button>
        </div>
      </>
    )}
    {embedded && (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">PicoClaw Launcher Sections &amp; Controls</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Changes here are validated and patched directly through the live PicoClaw launcher API.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={activeView === 'launcher' ? activeButton : button}
            aria-pressed={activeView === 'launcher'}
            onClick={() => setView('launcher')}
          >
            Launcher
          </button>
          <button
            type="button"
            data-testid="picoclaw-settings-memory-backend-btn"
            className={activeView === 'memory' ? activeButton : button}
            aria-pressed={activeView === 'memory'}
            onClick={() => setView('memory')}
          >
            Memory Backend ({resolvedStorage.memoryBackend})
          </button>
          {onOpenMemoryBackendTab && (
            <button
              type="button"
              onClick={onOpenMemoryBackendTab}
              className="rounded-lg border border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-2 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 cursor-pointer"
            >
              Full Memory Tab
            </button>
          )}
        </div>
      </div>
    )}
    {activeView === 'env' ? (
      <EnvFilesEditor agentId="picoclaw" />
    ) : activeView === 'memory' ? (
      renderEmbeddedMemoryBackend()
    ) : (
      <>
        {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
        {message && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{message}</p>}
        {!authenticated ? <div className="max-w-md space-y-3">
          <p className="text-sm">{initialized ? 'Sign in to the PicoClaw launcher.' : 'Set up the PicoClaw launcher password.'}</p>
          <label className="block text-xs">Password<input className={input} type="password" autoComplete={initialized ? 'current-password' : 'new-password'} value={password} onChange={event => setPassword(event.target.value)} /></label>
          {!initialized && <label className="block text-xs">Confirm password<input className={input} type="password" autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>}
          <button className={button} disabled={busy || !password} onClick={() => void authenticate()}>{initialized ? 'Sign in' : 'Set password and sign in'}</button>
        </div> : <>
          <div className="flex flex-wrap gap-2">
            {(['config', 'models', 'channels', 'tools', 'gateway', 'skills', 'credentials', 'memory'] as Section[]).map(item =>
              <button key={item} className={section === item ? activeButton : button} disabled={busy} aria-pressed={section === item} onClick={() => setSection(item)}>{item === 'memory' ? 'Memory Backend' : item[0].toUpperCase() + item.slice(1)}</button>)}
            {section !== 'memory' && <button className={button} disabled={busy} onClick={() => void load(section)}>Refresh</button>}
            <button className={button} disabled={busy} onClick={() => void request('auth/logout', 'POST', {}).then(() => {
              setAuthenticated(false);
              setData(null);
              setDraft('');
              setModelDraft('{\n  "model_name": "",\n  "model": "",\n  "api_base": "",\n  "api_key": ""\n}');
            }).catch(err => setError(err instanceof Error ? err.message : 'Logout failed.'))}>Sign out</button>
          </div>
          {section === 'memory' && renderEmbeddedMemoryBackend()}
          {section === 'config' && data && <>
            <p className="text-xs text-slate-600 dark:text-slate-400">Select a native configuration section. Masked secrets are preserved by the launcher; use its credential controls to change them.</p>
            <label className="block text-xs">Configuration section
              <select className={input} value={selected} onChange={event => {
                const key = event.target.value;
                setSelected(key);
                setDraft(key ? JSON.stringify(data[key] === undefined ? {} : data[key], null, 2) : '');
              }}>
                <option value="">Select a section</option>
                {[...new Set([...Object.keys(data), ...exampleSections])].filter(key => key !== 'model_list').sort().map(key => <option key={key} value={key}>{key}</option>)}
              </select>
            </label>
            {selected && <>
              <NativeSchemaEditor key={selected} agent="picoclaw" section={selected} value={draft} onChange={setDraft} disabled={busy} />
              <button className={button} disabled={busy} onClick={() => void saveConfig()}>Save section</button>
            </>}
          </>}
          {section === 'models' && data && <>
            <p className="text-xs text-slate-600 dark:text-slate-400">Model identifiers use PicoClaw's native format. Edit existing models in the launcher to preserve all model fields and keys.</p>
            {Array.isArray(data.models) && data.models.filter(object).map(model =>
              <div className="flex flex-wrap items-center gap-2" key={String(model.index)}>
                <span className="text-sm">{String(model.model_name)} ({String(model.model)}){model.is_default ? ' — default' : ''}</span>
                <button className={button} disabled={busy || model.default_model_allowed === false} onClick={() => void action('models/default', 'POST', { model_name: model.model_name })}>Set default</button>
                <button className={button} disabled={busy || model.is_virtual === true || typeof model.index !== 'number' || model.index < 0} onClick={() => {
                  const modelName = String(model.model_name);
                  const modelIndex = Number(model.index);
                  openConfirm({
                    title: 'Delete PicoClaw model',
                    message: `Delete model ${modelName}?`,
                    confirmLabel: 'Delete Model',
                    tone: 'danger',
                    onConfirm: () => {
                      void action(`models/${modelIndex}`, 'DELETE');
                    },
                  });
                }}>Delete</button>
              </div>)}
            <label className="block text-xs">Add model JSON
              <textarea className={`${input} min-h-48 font-mono`} value={modelDraft} onChange={event => setModelDraft(event.target.value)} />
            </label>
            <button className={button} disabled={busy} onClick={saveModel}>Add model</button>
          </>}
          {section === 'tools' && data && Array.isArray(data.tools) && data.tools.filter(object).map(tool =>
            <div className="flex items-center gap-2" key={String(tool.name)}>
              <span className="text-sm">{String(tool.name)}: {String(tool.status)}</span>
              <button className={button} disabled={busy || tool.status === 'blocked'} onClick={() =>
                void action(`tools/${encodeURIComponent(String(tool.name))}/state`, 'PUT', { enabled: tool.status !== 'enabled' })}>
                {tool.status === 'enabled' ? 'Disable' : 'Enable'}
              </button>
            </div>)}
          {section === 'gateway' && <div className="flex gap-2">{(['start', 'stop', 'restart'] as const).map(command =>
            <button key={command} className={button} disabled={busy} onClick={() => {
              const label = command[0].toUpperCase() + command.slice(1);
              openConfirm({
                title: `${label} PicoClaw gateway`,
                message: `${command} the PicoClaw gateway?`,
                confirmLabel: label,
                tone: command === 'stop' ? 'danger' : 'warning',
                onConfirm: () => {
                  void action(`gateway/${command}`, 'POST');
                },
              });
            }}>{command}</button>)}</div>}
          {section !== 'config' && section !== 'memory' && data && <pre className="overflow-auto rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-xs">{JSON.stringify(data, null, 2)}</pre>}
        </>}
      </>
    )}
    <ConfirmActionModal {...confirmProps} testId="picoclaw-confirm-modal" />
  </div>;
};
