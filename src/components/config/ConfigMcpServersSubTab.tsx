import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Pencil,
  Plus,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentId } from '../../types';
import {
  type AgentMcpSchemaSpec,
  type AgentMcpServerEntry,
  type McpAuthMode,
  type McpBearerSource,
  type McpTransportOption,
  deleteAgentMcpServer,
  deriveMcpAuthDraft,
  normalizeEnvVarName,
  parseAgentMcpFromNative,
  resolveMcpAuthInput,
  updateOpenClawMcpSettingsInJson,
  updatePicoClawMcpEnabledInJson,
  upsertAgentMcpServer,
} from '../../utils/agentMcpSchema';

export interface ConfigMcpServersSubTabProps {
  agentId: AgentId;
  spec: AgentMcpSchemaSpec;
  nativeContent: string;
  fileName: string;
  isReadOnly?: boolean;
  savedRevision?: number;
  onUpdateNativeContent: (next: string) => void;
  onOpenZeroClawSafeForm?: () => void;
  onOpenNativeTab?: () => void;
}

interface ServerDraft {
  name: string;
  transport: McpTransportOption;
  url: string;
  authMode: McpAuthMode;
  bearerSource: McpBearerSource;
  bearerEnvVar: string;
  bearerToken: string;
  authorizationHeader: string;
  customAuth: string;
  command: string;
  argsText: string;
  enabled: boolean;
  cwd: string;
  connectTimeoutSecs: string;
  timeoutSecs: string;
  connectionTimeoutMs: string;
  requestTimeoutMs: string;
  toolsIncludeText: string;
  toolsExcludeText: string;
  sslVerify: 'default' | 'true' | 'false';
  supportsParallelToolCalls: 'default' | 'true' | 'false';
}

function createEmptyDraft(spec: AgentMcpSchemaSpec): ServerDraft {
  return {
    name: '',
    transport: spec.transports[0],
    url: '',
    authMode: 'none',
    bearerSource: 'env',
    bearerEnvVar: '',
    bearerToken: '',
    authorizationHeader: '',
    customAuth: '',
    command: '',
    argsText: '',
    enabled: true,
    cwd: '',
    connectTimeoutSecs: '',
    timeoutSecs: '',
    connectionTimeoutMs: '',
    requestTimeoutMs: '',
    toolsIncludeText: '',
    toolsExcludeText: '',
    sslVerify: 'default',
    supportsParallelToolCalls: 'default',
  };
}

