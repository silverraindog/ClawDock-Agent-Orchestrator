import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Save, Play } from 'lucide-react';
import { AgentFullConfig, AgentId, AgentInfo, StorageConfig } from '../types';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { fetchMemoryBackendState } from '../utils/apiBridge';
import { apiFetch } from '../utils/api/core';
import { EnvFilesEditor } from './EnvFilesEditor';
import { MemoryBackendTab } from './MemoryBackendTab';
import { ZeroClawRepair } from './ZeroClawRepair';
import {
  type McpAuthMode,
  type McpBearerSource,
  deriveMcpAuthDraft,
  normalizeEnvVarName,
  resolveMcpAuthInput,
} from '../utils/agentMcpSchema';

type FieldValue = string | number | boolean | string[] | null;
type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'nullable_boolean' | 'select' | 'strings';
type ConfigSubTab = 'runtime' | 'risk_profiles' | 'runtime_profiles' | 'mcp';

interface ProfileMeta {
  name: string;
  description: string;
}

interface McpServerSummary {
  name: string;
  previousName?: string;
  transport: string;
  url?: string | null;
  command?: string | null;
  args?: string[];
  toolTimeoutSecs?: number | null;
  hasSecretEnv?: boolean;
  hasSecretHeaders?: boolean;
  hasAuthHeader?: boolean;
  authorizationHeader?: string;
  source?: string;
  migrateToV4?: boolean;
}

interface McpServerFormDraft {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  url: string;
  authMode: McpAuthMode;
  bearerSource: McpBearerSource;
  bearerEnvVar: string;
  bearerToken: string;
  authorizationHeader: string;
  customAuth: string;
  command: string;
  argsText: string;
  toolTimeoutSecs: string;
}

function parseMcpArgsText(raw: string): string[] {
  const args: string[] = [];
  const regex = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match[1] !== undefined) args.push(match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    else if (match[2] !== undefined) args.push(match[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
    else if (match[3] !== undefined) args.push(match[3]);
  }
  return args;
}

function formatMcpArgs(args?: string[]): string {
  return (args || [])
    .map(arg => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(' ');
}

function createEmptyMcpDraft(): McpServerFormDraft {
  return {
    name: '',
    transport: 'http',
    url: '',
    authMode: 'none',
    bearerSource: 'env',
    bearerEnvVar: '',
    bearerToken: '',
    authorizationHeader: '',
    customAuth: '',
    command: '',
    argsText: '',
    toolTimeoutSecs: '',
  };
}

function normalizeMcpListForCompare(servers?: McpServerSummary[]): string {
  return JSON.stringify(
    (servers || []).map(server => ({
      name: server.name.trim(),
      transport: server.transport,
      url: server.url || null,
      authorizationHeader: server.authorizationHeader || '',
      command: server.command || null,
      args: server.args || [],
      toolTimeoutSecs: server.toolTimeoutSecs ?? null,
      source: server.source || 'mcp.servers',
      migrateToV4: Boolean(server.migrateToV4),
    }))
  );
}

interface Field {
  label: string;
  type: FieldType;
  value: FieldValue;
  options?: string[];
  description?: string;
  group?: string;
}

export interface ZeroClawFormPayload {
  revision: string;
  agent: string;
  provider: string;
  activeRiskProfile?: string | null;
  activeRuntimeProfile?: string | null;
  riskProfiles?: ProfileMeta[];
  runtimeProfiles?: ProfileMeta[];
  mcpServers?: McpServerSummary[];
  fields: Record<string, Field>;
  profiles: Record<string, Record<string, Field>>;
}

export interface ZeroClawSettingsProps {
  initialNative?: boolean;
  initialConfigSubTab?: ConfigSubTab;
  initialForm?: ZeroClawFormPayload | null;
  embedded?: boolean;
  config?: AgentFullConfig;
  allAgents?: AgentInfo[];
  allConfigs?: Record<AgentId, AgentFullConfig>;
  onChangeConfig?: (nextConfig: AgentFullConfig) => void;
  onUpdateAgentConfig?: (agentId: AgentId, nextCfg: AgentFullConfig) => void;
  onOpenMemoryBackendTab?: () => void;
}

const OPTION_LABELS: Record<string, Record<string, string>> = {
  level: {
    readonly: 'Read-only (readonly)',
    supervised: 'Supervised (supervised)',
    full: 'Full autonomy (full)',
  },
  mode: {
    forbidden: 'Forbidden (forbidden)',
    allow: 'Allow delegation (allow)',
  },
  sandbox_backend: {
    '': 'Inherit global',
    firejail: 'Firejail (firejail)',
    landlock: 'Landlock (landlock)',
    docker: 'Docker (docker)',
  },
  prompt_injection_mode: {
    '': 'Inherit global',
    full: 'Full inline instructions (full)',
    compact: 'Compact metadata (compact)',
  },
};

const RISK_POLICY_KEYS = ['level', 'delegation_policy.mode', 'sandbox_enabled', 'sandbox_backend', 'sandbox_image'];
const RISK_GUARDRAIL_KEYS = ['workspace_only', 'block_high_risk_commands', 'require_approval_for_medium_risk', 'deny_all_tools'];
const RISK_LIST_KEYS = [
  'allowed_commands',
  'auto_approve',
  'always_ask',
  'allowed_tools',
  'excluded_tools',
  'allowed_roots',
  'allowed_directories',
  'forbidden_paths',
  'firejail_args',
  'shell_env_passthrough',
];

const RUNTIME_EXECUTION_KEYS = [
  'agentic',
  'parallel_tools',
  'single_tool_rounds',
  'strict_tool_parsing',
  'deferred_builtin_tools',
  'prompt_injection_mode',
  'tool_dispatcher',
  'tool_call_dedup_exempt',
];
const RUNTIME_LIMIT_KEYS = [
  'agentic_timeout_secs',
  'shell_timeout_secs',
  'max_tool_iterations',
  'max_context_tokens',
  'max_history_messages',
  'compact_context',
  'context_compact_ratio',
  'max_actions_per_hour',
  'max_cost_per_day_cents',
  'max_delegation_depth',
  'memory_recall_limit',
  'keep_tool_context_turns',
  'max_system_prompt_chars',
  'max_tool_result_chars',
];

function displayValue(field: Field): string | boolean {
  if (field.type === 'boolean') return Boolean(field.value);
  if (field.type === 'nullable_boolean') {
    if (field.value === true) return 'true';
    if (field.value === false) return 'false';
    return 'inherit';
  }
  if (Array.isArray(field.value)) return field.value.join(', ');
  return String(field.value ?? '');
}

function buildInitialDraft(data: ZeroClawFormPayload): Record<string, string | boolean> {
  return Object.fromEntries(
    Object.entries({ ...data.fields, ...(data.profiles[data.provider] || {}) }).map(([key, field]) => [
      key,
      displayValue(field),
    ])
  );
}

function formatProfileTitle(name: string): string {
  if (!name) return '';
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());
}

function formatOptionLabel(key: string, opt: string): string {
  const leaf = key.split('.').pop() || key;
  const known = OPTION_LABELS[leaf]?.[opt];
  if (known) return known;
  if (opt === '') return 'None / inherit';
  return opt;
}

function inferRiskProfiles(data: ZeroClawFormPayload): ProfileMeta[] {
  if (data.riskProfiles && data.riskProfiles.length > 0) return data.riskProfiles;
  const names = new Set<string>();
  for (const key of Object.keys(data.fields)) {
    const match = key.match(/^risk_profiles\.([^.]+)\./);
    if (match) names.add(match[1]);
  }
  return Array.from(names).map(name => ({
    name,
    description: `Policy settings loaded from [risk_profiles.${name}].`,
  }));
}

function inferRuntimeProfiles(data: ZeroClawFormPayload): ProfileMeta[] {
  if (data.runtimeProfiles && data.runtimeProfiles.length > 0) return data.runtimeProfiles;
  const names = new Set<string>();
  for (const key of Object.keys(data.fields)) {
    const match = key.match(/^runtime_profiles\.([^.]+)\./);
    if (match) names.add(match[1]);
  }
  return Array.from(names).map(name => ({
    name,
    description: `Execution limits loaded from [runtime_profiles.${name}].`,
  }));
}

function handleTabArrowKeys<T extends string>(
  event: React.KeyboardEvent<HTMLDivElement>,
  ids: T[],
  active: T,
  onSelect: (next: T) => void
) {
  if (ids.length < 2) return;
  const idx = ids.indexOf(active);
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    onSelect(ids[(idx + 1) % ids.length]);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    onSelect(ids[(idx - 1 + ids.length) % ids.length]);
  }
}

async function request<T>(init?: RequestInit): Promise<T> {
  const response = await apiFetch('/api/zeroclaw/repair/form', { ...init, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'ZeroClaw configuration request failed.');
  return body as T;
}

export const ZeroClawSettings: React.FC<ZeroClawSettingsProps> = ({
  initialNative,
  initialConfigSubTab = 'runtime',
  initialForm = null,
  embedded = false,
  config,
  allAgents,
  allConfigs,
  onChangeConfig,
  onUpdateAgentConfig,
  onOpenMemoryBackendTab,
}) => {
  const [view, setView] = useState<'config' | 'native' | 'memory' | 'env'>(initialNative ? 'native' : 'config');
  const [configSubTab, setConfigSubTab] = useState<ConfigSubTab>(initialConfigSubTab);
  const [selectedRiskProfile, setSelectedRiskProfile] = useState<string>('all');
  const [selectedRuntimeProfile, setSelectedRuntimeProfile] = useState<string>('all');
  const [form, setForm] = useState<ZeroClawFormPayload | null>(initialForm);
  const [provider, setProvider] = useState<string>(initialForm?.provider || '');
  const [draft, setDraft] = useState<Record<string, string | boolean>>(
    () => (initialForm ? buildInitialDraft(initialForm) : {})
  );
  const [mcpDraft, setMcpDraft] = useState<McpServerSummary[]>(
    () => (initialForm?.mcpServers ? initialForm.mcpServers.map(s => ({ ...s, previousName: s.name })) : [])
  );
  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [editingMcpIndex, setEditingMcpIndex] = useState<number | null>(null);
  const [mcpEditor, setMcpEditor] = useState<McpServerFormDraft>(() => createEmptyMcpDraft());
  const [mcpEditorError, setMcpEditorError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmRestartPending, setConfirmRestartPending] = useState(false);
  const [standaloneStorage, setStandaloneStorage] = useState<StorageConfig>(
    () => config?.storage || DEFAULT_CONFIGS.zeroclaw.storage
  );

  useEffect(() => {
    setConfigSubTab(initialConfigSubTab);
  }, [initialConfigSubTab]);

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await request<ZeroClawFormPayload>();
      setForm(next);
      setProvider(next.provider);
      setDraft(buildInitialDraft(next));
      setMcpDraft((next.mcpServers || []).map(s => ({ ...s, previousName: s.name })));
      setMcpFormOpen(false);
      setEditingMcpIndex(null);
      setMcpEditorError('');
    } catch (err) {
      setForm(null);
      setError(err instanceof Error ? err.message : 'Could not load configuration.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialForm) return;
    void load();
  }, [initialForm]);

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

  const riskProfiles = useMemo(() => (form ? inferRiskProfiles(form) : []), [form]);
  const runtimeProfiles = useMemo(() => (form ? inferRuntimeProfiles(form) : []), [form]);

  const mcpDirty = useMemo(() => {
    if (!form) return false;
    return normalizeMcpListForCompare(mcpDraft) !== normalizeMcpListForCompare(form.mcpServers);
  }, [form, mcpDraft]);

  const dirtyCount = useMemo(() => {
    if (!form) return 0;
    let count = provider !== form.provider ? 1 : 0;
    const allFields = { ...(form.profiles[provider] || {}), ...form.fields };
    for (const [key, field] of Object.entries<Field>(allFields)) {
      if (draft[key] !== displayValue(field)) count += 1;
    }
    if (mcpDirty) count += 1;
    return count;
  }, [draft, form, mcpDirty, provider]);

  const selectProvider = (next: string) => {
    if (!form) return;
    setProvider(next);
    setConfirmRestartPending(false);
    setDraft(previous => ({
      ...previous,
      ...Object.fromEntries(Object.entries<Field>(form.profiles[next] || {}).map(([key, field]) => [key, displayValue(field)])),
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
      const allFields = { ...(form.profiles[provider] || {}), ...form.fields };
      for (const [key, field] of Object.entries<Field>(allFields)) {
        const input = draft[key];
        const original = displayValue(field);
        if (input === original) continue;
        if (field.type === 'boolean') changes[key] = input === true;
        else if (field.type === 'nullable_boolean') {
          changes[key] = input === 'true' ? true : input === 'false' ? false : null;
        } else if (field.type === 'strings') {
          changes[key] = String(input).split(',').map(item => item.trim()).filter(Boolean);
        } else if (field.type === 'number' || field.type === 'integer') {
          const text = String(input).trim();
          const number = Number(text);
          if (text && (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number)))) {
            throw new Error(`${field.label} must be a valid ${field.type}.`);
          }
          changes[key] = text ? number : null;
        } else changes[key] = String(input);
      }
      if (!Object.keys(changes).length && provider === form.provider && !mcpDirty) {
        throw new Error('No changes to save.');
      }
      const payload: Record<string, unknown> = {
        revision: form.revision,
        changes,
        provider,
        restart,
      };
      if (mcpDirty) {
        payload.mcpServers = mcpDraft;
      }
      const result = await request<{ message: string; backup: string }>({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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

  const renderFieldControl = (key: string, field: Field, fullWidth = false) => {
    const isModified = draft[key] !== displayValue(field);
    const labelText = (
      <span className="flex items-center justify-between gap-2">
        <span className="font-medium text-slate-800 dark:text-slate-200">{field.label}</span>
        {isModified && <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">Modified</span>}
      </span>
    );

    if (field.type === 'boolean') {
      return (
        <label
          key={key}
          className={`flex items-start gap-2.5 py-1 text-xs cursor-pointer ${fullWidth ? 'sm:col-span-2' : ''}`}
        >
          <input
            type="checkbox"
            checked={draft[key] === true}
            onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.checked }))}
            disabled={busy}
            className="mt-0.5 h-4 w-4 accent-indigo-600 shrink-0"
          />
          <span className="space-y-0.5 min-w-0">
            {labelText}
            {field.description && (
              <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {field.description}
              </span>
            )}
          </span>
        </label>
      );
    }

    if (field.type === 'nullable_boolean') {
      return (
        <label key={key} className={`block space-y-1.5 text-xs ${fullWidth ? 'sm:col-span-2' : ''}`}>
          {labelText}
          <select
            value={String(draft[key] ?? 'inherit')}
            disabled={busy}
            onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.value }))}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
          >
            <option value="inherit">Inherit global default</option>
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
          {field.description && (
            <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
              {field.description}
            </span>
          )}
        </label>
      );
    }

    if (field.type === 'select') {
      const options = field.options && field.options.length > 0 ? field.options : [String(draft[key] ?? '')];
      return (
        <label key={key} className={`block space-y-1.5 text-xs ${fullWidth ? 'sm:col-span-2' : ''}`}>
          {labelText}
          <select
            value={String(draft[key] ?? '')}
            disabled={busy}
            onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.value }))}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
          >
            {options.map(opt => (
              <option key={opt || '__empty__'} value={opt}>
                {formatOptionLabel(key, opt)}
              </option>
            ))}
          </select>
          {field.description && (
            <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
              {field.description}
            </span>
          )}
        </label>
      );
    }

    return (
      <label key={key} className={`block space-y-1.5 text-xs ${fullWidth ? 'sm:col-span-2' : ''}`}>
        {labelText}
        <input
          type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
          step={field.type === 'number' ? 'any' : undefined}
          min={field.type === 'integer' && key.startsWith('runtime_profiles.') ? 0 : undefined}
          value={String(draft[key] ?? '')}
          onChange={event => setDraft(prev => ({ ...prev, [key]: event.target.value }))}
          disabled={busy}
          placeholder={field.type === 'strings' ? 'Comma-separated values' : field.type === 'integer' || field.type === 'number' ? 'Inherit default' : undefined}
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 tabular-nums"
        />
        {field.description ? (
          <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            {field.description}
            {field.type === 'strings' ? ' Separate entries with commas.' : ''}
          </span>
        ) : field.type === 'strings' ? (
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">Comma-separated values</span>
        ) : null}
      </label>
    );
  };

  const renderRuntimeSection = (data: ZeroClawFormPayload) => {
    const modelEntries = Object.entries<Field>(data.profiles[provider] || {});
    const agentEntries = Object.entries<Field>(data.fields).filter(([key]) => key.startsWith('agent.'));
    const channelEntries = Object.entries<Field>(data.fields).filter(([key]) => key.startsWith('channel.'));
    const legacyOtherEntries = Object.entries<Field>(data.fields).filter(
      ([key]) =>
        !key.startsWith('agent.') &&
        !key.startsWith('channel.') &&
        !key.startsWith('risk_profiles.') &&
        !key.startsWith('runtime_profiles.') &&
        !key.startsWith('mcp.')
    );

    return (
      <div className="space-y-6">
        <section className="space-y-4">
          <div className="space-y-0.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Model &amp; Provider Profile</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Select the active provider alias from <code className="font-mono text-slate-600 dark:text-slate-300">[providers.models.*]</code> and adjust inference settings.
            </p>
          </div>
          <label className="block space-y-1.5 text-xs max-w-sm">
            <span className="block font-medium text-slate-800 dark:text-slate-200">Provider Profile</span>
            <select
              value={provider}
              disabled={busy}
              onChange={event => selectProvider(event.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            >
              {Object.keys(data.profiles).map(name => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            {modelEntries.map(([key, field]) => renderFieldControl(key, field))}
          </div>
        </section>

        {agentEntries.length > 0 && (
          <section className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Assigned Profiles</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose which risk and runtime profiles <code className="font-mono text-slate-600 dark:text-slate-300">[agents.{data.agent}]</code> uses.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {agentEntries.map(([key, field]) => renderFieldControl(key, field))}
            </div>
          </section>
        )}

        {(channelEntries.length > 0 || legacyOtherEntries.length > 0) && (
          <section className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Linked Channels</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Enable or constrain messaging channels linked to this agent in <code className="font-mono text-slate-600 dark:text-slate-300">config.toml</code>.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {channelEntries.map(([key, field]) => renderFieldControl(key, field))}
              {legacyOtherEntries.map(([key, field]) => renderFieldControl(key, field))}
            </div>
          </section>
        )}
      </div>
    );
  };

  const renderRiskProfilesSection = (data: ZeroClawFormPayload) => {
    if (riskProfiles.length === 0) {
      return (
        <div className="py-8 text-center space-y-2">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white">No Risk Profiles Found</h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Add a <code className="font-mono text-slate-700 dark:text-slate-300">[risk_profiles.supervised]</code> or <code className="font-mono text-slate-700 dark:text-slate-300">[risk_profiles.yolo]</code> section in Native <code className="font-mono text-slate-700 dark:text-slate-300">config.toml</code>, then reload the live form.
          </p>
        </div>
      );
    }

    const activeSelection = selectedRiskProfile !== 'all' && riskProfiles.some(p => p.name === selectedRiskProfile)
      ? selectedRiskProfile
      : 'all';
    const visibleProfiles = activeSelection === 'all'
      ? riskProfiles
      : riskProfiles.filter(p => p.name === activeSelection);
    const tabIds = ['all', ...riskProfiles.map(p => p.name)];
    const activeAssigned = String(draft['agent.risk_profile'] ?? data.activeRiskProfile ?? '');

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Risk Profiles</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Autonomy levels, sandbox isolation, delegation rules, and command/tool guardrails per profile.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Risk profile sections"
            onKeyDown={event => handleTabArrowKeys(event, tabIds, activeSelection, setSelectedRiskProfile)}
            className="flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSelection === 'all'}
              onClick={() => setSelectedRiskProfile('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSelection === 'all'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              All ({riskProfiles.length})
            </button>
            {riskProfiles.map(profile => {
              const selected = activeSelection === profile.name;
              return (
                <button
                  key={profile.name}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setSelectedRiskProfile(profile.name)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {formatProfileTitle(profile.name)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {visibleProfiles.map((profile, idx) => {
            const prefix = `risk_profiles.${profile.name}.`;
            const policyEntries = RISK_POLICY_KEYS
              .map(sub => [`${prefix}${sub}`, data.fields[`${prefix}${sub}`]] as const)
              .filter((pair): pair is [string, Field] => Boolean(pair[1]));
            const guardrailEntries = RISK_GUARDRAIL_KEYS
              .map(sub => [`${prefix}${sub}`, data.fields[`${prefix}${sub}`]] as const)
              .filter((pair): pair is [string, Field] => Boolean(pair[1]));
            const listEntries = RISK_LIST_KEYS
              .map(sub => [`${prefix}${sub}`, data.fields[`${prefix}${sub}`]] as const)
              .filter((pair): pair is [string, Field] => Boolean(pair[1]));
            const isAssigned = activeAssigned === profile.name;

            return (
              <section key={profile.name} className={idx === 0 ? 'space-y-5' : 'pt-6 space-y-5'}>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <h5 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
                      {formatProfileTitle(profile.name)}
                    </h5>
                    <code className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      [risk_profiles.{profile.name}]
                    </code>
                    {isAssigned && (
                      <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                        · Active on {data.agent}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{profile.description}</p>
                </div>

                {policyEntries.length > 0 && (
                  <div className="space-y-3">
                    <h6 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Policy &amp; Sandbox
                    </h6>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {policyEntries.map(([key, field]) => renderFieldControl(key, field))}
                    </div>
                  </div>
                )}

                {guardrailEntries.length > 0 && (
                  <div className="space-y-3">
                    <h6 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Guardrails
                    </h6>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {guardrailEntries.map(([key, field]) => renderFieldControl(key, field))}
                    </div>
                  </div>
                )}

                {listEntries.length > 0 && (
                  <div className="space-y-3">
                    <h6 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Command, Tool &amp; Path Lists
                    </h6>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {listEntries.map(([key, field]) => renderFieldControl(key, field))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    );
  };

  const renderRuntimeProfilesSection = (data: ZeroClawFormPayload) => {
    if (runtimeProfiles.length === 0) {
      return (
        <div className="py-8 text-center space-y-2">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white">No Runtime Profiles Found</h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Add a <code className="font-mono text-slate-700 dark:text-slate-300">[runtime_profiles.default]</code> or <code className="font-mono text-slate-700 dark:text-slate-300">[runtime_profiles.unbounded]</code> section in Native <code className="font-mono text-slate-700 dark:text-slate-300">config.toml</code>, then reload the live form.
          </p>
        </div>
      );
    }

    const activeSelection = selectedRuntimeProfile !== 'all' && runtimeProfiles.some(p => p.name === selectedRuntimeProfile)
      ? selectedRuntimeProfile
      : 'all';
    const visibleProfiles = activeSelection === 'all'
      ? runtimeProfiles
      : runtimeProfiles.filter(p => p.name === activeSelection);
    const tabIds = ['all', ...runtimeProfiles.map(p => p.name)];
    const activeAssigned = String(draft['agent.runtime_profile'] ?? data.activeRuntimeProfile ?? '');

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Runtime Profiles</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Agentic loop behavior, context limits, timeouts, and tool-iteration ceilings per profile.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Runtime profile sections"
            onKeyDown={event => handleTabArrowKeys(event, tabIds, activeSelection, setSelectedRuntimeProfile)}
            className="flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSelection === 'all'}
              onClick={() => setSelectedRuntimeProfile('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSelection === 'all'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              All ({runtimeProfiles.length})
            </button>
            {runtimeProfiles.map(profile => {
              const selected = activeSelection === profile.name;
              return (
                <button
                  key={profile.name}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setSelectedRuntimeProfile(profile.name)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {formatProfileTitle(profile.name)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {visibleProfiles.map((profile, idx) => {
            const prefix = `runtime_profiles.${profile.name}.`;
            const execEntries = RUNTIME_EXECUTION_KEYS
              .map(sub => [`${prefix}${sub}`, data.fields[`${prefix}${sub}`]] as const)
              .filter((pair): pair is [string, Field] => Boolean(pair[1]));
            const limitEntries = RUNTIME_LIMIT_KEYS
              .map(sub => [`${prefix}${sub}`, data.fields[`${prefix}${sub}`]] as const)
              .filter((pair): pair is [string, Field] => Boolean(pair[1]));
            const isAssigned = activeAssigned === profile.name;

            return (
              <section key={profile.name} className={idx === 0 ? 'space-y-5' : 'pt-6 space-y-5'}>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <h5 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
                      {formatProfileTitle(profile.name)}
                    </h5>
                    <code className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      [runtime_profiles.{profile.name}]
                    </code>
                    {isAssigned && (
                      <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                        · Active on {data.agent}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{profile.description}</p>
                </div>

                {execEntries.length > 0 && (
                  <div className="space-y-3">
                    <h6 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Execution &amp; Tool Behavior
                    </h6>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {execEntries.map(([key, field]) => renderFieldControl(key, field))}
                    </div>
                  </div>
                )}

                {limitEntries.length > 0 && (
                  <div className="space-y-3">
                    <h6 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Limits, Context &amp; Budgets
                    </h6>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {limitEntries.map(([key, field]) => renderFieldControl(key, field))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    );
  };

  const openAddMcpServer = () => {
    setEditingMcpIndex(null);
    setMcpEditor(createEmptyMcpDraft());
    setMcpEditorError('');
    setMcpFormOpen(true);
  };

  const openEditMcpServer = (idx: number, server: McpServerSummary) => {
    const transport = server.transport === 'stdio' || server.transport === 'sse' ? server.transport : 'http';
    const authDraft = deriveMcpAuthDraft(server, { supportsAuthMode: false });
    setEditingMcpIndex(idx);
    setMcpEditor({
      name: server.name,
      transport,
      url: server.url || '',
      ...authDraft,
      command: server.command || '',
      argsText: formatMcpArgs(server.args),
      toolTimeoutSecs: server.toolTimeoutSecs !== null && server.toolTimeoutSecs !== undefined ? String(server.toolTimeoutSecs) : '',
    });
    setMcpEditorError('');
    setMcpFormOpen(true);
  };

  const handleSaveMcpEditor = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = mcpEditor.name.trim();
    if (!trimmedName) {
      setMcpEditorError('Server name is required.');
      return;
    }
    const duplicate = mcpDraft.some((s, idx) => idx !== editingMcpIndex && s.name === trimmedName);
    if (duplicate) {
      setMcpEditorError(`A server named "${trimmedName}" already exists.`);
      return;
    }

    let url: string | null = null;
    let command: string | null = null;
    let args: string[] = [];
    if (mcpEditor.transport === 'stdio') {
      command = mcpEditor.command.trim();
      if (!command) {
        setMcpEditorError('Command is required for stdio transport.');
        return;
      }
      args = parseMcpArgsText(mcpEditor.argsText);
    } else {
      url = mcpEditor.url.trim();
      if (!url) {
        setMcpEditorError(`URL is required for ${mcpEditor.transport} transport.`);
        return;
      }
      if (!/^https?:\/\//i.test(url)) {
        setMcpEditorError('URL must start with http:// or https://.');
        return;
      }
    }

    let toolTimeoutSecs: number | null = null;
    if (mcpEditor.toolTimeoutSecs.trim() !== '') {
      const parsedTimeout = Number(mcpEditor.toolTimeoutSecs.trim());
      if (!Number.isInteger(parsedTimeout) || parsedTimeout < 0) {
        setMcpEditorError('Tool timeout must be a non-negative integer.');
        return;
      }
      toolTimeoutSecs = parsedTimeout;
    }

    const resolvedAuth =
      mcpEditor.transport === 'stdio'
        ? {}
        : resolveMcpAuthInput(mcpEditor, { supportsAuthMode: false });
    if (resolvedAuth.error) {
      setMcpEditorError(resolvedAuth.error);
      return;
    }

    setMcpDraft(prev => {
      const existing = editingMcpIndex !== null ? prev[editingMcpIndex] : undefined;
      const isLegacy = Boolean(existing?.source && existing.source.startsWith('mcp_servers.'));
      const trimmedAuth = resolvedAuth.authorizationHeader || '';
      const updatedEntry: McpServerSummary = {
        name: trimmedName,
        previousName: existing?.previousName || existing?.name,
        transport: mcpEditor.transport,
        url,
        command,
        args,
        toolTimeoutSecs,
        hasSecretEnv: existing?.hasSecretEnv,
        hasSecretHeaders: Boolean(existing?.hasSecretHeaders || trimmedAuth),
        hasAuthHeader: Boolean(existing?.hasAuthHeader || trimmedAuth),
        ...(trimmedAuth ? { authorizationHeader: trimmedAuth } : {}),
        source: existing?.source || 'mcp.servers',
        migrateToV4: isLegacy ? true : existing?.migrateToV4,
      };
      if (editingMcpIndex === null) return [...prev, updatedEntry];
      return prev.map((item, idx) => (idx === editingMcpIndex ? updatedEntry : item));
    });
    setMcpFormOpen(false);
    setEditingMcpIndex(null);
    setMcpEditorError('');
  };

  const handleRemoveMcpServer = (idx: number) => {
    setMcpDraft(prev => prev.filter((_, i) => i !== idx));
    if (editingMcpIndex === idx) {
      setMcpFormOpen(false);
      setEditingMcpIndex(null);
      setMcpEditorError('');
    }
  };

  const renderMcpSection = (data: ZeroClawFormPayload) => {
    const mcpEntries = Object.entries<Field>(data.fields).filter(([key]) => key.startsWith('mcp.'));
    const servers = mcpDraft;
    const inputCls =
      'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';

    return (
      <div className="space-y-6">
        <section className="space-y-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <h4 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">MCP Client</h4>
              <code className="text-xs font-mono text-slate-500 dark:text-slate-400">[mcp]</code>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Control external Model Context Protocol tool loading. Changes write cleanly to <code className="font-mono text-slate-600 dark:text-slate-300">[mcp]</code> without modifying secret headers or env vars.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {mcpEntries.map(([key, field]) => renderFieldControl(key, field))}
          </div>
        </section>

        <section className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-0.5">
              <h5 className="text-sm font-semibold text-slate-900 dark:text-white">MCP Servers</h5>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Add, edit, or remove <code className="font-mono text-slate-600 dark:text-slate-300">[[mcp.servers]]</code> entries directly. Saves run through ZeroClaw validation and preserve existing secret <code className="font-mono">env</code> and <code className="font-mono">headers</code> maps.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={openAddMcpServer}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Add Server</span>
            </button>
          </div>

          {mcpDirty && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              MCP server changes are staged. Click <span className="font-semibold">{embedded ? 'Save Runtime Form' : 'Save File'}</span> or <span className="font-semibold">{embedded ? 'Save Form & Restart' : 'Save & Apply to Agent'}</span> above to validate and write <code className="font-mono">config.toml</code>.
            </p>
          )}

          {mcpFormOpen && (
            <form onSubmit={handleSaveMcpEditor} className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-4 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h6 className="text-xs font-semibold text-slate-900 dark:text-white">
                  {editingMcpIndex !== null ? `Edit Server: ${servers[editingMcpIndex]?.name || ''}` : 'Add MCP Server'}
                </h6>
                <button
                  type="button"
                  onClick={() => {
                    setMcpFormOpen(false);
                    setEditingMcpIndex(null);
                    setMcpEditorError('');
                  }}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              </div>

              {mcpEditorError && (
                <p role="alert" className="text-xs font-medium text-rose-700 dark:text-rose-300">{mcpEditorError}</p>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label htmlFor="zeroclaw-mcp-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Server Name
                  </label>
                  <input
                    id="zeroclaw-mcp-name"
                    type="text"
                    value={mcpEditor.name}
                    onChange={e => setMcpEditor(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="everos"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label htmlFor="zeroclaw-mcp-transport" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Transport
                  </label>
                  <select
                    id="zeroclaw-mcp-transport"
                    value={mcpEditor.transport}
                    onChange={e => setMcpEditor(prev => ({ ...prev, transport: e.target.value as 'stdio' | 'http' | 'sse' }))}
                    className={inputCls}
                  >
                    <option value="http">http</option>
                    <option value="sse">sse</option>
                    <option value="stdio">stdio</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="zeroclaw-mcp-timeout" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Tool Timeout (s)
                  </label>
                  <input
                    id="zeroclaw-mcp-timeout"
                    type="number"
                    min={0}
                    value={mcpEditor.toolTimeoutSecs}
                    onChange={e => setMcpEditor(prev => ({ ...prev, toolTimeoutSecs: e.target.value }))}
                    placeholder="Default"
                    className={`${inputCls} tabular-nums`}
                  />
                </div>

                {mcpEditor.transport === 'stdio' ? (
                  <>
                    <div>
                      <label htmlFor="zeroclaw-mcp-command" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Command
                      </label>
                      <input
                        id="zeroclaw-mcp-command"
                        type="text"
                        value={mcpEditor.command}
                        onChange={e => setMcpEditor(prev => ({ ...prev, command: e.target.value }))}
                        placeholder="npx"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="zeroclaw-mcp-args" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Arguments (space-separated)
                      </label>
                      <input
                        id="zeroclaw-mcp-args"
                        type="text"
                        value={mcpEditor.argsText}
                        onChange={e => setMcpEditor(prev => ({ ...prev, argsText: e.target.value }))}
                        placeholder="-y @modelcontextprotocol/server-filesystem /data"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="sm:col-span-2">
                      <label htmlFor="zeroclaw-mcp-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Endpoint URL
                      </label>
                      <input
                        id="zeroclaw-mcp-url"
                        type="url"
                        value={mcpEditor.url}
                        onChange={e => setMcpEditor(prev => ({ ...prev, url: e.target.value }))}
                        placeholder="http://everos-mcp:8765/mcp"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="zeroclaw-mcp-auth-mode" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Auth Mode
                      </label>
                      <select
                        id="zeroclaw-mcp-auth-mode"
                        value={mcpEditor.authMode}
                        onChange={e => setMcpEditor(prev => ({ ...prev, authMode: e.target.value as McpAuthMode }))}
                        className={inputCls}
                      >
                        <option value="none">None</option>
                        <option value="bearer">Bearer token (headers.Authorization)</option>
                        <option value="header">Custom Authorization header</option>
                      </select>
                    </div>
                    {mcpEditor.authMode === 'bearer' && (
                      <>
                        <div>
                          <label htmlFor="zeroclaw-mcp-bearer-source" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Token Source
                          </label>
                          <select
                            id="zeroclaw-mcp-bearer-source"
                            value={mcpEditor.bearerSource}
                            onChange={e => setMcpEditor(prev => ({ ...prev, bearerSource: e.target.value as McpBearerSource }))}
                            className={inputCls}
                          >
                            <option value="env">Environment variable (recommended)</option>
                            <option value="token">Enter token directly</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          {mcpEditor.bearerSource === 'env' ? (
                            <>
                              <label htmlFor="zeroclaw-mcp-bearer-env" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                                Environment Variable Name
                              </label>
                              <input
                                id="zeroclaw-mcp-bearer-env"
                                type="text"
                                autoComplete="off"
                                value={mcpEditor.bearerEnvVar}
                                onChange={e => setMcpEditor(prev => ({ ...prev, bearerEnvVar: e.target.value }))}
                                placeholder={
                                  editingMcpIndex !== null && servers[editingMcpIndex]?.hasAuthHeader
                                    ? 'Configured (hidden) — leave blank to keep'
                                    : 'EVEROS_API_KEY'
                                }
                                className={`${inputCls} font-mono`}
                              />
                            </>
                          ) : (
                            <>
                              <label htmlFor="zeroclaw-mcp-bearer-token" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                                Bearer Token
                              </label>
                              <input
                                id="zeroclaw-mcp-bearer-token"
                                type="password"
                                autoComplete="off"
                                value={mcpEditor.bearerToken}
                                onChange={e => setMcpEditor(prev => ({ ...prev, bearerToken: e.target.value }))}
                                placeholder={
                                  editingMcpIndex !== null && servers[editingMcpIndex]?.hasAuthHeader
                                    ? 'Configured (value hidden) — leave blank to keep'
                                    : 'Enter bearer token'
                                }
                                className={`${inputCls} font-mono`}
                              />
                            </>
                          )}
                        </div>
                        <div className="sm:col-span-2 lg:col-span-3 -mt-1.5">
                          {mcpEditor.bearerSource === 'env' ? (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Writes{' '}
                              <span className="font-mono">
                                {`headers.Authorization = "Bearer \${${normalizeEnvVarName(mcpEditor.bearerEnvVar) || 'EVEROS_API_KEY'}}"`}
                              </span>
                              . Define that variable in ZeroClaw&apos;s <span className="font-mono">.env</span> file.
                            </p>
                          ) : (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">
                              Prefixes <span className="font-mono">Bearer </span> automatically and writes <span className="font-mono">headers.Authorization</span>. Prefer an environment variable so raw keys are not stored in <span className="font-mono">config.toml</span>.
                            </p>
                          )}
                        </div>
                      </>
                    )}
                    {mcpEditor.authMode === 'header' && (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <label htmlFor="zeroclaw-mcp-auth-header" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Authorization Header (<span className="font-mono">headers.Authorization</span>)
                        </label>
                        <input
                          id="zeroclaw-mcp-auth-header"
                          type="password"
                          autoComplete="off"
                          value={mcpEditor.authorizationHeader}
                          onChange={e => setMcpEditor(prev => ({ ...prev, authorizationHeader: e.target.value }))}
                          placeholder={
                            editingMcpIndex !== null && servers[editingMcpIndex]?.hasAuthHeader
                              ? 'Configured (value hidden) — leave blank to keep'
                              : 'Bearer ${EVEROS_API_KEY} or Basic ...'
                          }
                          className={`${inputCls} font-mono`}
                        />
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMcpFormOpen(false);
                    setEditingMcpIndex(null);
                    setMcpEditorError('');
                  }}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {editingMcpIndex !== null ? 'Update Server' : 'Add to Draft'}
                </button>
              </div>
            </form>
          )}

          {servers.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
              No MCP servers are configured yet. Click <span className="font-semibold">Add Server</span> to add an entry to <code className="font-mono text-slate-700 dark:text-slate-300">[[mcp.servers]]</code>.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {servers.map((server, idx) => (
                <div
                  key={`${server.source || 'mcp'}-${server.previousName || server.name || idx}`}
                  className={`flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between ${idx === 0 ? 'pb-3' : 'py-3'}`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <span className="text-xs font-semibold text-slate-900 dark:text-white font-mono">
                        {server.name || `server-${idx + 1}`}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        transport: <code className="font-mono text-slate-700 dark:text-slate-300">{server.transport}</code>
                      </span>
                      {server.toolTimeoutSecs !== null && server.toolTimeoutSecs !== undefined && (
                        <>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            timeout: {server.toolTimeoutSecs}s
                          </span>
                        </>
                      )}
                      {server.source && (
                        <>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <code className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {server.migrateToV4 ? 'mcp.servers (migrating)' : server.source}
                          </code>
                        </>
                      )}
                    </div>
                    {server.url && (
                      <p className="text-xs font-mono text-slate-600 dark:text-slate-300 break-all">{server.url}</p>
                    )}
                    {server.command && (
                      <p className="text-xs font-mono text-slate-600 dark:text-slate-300 break-all">
                        {server.command}
                        {server.args && server.args.length > 0 ? ` ${server.args.join(' ')}` : ''}
                      </p>
                    )}
                    {(server.hasSecretEnv || server.hasSecretHeaders) && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {[
                          server.hasSecretEnv ? 'env configured (values hidden)' : null,
                          server.hasSecretHeaders ? 'headers configured (values hidden)' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openEditMcpServer(idx, server)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRemoveMcpServer(idx)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-rose-300/80 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  };

  const activeView = embedded ? (view === 'memory' ? 'memory' : 'config') : view;
  const configSubTabItems: Array<{ id: ConfigSubTab; label: string; count?: number }> = [
    { id: 'runtime', label: 'Model & Channels' },
    { id: 'risk_profiles', label: 'Risk Profiles', count: form ? riskProfiles.length : undefined },
    { id: 'runtime_profiles', label: 'Runtime Profiles', count: form ? runtimeProfiles.length : undefined },
    { id: 'mcp', label: 'MCP', count: form ? mcpDraft.length : undefined },
  ];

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
            <button type="button" onClick={() => setView('config')} aria-pressed={view === 'config'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'config' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Configuration</button>
            <button type="button" onClick={() => setView('memory')} aria-pressed={view === 'memory'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'memory' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Memory Backend</button>
            <button type="button" onClick={() => setView('native')} aria-pressed={view === 'native'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'native' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Native (config.toml)</button>
            <button type="button" onClick={() => setView('env')} aria-pressed={view === 'env'} className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'env' ? 'bg-indigo-600 text-white' : 'bg-white/80 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800'}`}>Environment Files</button>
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
                  className="rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 px-3 py-1.5 text-xs text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Runtime Profile
                </button>
                <button
                  type="button"
                  data-testid="zeroclaw-settings-memory-backend-btn"
                  onClick={() => setView('memory')}
                  aria-pressed={true}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Memory Backend ({resolvedStorage.memoryBackend})
                </button>
                {onOpenMemoryBackendTab && (
                  <button
                    type="button"
                    onClick={onOpenMemoryBackendTab}
                    className="rounded-lg border border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-1.5 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 whitespace-nowrap shrink-0 cursor-pointer"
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
        <div className="space-y-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70 p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">ZeroClaw Runtime Profile Fields</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Inspect and save live ZeroClaw TOML sections; secrets and unshown tables remain untouched.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {embedded && (
                <>
                  <button
                    type="button"
                    onClick={() => setView('config')}
                    aria-pressed={true}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Runtime Profile
                  </button>
                  <button
                    type="button"
                    data-testid="zeroclaw-settings-memory-backend-btn"
                    onClick={() => setView('memory')}
                    aria-pressed={false}
                    className="rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 px-3 py-1.5 text-xs text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Memory Backend ({resolvedStorage.memoryBackend})
                  </button>
                  {onOpenMemoryBackendTab && (
                    <button
                      type="button"
                      onClick={onOpenMemoryBackendTab}
                      className="rounded-lg border border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-1.5 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 whitespace-nowrap shrink-0 cursor-pointer"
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
              <span>Click the restart button again to save these changes and restart ZeroClaw.</span>
              <button
                type="button"
                onClick={() => setConfirmRestartPending(false)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          {/* TOML Section Subtabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800">
            <div
              role="tablist"
              aria-label="ZeroClaw TOML sections"
              onKeyDown={event =>
                handleTabArrowKeys(
                  event,
                  configSubTabItems.map(item => item.id),
                  configSubTab,
                  setConfigSubTab
                )
              }
              className="flex flex-wrap items-center gap-1 -mb-px"
            >
              {configSubTabItems.map(item => {
                const active = configSubTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setConfigSubTab(item.id)}
                    className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400 dark:border-indigo-400'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.count !== undefined && (
                      <span className="ml-1.5 font-mono text-[11px] opacity-75 tabular-nums">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </div>
            {form && (
              <div className="flex flex-wrap items-center gap-3 pb-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Agent: <strong className="text-slate-800 dark:text-slate-200 font-mono">{form.agent}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Revision: <code className="font-mono text-slate-700 dark:text-slate-300 tabular-nums">{form.revision.slice(0, 12)}</code>
                </span>
                {dirtyCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                      {dirtyCount} unsaved {dirtyCount === 1 ? 'change' : 'changes'}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          {!form ? (
            <div className="py-6 text-center space-y-1.5">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {busy ? 'Loading live ZeroClaw configuration…' : 'Live ZeroClaw form has not loaded yet.'}
              </p>
              {!busy && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Click Reload Live Form once ZeroClaw is running to edit Model, Channels, Risk Profiles, and Runtime Profiles.
                </p>
              )}
            </div>
          ) : configSubTab === 'risk_profiles' ? (
            renderRiskProfilesSection(form)
          ) : configSubTab === 'runtime_profiles' ? (
            renderRuntimeProfilesSection(form)
          ) : configSubTab === 'mcp' ? (
            renderMcpSection(form)
          ) : (
            renderRuntimeSection(form)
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