function draftFromEntry(spec: AgentMcpSchemaSpec, entry: AgentMcpServerEntry): ServerDraft {
  const authDraft = deriveMcpAuthDraft(entry, { supportsAuthMode: spec.supportsAuthMode });
  return {
    name: entry.name,
    transport: entry.transport,
    url: entry.url || '',
    ...authDraft,
    command: entry.command || '',
    argsText: entry.args
      .map((arg) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
      .join(' '),
    enabled: entry.enabled !== false,
    cwd: entry.cwd || '',
    connectTimeoutSecs:
      typeof entry.connectTimeoutSecs === 'number' ? String(entry.connectTimeoutSecs) : '',
    timeoutSecs:
      typeof entry.timeoutSecs === 'number' ? String(entry.timeoutSecs) : '',
    connectionTimeoutMs:
      typeof entry.connectionTimeoutMs === 'number' ? String(entry.connectionTimeoutMs) : '',
    requestTimeoutMs:
      typeof entry.requestTimeoutMs === 'number' ? String(entry.requestTimeoutMs) : '',
    toolsIncludeText: (entry.toolsInclude || []).join(', '),
    toolsExcludeText: (entry.toolsExclude || []).join(', '),
    sslVerify:
      typeof entry.sslVerify === 'boolean' ? (entry.sslVerify ? 'true' : 'false') : 'default',
    supportsParallelToolCalls:
      typeof entry.supportsParallelToolCalls === 'boolean'
        ? entry.supportsParallelToolCalls
          ? 'true'
          : 'false'
        : 'default',
  };
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseArgsText(raw: string): string[] {
  const args: string[] = [];
  const regex = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match[1] !== undefined) {
      args.push(match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    } else if (match[2] !== undefined) {
      args.push(match[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
    } else if (match[3] !== undefined) {
      args.push(match[3]);
    }
  }
  return args;
}

function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

const inputClass =
  'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';

const labelClass = 'block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1';

export const ConfigMcpServersSubTab: React.FC<ConfigMcpServersSubTabProps> = ({
  agentId,
  spec,
  nativeContent,
  fileName,
  isReadOnly = false,
  savedRevision = 0,
  onUpdateNativeContent,
  onOpenZeroClawSafeForm,
  onOpenNativeTab,
}) => {
  const parsed = useMemo(
    () => parseAgentMcpFromNative(spec, nativeContent),
    [spec, nativeContent]
  );

  const canWrite = (spec.format === 'json' || spec.format === 'yaml') && !spec.readOnlyInGenericTab && !isReadOnly;

  const [formOpen, setFormOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [draft, setDraft] = useState<ServerDraft>(() => createEmptyDraft(spec));
  const [formError, setFormError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [localDirtyNote, setLocalDirtyNote] = useState(false);

  useEffect(() => {
    setLocalDirtyNote(false);
  }, [savedRevision]);

  const handleOpenAdd = () => {
    setEditingName(null);
    setDraft(createEmptyDraft(spec));
    setFormError(null);
    setFormOpen(true);
  };

  const handleOpenEdit = (entry: AgentMcpServerEntry) => {
    setEditingName(entry.name);
    setDraft(draftFromEntry(spec, entry));
    setFormError(null);
    setFormOpen(true);
  };

  const handleCancelForm = () => {
    setFormOpen(false);
    setEditingName(null);
    setFormError(null);
  };

  const handleOpenClawPatch = (patch: {
    sessionIdleTtlMs?: number | null;
    appsEnabled?: boolean;
    appsSandboxOrigin?: string;
    appsSandboxPort?: number | null;
  }) => {
    try {
      const next = updateOpenClawMcpSettingsInJson(nativeContent, patch);
      setSettingsError(null);
      setLocalDirtyNote(true);
      onUpdateNativeContent(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to update MCP settings.');
    }
  };

  const handlePicoClawToggle = (enabled: boolean) => {
    try {
      const next = updatePicoClawMcpEnabledInJson(nativeContent, enabled);
      setSettingsError(null);
      setLocalDirtyNote(true);
      onUpdateNativeContent(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to update MCP toggle.');
    }
  };

  const handleSaveServer = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setFormError('Server name is required.');
      return;
    }
    if (draft.transport === 'stdio') {
      if (!draft.command.trim()) {
        setFormError('Command is required for stdio transport.');
        return;
      }
    } else {
      const trimmedUrl = draft.url.trim();
      if (!trimmedUrl) {
        setFormError(`URL is required for ${draft.transport} transport.`);
        return;
      }
      if (!/^https?:\/\//i.test(trimmedUrl)) {
        setFormError('URL must start with http:// or https://.');
        return;
      }
    }

    const resolvedAuth =
      draft.transport === 'stdio'
        ? {}
        : resolveMcpAuthInput(draft, { supportsAuthMode: spec.supportsAuthMode });
    if (resolvedAuth.error) {
      setFormError(resolvedAuth.error);
      return;
    }

    const entry: AgentMcpServerEntry = {
      name: trimmedName,
      transport: draft.transport,
      url: draft.transport === 'stdio' ? undefined : draft.url.trim(),
      authorizationHeader: resolvedAuth.authorizationHeader,
      command: draft.transport === 'stdio' ? draft.command.trim() : undefined,
      args: draft.transport === 'stdio' ? parseArgsText(draft.argsText) : [],
      enabled: spec.supportsServerEnabled ? draft.enabled : undefined,
      cwd: spec.supportsCwd && draft.cwd.trim() ? draft.cwd.trim() : undefined,
      connectTimeoutSecs: spec.supportsConnectTimeoutSecs
        ? parseOptionalPositiveInt(draft.connectTimeoutSecs)
        : undefined,
      timeoutSecs: spec.supportsTimeoutSecs
        ? parseOptionalPositiveInt(draft.timeoutSecs)
        : undefined,
      connectionTimeoutMs: spec.supportsConnectRequestTimeouts
        ? parseOptionalPositiveInt(draft.connectionTimeoutMs)
        : undefined,
      requestTimeoutMs: spec.supportsConnectRequestTimeouts
        ? parseOptionalPositiveInt(draft.requestTimeoutMs)
        : undefined,
      auth: spec.supportsAuthMode ? resolvedAuth.auth : undefined,
      toolsInclude: spec.supportsToolsFilter ? parseCommaList(draft.toolsIncludeText) : undefined,
      toolsExclude: spec.supportsToolsFilter ? parseCommaList(draft.toolsExcludeText) : undefined,
      sslVerify:
        spec.supportsSslVerify && draft.sslVerify !== 'default'
          ? draft.sslVerify === 'true'
          : undefined,
      supportsParallelToolCalls:
        spec.supportsParallelToolCalls && draft.supportsParallelToolCalls !== 'default'
          ? draft.supportsParallelToolCalls === 'true'
          : undefined,
    };

    try {
      const next = upsertAgentMcpServer(spec, nativeContent, entry, editingName ?? undefined);
      setFormError(null);
      setFormOpen(false);
      setEditingName(null);
      setLocalDirtyNote(true);
      onUpdateNativeContent(next);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save MCP server entry.');
    }
  };

  const handleDeleteServer = (name: string) => {
    try {
      const next = deleteAgentMcpServer(spec, nativeContent, name);
      setSettingsError(null);
      setLocalDirtyNote(true);
      if (editingName === name) {
        handleCancelForm();
      }
      onUpdateNativeContent(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to remove MCP server entry.');
    }
  };

  const formIdPrefix = `mcp-${agentId}`;

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
      {/* Section Header */}
      <div className="p-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              MCP Servers
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
            {spec.description}
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono">{spec.configPath}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{spec.schemaFile}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {parsed.servers.length} {parsed.servers.length === 1 ? 'server' : 'servers'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canWrite && (
            <button
              type="button"
              onClick={handleOpenAdd}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Server</span>
            </button>
          )}
          {spec.readOnlyInGenericTab && onOpenZeroClawSafeForm && (
            <button
              type="button"
              onClick={onOpenZeroClawSafeForm}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span>Edit [mcp] in Runtime Profile</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          {spec.readOnlyInGenericTab && onOpenNativeTab && (
            <button
              type="button"
              onClick={onOpenNativeTab}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span>Preview & Edit in Native</span>
            </button>
          )}
        </div>
      </div>

      {/* Parse Error State */}
      {parsed.parseError && (
        <div className="p-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-amber-50/70 dark:bg-amber-950/20">
          <div className="flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <p className="font-semibold">Unable to parse {fileName}</p>
              <p className="font-mono text-[11px] break-all">{parsed.parseError}</p>
            </div>
          </div>
          {onOpenNativeTab && (
            <button
              type="button"
              onClick={onOpenNativeTab}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-amber-400/60 text-amber-900 dark:text-amber-100 hover:bg-amber-100/70 dark:hover:bg-amber-900/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Open Native Editor</span>
            </button>
          )}
        </div>
      )}

      {/* Save Reminder / Settings Error */}
      {!parsed.parseError && (settingsError || (canWrite && localDirtyNote)) && (
        <div className="px-6 py-3 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between gap-4 text-xs">
          {settingsError ? (
            <span className="text-rose-700 dark:text-rose-300 font-medium">{settingsError}</span>
          ) : (
            <span className="text-slate-600 dark:text-slate-300">
              MCP edits are staged in <span className="font-mono">{fileName}</span>. Click{' '}
              <span className="font-semibold">Save File</span> or{' '}
              <span className="font-semibold">Save & Apply to Agent</span> above to persist changes.
            </span>
          )}
        </div>
      )}

      {/* Top-Level Schema Settings */}
      {!parsed.parseError && (
        <div className="p-6 space-y-5">
          <div className="flex items-baseline justify-between gap-4">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              General MCP Settings
            </h4>
            {spec.readOnlyInGenericTab && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Read-only summary · saved through ZeroClaw preview workflow
              </span>
            )}
          </div>

          {agentId === 'openclaw' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label htmlFor={`${formIdPrefix}-idle-ttl`} className={labelClass}>
                  Session Idle TTL (ms)
                </label>
                <input
                  id={`${formIdPrefix}-idle-ttl`}
                  type="number"
                  min={0}
                  step={1000}
                  disabled={!canWrite}
                  value={parsed.sessionIdleTtlMs ?? ''}
                  placeholder="Default"
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    handleOpenClawPatch({
                      sessionIdleTtlMs: val === '' ? null : Number(val),
                    });
                  }}
                  className={`${inputClass} tabular-nums disabled:opacity-60`}
                />
              </div>

              <div className="flex flex-col justify-end pb-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canWrite}
                    checked={Boolean(parsed.appsEnabled)}
                    onChange={(e) => handleOpenClawPatch({ appsEnabled: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Enable MCP Apps UI</span>
                </label>
              </div>

              <div>
                <label htmlFor={`${formIdPrefix}-sandbox-port`} className={labelClass}>
                  Apps Sandbox Port
                </label>
                <input
                  id={`${formIdPrefix}-sandbox-port`}
                  type="number"
                  min={1}
                  max={65535}
                  disabled={!canWrite}
                  value={parsed.appsSandboxPort ?? ''}
                  placeholder="Default"
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    handleOpenClawPatch({
                      appsSandboxPort: val === '' ? null : Number(val),
                    });
                  }}
                  className={`${inputClass} tabular-nums disabled:opacity-60`}
                />
              </div>

              <div>
                <label htmlFor={`${formIdPrefix}-sandbox-origin`} className={labelClass}>
                  Apps Sandbox Origin
                </label>
                <input
                  id={`${formIdPrefix}-sandbox-origin`}
                  type="url"
                  disabled={!canWrite}
                  value={parsed.appsSandboxOrigin ?? ''}
                  placeholder="https://sandbox.example.local"
                  onChange={(e) => handleOpenClawPatch({ appsSandboxOrigin: e.target.value })}
                  className={`${inputClass} disabled:opacity-60`}
                />
              </div>
            </div>
          )}

          {agentId === 'picoclaw' && (
            <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canWrite}
                checked={Boolean(parsed.enabled)}
                onChange={(e) => handlePicoClawToggle(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Enable MCP Tools (<span className="font-mono">tools.mcp.enabled</span>)</span>
            </label>
          )}

          {agentId === 'zeroclaw' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs">
              <div className="space-y-1">
                <p className="text-slate-500 dark:text-slate-400">
                  MCP Enabled (<span className="font-mono">mcp.enabled</span>)
                </p>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {parsed.enabled ? 'Enabled' : 'Disabled'}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-slate-500 dark:text-slate-400">
                  Deferred Loading (<span className="font-mono">mcp.deferred_loading</span>)
                </p>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {parsed.deferredLoading ? 'Enabled' : 'Disabled'}
                </p>
              </div>
            </div>
          )}

          {agentId === 'hermes-agent' && (
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-3xl">
              Hermes configures MCP servers directly under <span className="font-mono">mcp_servers</span> with per-server <span className="font-mono">enabled</span> flags, timeouts in seconds, optional <span className="font-mono">auth: oauth</span>, and <span className="font-mono">tools.include</span> / <span className="font-mono">tools.exclude</span> filters. After saving, run <span className="font-mono">/reload-mcp</span> in Hermes or restart the gateway.
            </p>
          )}
        </div>
      )}

      {/* Inline Add / Edit Server Form (JSON writable agents only) */}
      {canWrite && formOpen && !parsed.parseError && (
        <form onSubmit={handleSaveServer} className="p-6 bg-slate-50/70 dark:bg-slate-950/50 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {editingName ? `Edit Server: ${editingName}` : 'Add MCP Server'}
            </h4>
            <button
              type="button"
              onClick={handleCancelForm}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="Close server form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {formError && (
            <div className="text-xs text-rose-700 dark:text-rose-300 font-medium">{formError}</div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label htmlFor={`${formIdPrefix}-name`} className={labelClass}>
                Server Name
              </label>
              <input
                id={`${formIdPrefix}-name`}
                type="text"
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="filesystem"
                className={`${inputClass} font-mono`}
              />
            </div>

            <div>
              <label htmlFor={`${formIdPrefix}-transport`} className={labelClass}>
                Transport
              </label>
              <select
                id={`${formIdPrefix}-transport`}
                value={draft.transport}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, transport: e.target.value as McpTransportOption }))
                }
                className={inputClass}
              >
                {spec.transports.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            {spec.supportsServerEnabled && (
              <div className="flex flex-col justify-end pb-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Server Enabled</span>
                </label>
              </div>
            )}

            {draft.transport === 'stdio' ? (
              <>
                <div>
                  <label htmlFor={`${formIdPrefix}-command`} className={labelClass}>
                    Command
                  </label>
                  <input
                    id={`${formIdPrefix}-command`}
                    type="text"
                    value={draft.command}
                    onChange={(e) => setDraft((d) => ({ ...d, command: e.target.value }))}
                    placeholder="npx"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor={`${formIdPrefix}-args`} className={labelClass}>
                    Arguments (space-separated, quote paths with spaces)
                  </label>
                  <input
                    id={`${formIdPrefix}-args`}
                    type="text"
                    value={draft.argsText}
                    onChange={(e) => setDraft((d) => ({ ...d, argsText: e.target.value }))}
                    placeholder="-y @modelcontextprotocol/server-filesystem /data"
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="md:col-span-2">
                  <label htmlFor={`${formIdPrefix}-url`} className={labelClass}>
                    Endpoint URL
                  </label>
                  <input
                    id={`${formIdPrefix}-url`}
                    type="url"
                    value={draft.url}
                    onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
                    placeholder="http://localhost:8080/mcp"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label htmlFor={`${formIdPrefix}-auth-mode`} className={labelClass}>
                    Auth Mode
                  </label>
                  <select
                    id={`${formIdPrefix}-auth-mode`}
                    value={draft.authMode}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, authMode: e.target.value as McpAuthMode }))
                    }
                    className={inputClass}
                  >
                    <option value="none">None</option>
                    {spec.supportsAuthMode && <option value="oauth">OAuth (auth: oauth)</option>}
                    <option value="bearer">Bearer token (headers.Authorization)</option>
                    <option value="header">Custom Authorization header</option>
                    {spec.supportsAuthMode && draft.authMode === 'custom' && (
                      <option value="custom">Custom auth mode</option>
                    )}
                  </select>
                </div>
                {draft.authMode === 'oauth' && spec.supportsAuthMode && (
                  <div className="md:col-span-2 flex items-end pb-1">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Writes <span className="font-mono">auth: oauth</span> on this server entry.
                      {editingName && parsed.servers.find((s) => s.name === editingName)?.hasAuthHeader
                        ? ' Existing Authorization header is kept unless edited in the Native tab.'
                        : ''}
                    </p>
                  </div>
                )}
                {draft.authMode === 'custom' && spec.supportsAuthMode && (
                  <div className="md:col-span-2">
                    <label htmlFor={`${formIdPrefix}-custom-auth`} className={labelClass}>
                      Custom Auth Value (<span className="font-mono">auth</span>)
                    </label>
                    <input
                      id={`${formIdPrefix}-custom-auth`}
                      type="text"
                      value={draft.customAuth}
                      onChange={(e) => setDraft((d) => ({ ...d, customAuth: e.target.value }))}
                      placeholder="oauth"
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
                {draft.authMode === 'bearer' && (
                  <>
                    <div>
                      <label htmlFor={`${formIdPrefix}-bearer-source`} className={labelClass}>
                        Token Source
                      </label>
                      <select
                        id={`${formIdPrefix}-bearer-source`}
                        value={draft.bearerSource}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            bearerSource: e.target.value as McpBearerSource,
                          }))
                        }
                        className={inputClass}
                      >
                        <option value="env">Environment variable (recommended)</option>
                        <option value="token">Enter token directly</option>
                      </select>
                    </div>
                    <div>
                      {draft.bearerSource === 'env' ? (
                        <>
                          <label htmlFor={`${formIdPrefix}-bearer-env`} className={labelClass}>
                            Environment Variable Name
                          </label>
                          <input
                            id={`${formIdPrefix}-bearer-env`}
                            type="text"
                            autoComplete="off"
                            value={draft.bearerEnvVar}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, bearerEnvVar: e.target.value }))
                            }
                            placeholder={
                              editingName && parsed.servers.find((s) => s.name === editingName)?.hasAuthHeader
                                ? 'Configured (hidden) — leave blank to keep'
                                : 'EVEROS_API_KEY'
                            }
                            className={`${inputClass} font-mono`}
                          />
                        </>
                      ) : (
                        <>
                          <label htmlFor={`${formIdPrefix}-bearer-token`} className={labelClass}>
                            Bearer Token
                          </label>
                          <input
                            id={`${formIdPrefix}-bearer-token`}
                            type="password"
                            autoComplete="off"
                            value={draft.bearerToken}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, bearerToken: e.target.value }))
                            }
                            placeholder={
                              editingName && parsed.servers.find((s) => s.name === editingName)?.hasAuthHeader
                                ? 'Configured (value hidden) — leave blank to keep'
                                : 'Enter bearer token'
                            }
                            className={`${inputClass} font-mono`}
                          />
                        </>
                      )}
                    </div>
                    <div className="md:col-span-2 lg:col-span-3 -mt-2">
                      {draft.bearerSource === 'env' ? (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Writes{' '}
                          <span className="font-mono">
                            {`headers.Authorization: "Bearer \${${normalizeEnvVarName(draft.bearerEnvVar) || 'EVEROS_API_KEY'}}"`}
                          </span>
                          . Define that variable in the agent&apos;s <span className="font-mono">.env</span> file.
                        </p>
                      ) : (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          Prefixes <span className="font-mono">Bearer </span> automatically and writes <span className="font-mono">headers.Authorization</span>. Prefer an environment variable so raw keys are not stored in <span className="font-mono">{fileName}</span>.
                        </p>
                      )}
                    </div>
                  </>
                )}
                {draft.authMode === 'header' && (
                  <div className="md:col-span-2">
                    <label htmlFor={`${formIdPrefix}-auth-header`} className={labelClass}>
                      Authorization Header (<span className="font-mono">headers.Authorization</span>)
                    </label>
                    <input
                      id={`${formIdPrefix}-auth-header`}
                      type="password"
                      autoComplete="off"
                      value={draft.authorizationHeader}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, authorizationHeader: e.target.value }))
                      }
                      placeholder={
                        editingName && parsed.servers.find((s) => s.name === editingName)?.hasAuthHeader
                          ? 'Configured (value hidden) — leave blank to keep'
                          : 'Bearer ${EVEROS_API_KEY} or Basic ...'
                      }
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
              </>
            )}

            {spec.supportsCwd && (
              <div>
                <label htmlFor={`${formIdPrefix}-cwd`} className={labelClass}>
                  Working Directory (optional)
                </label>
                <input
                  id={`${formIdPrefix}-cwd`}
                  type="text"
                  value={draft.cwd}
                  onChange={(e) => setDraft((d) => ({ ...d, cwd: e.target.value }))}
                  placeholder="/workspace"
                  className={`${inputClass} font-mono`}
                />
              </div>
            )}

            {spec.supportsConnectRequestTimeouts && (
              <>
                <div>
                  <label htmlFor={`${formIdPrefix}-conn-timeout`} className={labelClass}>
                    Connect Timeout (ms)
                  </label>
                  <input
                    id={`${formIdPrefix}-conn-timeout`}
                    type="number"
                    min={1}
                    value={draft.connectionTimeoutMs}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, connectionTimeoutMs: e.target.value }))
                    }
                    placeholder="Default"
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor={`${formIdPrefix}-req-timeout`} className={labelClass}>
                    Request Timeout (ms)
                  </label>
                  <input
                    id={`${formIdPrefix}-req-timeout`}
                    type="number"
                    min={1}
                    value={draft.requestTimeoutMs}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, requestTimeoutMs: e.target.value }))
                    }
                    placeholder="Default"
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              </>
            )}

            {spec.supportsConnectTimeoutSecs && (
              <div>
                <label htmlFor={`${formIdPrefix}-connect-timeout-s`} className={labelClass}>
                  Connect Timeout (s)
                </label>
                <input
                  id={`${formIdPrefix}-connect-timeout-s`}
                  type="number"
                  min={1}
                  value={draft.connectTimeoutSecs}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, connectTimeoutSecs: e.target.value }))
                  }
                  placeholder="60"
                  className={`${inputClass} tabular-nums`}
                />
              </div>
            )}

            {spec.supportsTimeoutSecs && (
              <div>
                <label htmlFor={`${formIdPrefix}-timeout-s`} className={labelClass}>
                  Tool Timeout (s)
                </label>
                <input
                  id={`${formIdPrefix}-timeout-s`}
                  type="number"
                  min={1}
                  value={draft.timeoutSecs}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, timeoutSecs: e.target.value }))
                  }
                  placeholder="120"
                  className={`${inputClass} tabular-nums`}
                />
              </div>
            )}



            {spec.supportsToolsFilter && (
              <>
                <div className="md:col-span-2 lg:col-span-1">
                  <label htmlFor={`${formIdPrefix}-tools-include`} className={labelClass}>
                    Include Tools (comma-separated)
                  </label>
                  <input
                    id={`${formIdPrefix}-tools-include`}
                    type="text"
                    value={draft.toolsIncludeText}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, toolsIncludeText: e.target.value }))
                    }
                    placeholder="list_issues, search_code"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor={`${formIdPrefix}-tools-exclude`} className={labelClass}>
                    Exclude Tools (comma-separated)
                  </label>
                  <input
                    id={`${formIdPrefix}-tools-exclude`}
                    type="text"
                    value={draft.toolsExcludeText}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, toolsExcludeText: e.target.value }))
                    }
                    placeholder="delete_repo"
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </>
            )}

            {spec.supportsSslVerify && (
              <div>
                <label htmlFor={`${formIdPrefix}-ssl-verify`} className={labelClass}>
                  SSL Verification
                </label>
                <select
                  id={`${formIdPrefix}-ssl-verify`}
                  value={draft.sslVerify}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      sslVerify: e.target.value as 'default' | 'true' | 'false',
                    }))
                  }
                  className={inputClass}
                >
                  <option value="default">Schema default</option>
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </div>
            )}

            {spec.supportsParallelToolCalls && (
              <div>
                <label htmlFor={`${formIdPrefix}-parallel`} className={labelClass}>
                  Parallel Tool Calls
                </label>
                <select
                  id={`${formIdPrefix}-parallel`}
                  value={draft.supportsParallelToolCalls}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      supportsParallelToolCalls: e.target.value as 'default' | 'true' | 'false',
                    }))
                  }
                  className={inputClass}
                >
                  <option value="default">Schema default</option>
                  <option value="true">Supported</option>
                  <option value="false">Sequential only</option>
                </select>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Existing secret <span className="font-mono">env</span> and{' '}
            <span className="font-mono">headers</span> maps on this server are preserved without displaying their values.
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleCancelForm}
              className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {editingName ? 'Update Server' : 'Add Server'}
            </button>
          </div>
        </form>
      )}

      {/* Configured Servers List */}
      {!parsed.parseError && (
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          <div className="px-6 py-4 flex items-center justify-between gap-4">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Configured Servers
            </h4>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              {spec.serversPath}
            </span>
          </div>

          {parsed.servers.length === 0 ? (
            <div className="px-6 py-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No MCP servers configured
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {canWrite
                  ? `Add an entry to ${spec.serversPath} using the Add Server button above.`
                  : `Add [[mcp.servers]] entries in the Native preview editor when ready.`}
              </p>
            </div>
          ) : (
            parsed.servers.map((server) => {
              const endpoint =
                server.transport === 'stdio'
                  ? [server.command, ...server.args].filter(Boolean).join(' ')
                  : server.url || '';

              const details: string[] = [server.transport];
              if (spec.supportsServerEnabled) {
                details.push(server.enabled === false ? 'disabled' : 'enabled');
              }
              if (typeof server.toolTimeoutSecs === 'number') {
                details.push(`timeout ${server.toolTimeoutSecs}s`);
              }
              if (typeof server.connectTimeoutSecs === 'number') {
                details.push(`connect ${server.connectTimeoutSecs}s`);
              }
              if (typeof server.timeoutSecs === 'number') {
                details.push(`timeout ${server.timeoutSecs}s`);
              }
              if (server.auth) {
                details.push(`auth ${server.auth}`);
              }
              if (server.toolsInclude && server.toolsInclude.length > 0) {
                details.push(`include ${server.toolsInclude.length}`);
              }
              if (server.toolsExclude && server.toolsExclude.length > 0) {
                details.push(`exclude ${server.toolsExclude.length}`);
              }
              if (typeof server.connectionTimeoutMs === 'number') {
                details.push(`connect ${server.connectionTimeoutMs}ms`);
              }
              if (typeof server.requestTimeoutMs === 'number') {
                details.push(`request ${server.requestTimeoutMs}ms`);
              }
              if (server.cwd) {
                details.push(`cwd ${server.cwd}`);
              }
              if (typeof server.sslVerify === 'boolean') {
                details.push(server.sslVerify ? 'ssl verify on' : 'ssl verify off');
              }
              if (typeof server.supportsParallelToolCalls === 'boolean') {
                details.push(server.supportsParallelToolCalls ? 'parallel calls' : 'sequential calls');
              }
              if (server.source) {
                details.push(server.source);
              }

              return (
                <div
                  key={`${server.source || 'mcp'}-${server.name}`}
                  className="px-6 py-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold font-mono text-slate-900 dark:text-slate-100">
                        {server.name}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {details.join(' · ')}
                      </span>
                    </div>

                    {endpoint && (
                      <p className="text-xs font-mono text-slate-600 dark:text-slate-300 break-all">
                        {endpoint}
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

                  {canWrite && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(server)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteServer(server.name)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-rose-300/80 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

export default ConfigMcpServersSubTab;
