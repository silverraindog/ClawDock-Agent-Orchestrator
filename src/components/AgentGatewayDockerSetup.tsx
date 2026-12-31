import React, { useEffect, useMemo, useState } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import { apiFetch } from '../utils/api/core';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Container,
  Copy,
  Database,
  ExternalLink,
  FileCode2,
  FolderGit2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { ContainerHealthDot, getHealthBadgeClasses } from './ContainerHealthDot';
import {
  AGENTGATEWAY_DEFAULT_SETTINGS,
  AGENTGATEWAY_IMAGES,
  AgentGatewayConfigMode,
  AgentGatewaySettings,
  buildAgentGatewayComposeService,
  buildAgentGatewayDockerRunCommand,
  buildDefaultAgentGatewayYaml,
  getAgentGatewayAdminUiUrl,
  normalizeAgentGatewaySettings,
} from '../utils/agentGatewayTemplates';

interface AgentGatewayRuntime {
  dockerAvailable: boolean;
  status: string;
  containerId: string;
  containerName: string;
  detail: string;
  logs: string[];
}

interface AgentGatewayStatusResponse {
  success: boolean;
  settings: AgentGatewaySettings;
  configYaml: string;
  configPath: string;
  dataDir: string;
  configExists: boolean;
  dataDirExists: boolean;
  composeSynced: boolean;
  composeSnippet?: string;
  dockerRunCommand: string;
  adminUiUrl: string;
  runtime: AgentGatewayRuntime;
  simulated?: boolean;
  dryRun?: boolean;
  execLogs?: string[];
  message?: string;
  error?: string;
  remediation?: string[];
}

interface ProbeResult {
  reachable: boolean;
  status: number;
  latencyMs: number;
  url: string;
}

interface AgentGatewayDockerSetupProps {
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, message: string) => void;
}

const MODE_OPTIONS: Array<{
  id: AgentGatewayConfigMode;
  title: string;
  subtitle: string;
  defaultPort: number;
}> = [
  {
    id: 'gateways',
    title: 'Standalone Gateway & UI',
    subtitle: 'Docs quickstart (gateways + sqlite:///data/data.db + /ui on port 4000)',
    defaultPort: 4000,
  },
  {
    id: 'binds',
    title: 'Listener Binds & CORS',
    subtitle: 'MCP listener on 3000 with Mcp-Session-Id CORS & ADMIN_ADDR 15000',
    defaultPort: 3000,
  },
  {
    id: 'clawdock-mcp',
    title: 'ClawDock Agent Bridge',
    subtitle: 'Routes /hermes & /openclaw paths alongside SQLite & Admin UI',
    defaultPort: 4000,
  },
];

function serializeComposePreview(settings: AgentGatewaySettings): string {
  const svc = buildAgentGatewayComposeService(settings);
  const lines = [
    'services:',
    '  agentgateway:',
    `    image: ${svc.image}`,
    `    container_name: ${svc.container_name}`,
    `    restart: ${svc.restart}`,
    '    command:',
    ...((svc.command as string[]) || []).map((c) => `      - "${c}"`),
    '    ports:',
    ...((svc.ports as string[]) || []).map((p) => `      - "${p}"`),
    '    volumes:',
    ...((svc.volumes as string[]) || []).map((v) => `      - "${v}"`),
  ];
  if (svc.user) {
    lines.push(`    user: "${svc.user}"`);
  }
  if (Array.isArray(svc.environment) && svc.environment.length > 0) {
    lines.push('    environment:');
    svc.environment.forEach((e: string) => lines.push(`      - "${e}"`));
  }
  if (Array.isArray(svc.networks) && svc.networks.length > 0) {
    lines.push('    networks:');
    svc.networks.forEach((n: string) => lines.push(`      - ${n}`));
  }
  return lines.join('\n');
}

export const AgentGatewayDockerSetup: React.FC<AgentGatewayDockerSetupProps> = ({ onAddToast }) => {
  const [settings, setSettings] = useState<AgentGatewaySettings>(AGENTGATEWAY_DEFAULT_SETTINGS);
  const [configYaml, setConfigYaml] = useState<string>(() =>
    buildDefaultAgentGatewayYaml(AGENTGATEWAY_DEFAULT_SETTINGS)
  );
  const [yamlDirty, setYamlDirty] = useState(false);

  const [configPath, setConfigPath] = useState('./data/agentgateway/config.yaml');
  const [dataDir, setDataDir] = useState('./data/agentgateway/data');
  const [configExists, setConfigExists] = useState(false);
  const [dataDirExists, setDataDirExists] = useState(false);
  const [composeSynced, setComposeSynced] = useState(false);

  const [runtime, setRuntime] = useState<AgentGatewayRuntime>({
    dockerAvailable: false,
    status: 'stopped',
    containerId: '',
    containerName: AGENTGATEWAY_DEFAULT_SETTINGS.containerName,
    detail: 'Checking AgentGateway runtime...',
    logs: [],
  });
  const [execLogs, setExecLogs] = useState<string[]>([]);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [syncingCompose, setSyncingCompose] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<'docker' | 'compose' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const applyServerPayload = (payload: AgentGatewayStatusResponse, preserveYamlDraft = false) => {
    const normalized = normalizeAgentGatewaySettings(payload.settings);
    setSettings(normalized);
    if (!preserveYamlDraft && typeof payload.configYaml === 'string') {
      setConfigYaml(payload.configYaml);
      setYamlDirty(false);
    }
    if (payload.configPath) setConfigPath(payload.configPath);
    if (payload.dataDir) setDataDir(payload.dataDir);
    setConfigExists(Boolean(payload.configExists));
    setDataDirExists(Boolean(payload.dataDirExists));
    setComposeSynced(Boolean(payload.composeSynced));
    if (payload.runtime) {
      setRuntime(payload.runtime);
    }
    if (Array.isArray(payload.execLogs) && payload.execLogs.length > 0) {
      setExecLogs(payload.execLogs);
    }
  };

  const fetchStatus = async (silent = false) => {
    if (!silent) setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/agentgateway/status', { cache: 'no-store' });
      const data = (await res.json()) as AgentGatewayStatusResponse;
      if (!res.ok || !data.success) {
        throw new Error(data.error || `HTTP ${res.status} loading AgentGateway state`);
      }
      applyServerPayload(data, yamlDirty);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load AgentGateway Docker state.');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus(false);
  }, []);

  const dockerRunCommand = useMemo(() => buildAgentGatewayDockerRunCommand(settings), [settings]);
  const composePreview = useMemo(() => serializeComposePreview(settings), [settings]);
  const adminUiUrl = useMemo(
    () =>
      getAgentGatewayAdminUiUrl(
        settings,
        typeof window !== 'undefined' && window.location?.hostname ? window.location.hostname : 'localhost'
      ),
    [settings]
  );

  const yamlStats = useMemo(() => {
    const lines = configYaml ? configYaml.split(/\r?\n/).length : 0;
    const bytes = new TextEncoder().encode(configYaml).length;
    return { lines, bytes };
  }, [configYaml]);

  const handleModeChange = (mode: AgentGatewayConfigMode) => {
    const option = MODE_OPTIONS.find((m) => m.id === mode);
    const nextPort =
      mode === 'binds' && settings.gatewayPort === 4000
        ? 3000
        : mode !== 'binds' && settings.gatewayPort === 3000
        ? option?.defaultPort || 4000
        : settings.gatewayPort;

    const nextSettings: AgentGatewaySettings = {
      ...settings,
      configMode: mode,
      gatewayPort: nextPort,
      exposeAdminPort: mode === 'binds' ? true : settings.exposeAdminPort,
    };
    setSettings(nextSettings);
    if (!yamlDirty) {
      setConfigYaml(buildDefaultAgentGatewayYaml(nextSettings));
    }
  };

  const handleToggleSetting = (key: keyof AgentGatewaySettings, value: boolean) => {
    const nextSettings: AgentGatewaySettings = { ...settings, [key]: value };
    setSettings(nextSettings);
    if (!yamlDirty && (key === 'sqliteEnabled' || key === 'exposeAdminPort')) {
      setConfigYaml(buildDefaultAgentGatewayYaml(nextSettings));
    }
  };

  const handleResetYamlPreset = () => {
    const generated = buildDefaultAgentGatewayYaml(settings);
    setConfigYaml(generated);
    setYamlDirty(false);
    setStatusNote(`Reset config.yaml editor to the "${settings.configMode}" preset.`);
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const res = await apiFetch('/api/agentgateway/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, configYaml }),
      });
      const data = (await res.json()) as AgentGatewayStatusResponse;
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Failed to save config.yaml (HTTP ${res.status})`);
      }
      applyServerPayload(data, false);
      const msg = data.message || 'Saved config.yaml and prepared persistent SQLite data directory.';
      setStatusNote(msg);
      onAddToast?.('success', 'AgentGateway Config Saved', msg);
    } catch (err: any) {
      const msg = err?.message || 'Failed to save AgentGateway configuration.';
      setErrorMsg(msg);
      onAddToast?.('error', 'Save Failed', msg);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleComposeSync = async () => {
    setSyncingCompose(true);
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const res = await apiFetch('/api/agentgateway/compose-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, configYaml }),
      });
      const data = (await res.json()) as AgentGatewayStatusResponse;
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Compose sync failed (HTTP ${res.status})`);
      }
      applyServerPayload(data, false);
      const msg = data.message || 'Synced agentgateway service into docker-compose.yml.';
      setStatusNote(msg);
      onAddToast?.('success', 'Compose Synced', msg);
    } catch (err: any) {
      const msg = err?.message || 'Unable to sync docker-compose.yml.';
      setErrorMsg(msg);
      onAddToast?.('error', 'Compose Sync Failed', msg);
    } finally {
      setSyncingCompose(false);
    }
  };

  const [remediationSteps, setRemediationSteps] = useState<string[]>([]);
  const [lastBlockedAction, setLastBlockedAction] = useState<'start' | 'stop' | 'restart' | 'remove' | null>(null);

  const handleContainerAction = async (
    action: 'start' | 'stop' | 'restart' | 'remove',
    options?: { dryRun?: boolean }
  ) => {
    setRunningAction(action);
    setErrorMsg(null);
    setRemediationSteps([]);
    setLastBlockedAction(null);
    setStatusNote(null);
    try {
      const res = await apiFetch(`/api/agentgateway/container/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, configYaml, dryRun: Boolean(options?.dryRun) }),
      });
      const data = (await res.json()) as AgentGatewayStatusResponse;
      if (!res.ok || !data.success) {
        if (Array.isArray(data.remediation) && data.remediation.length > 0) {
          setRemediationSteps(data.remediation);
        }
        if (res.status === 503) {
          setLastBlockedAction(action);
        }
        throw new Error(data.error || `Container ${action} failed (HTTP ${res.status})`);
      }
      applyServerPayload(data, false);
      const msg = data.message || `AgentGateway container ${action} completed.`;
      setStatusNote(msg);
      onAddToast?.(options?.dryRun ? 'info' : 'success', `Container ${action}`, msg);
    } catch (err: any) {
      const msg = err?.message || `Container ${action} failed.`;
      setErrorMsg(msg);
      onAddToast?.('error', `Container ${action} Error`, msg);
    } finally {
      setRunningAction(null);
    }
  };

  const handleProbeUi = async () => {
    setProbing(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/agentgateway/probe', { cache: 'no-store' });
      const data = (await res.json()) as ProbeResult;
      setProbeResult(data);
      if (data.reachable) {
        onAddToast?.('success', 'Admin UI Reachable', `Responded HTTP ${data.status} in ${data.latencyMs} ms.`);
      } else {
        onAddToast?.('info', 'Admin UI Unreachable', `No response at ${data.url} (${data.latencyMs} ms). Start the container first.`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to probe AgentGateway UI.');
    } finally {
      setProbing(false);
    }
  };

  const handleCopy = async (target: 'docker' | 'compose', text: string) => {
    try {
      const ok = await copyTextToClipboard(text);
      if (!ok) throw new Error('Clipboard unavailable');
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget(null), 1800);
      onAddToast?.(
        'info',
        'Copied to Clipboard',
        target === 'docker' ? 'Copied docker run command.' : 'Copied docker-compose service YAML.'
      );
    } catch {
      onAddToast?.('error', 'Copy Failed', 'Clipboard permission unavailable in this browser context.');
    }
  };

  const isBusy = loading || savingConfig || syncingCompose || Boolean(runningAction);
  const combinedLogs = execLogs.length > 0 ? execLogs : runtime.logs;

  return (
    <div className="space-y-6" data-testid="agentgateway-docker-setup">
      {/* Top Runtime & Quick Action Bar */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center justify-center shrink-0">
                <Container className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">
                AgentGateway Standalone Docker
              </h2>
              <span
                className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md border text-[11px] font-mono ${getHealthBadgeClasses(
                  runtime.status,
                  Boolean(runningAction)
                )}`}
                data-testid="agentgateway-runtime-status"
              >
                <ContainerHealthDot
                  status={runtime.status}
                  size="xs"
                  transitioning={Boolean(runningAction)}
                />
                <span className="uppercase">{runtime.status}</span>
                {runtime.containerId ? (
                  <span className="opacity-75 tabular-nums">({runtime.containerId.slice(0, 12)})</span>
                ) : null}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
              Provision standalone AgentGateway using the official Docker mount layout:{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">/config.yaml</code>, persistent SQLite volume{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">/data</code>, user permission mapping, and Admin UI at{' '}
              <a
                href={adminUiUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-700 dark:text-indigo-300 hover:text-indigo-800 dark:hover:text-indigo-200 underline underline-offset-2 inline-flex items-center gap-1 font-mono"
              >
                <span>{adminUiUrl}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              .
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => fetchStatus(false)}
              disabled={isBusy}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleProbeUi}
              disabled={probing}
              data-testid="agentgateway-probe-btn"
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              <Activity className={`w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 ${probing ? 'animate-pulse' : ''}`} />
              <span>{probing ? 'Probing...' : 'Probe /ui'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleContainerAction(runtime.status === 'running' ? 'restart' : 'start')}
              disabled={isBusy}
              data-testid="agentgateway-start-btn"
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
            >
              <Play className="w-3.5 h-3.5" />
              <span>
                {runningAction === 'start' || runningAction === 'restart'
                  ? 'Deploying...'
                  : runtime.status === 'running'
                  ? 'Restart Container'
                  : 'Start Container'}
              </span>
            </button>

            {runtime.status === 'running' && (
              <button
                type="button"
                onClick={() => handleContainerAction('stop')}
                disabled={isBusy}
                data-testid="agentgateway-stop-btn"
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-amber-700 dark:text-amber-300 text-xs font-semibold border border-amber-500/35 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Stop</span>
              </button>
            )}

            {runtime.status !== 'not_installed' && (
              <button
                type="button"
                onClick={() => handleContainerAction('remove')}
                disabled={isBusy}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-500/30 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                title="Remove Docker container"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
        </div>

        {/* Workspace & Mount Readiness Metadata */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>Config Mount (/config.yaml)</span>
              <span className={configExists ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-300 font-semibold'}>
                {configExists ? 'Ready' : 'Pending Save'}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate" title={configPath}>
              {configPath}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>SQLite Data Dir (/data)</span>
              <span className={dataDirExists ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-300 font-semibold'}>
                {dataDirExists ? 'Exists' : 'Will Create'}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate" title={dataDir}>
              {dataDir}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>docker-compose.yml</span>
              <span className={composeSynced ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-slate-600 dark:text-slate-400 font-semibold'}>
                {composeSynced ? 'Synced' : 'Not Synced'}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">
              services.agentgateway
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>Admin UI Probe</span>
              <span
                className={
                  probeResult
                    ? probeResult.reachable
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums'
                      : 'text-amber-700 dark:text-amber-300 font-semibold tabular-nums'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                {probeResult
                  ? probeResult.reachable
                    ? `HTTP ${probeResult.status} · ${probeResult.latencyMs}ms`
                    : `Unreachable (${probeResult.latencyMs}ms)`
                  : runtime.dockerAvailable
                  ? 'Docker Ready'
                  : 'Sandbox Mode'}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate" title={runtime.detail}>
              {runtime.detail}
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-500/35 text-rose-800 dark:text-rose-200 text-xs space-y-2"
        >
          <div className="flex items-center justify-between gap-2.5 flex-wrap">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            {lastBlockedAction && (
              <button
                type="button"
                onClick={() => void handleContainerAction(lastBlockedAction, { dryRun: true })}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-[11px] font-semibold cursor-pointer"
              >
                Preview {lastBlockedAction} (Dry-Run)
              </button>
            )}
          </div>
          {remediationSteps.length > 0 && (
            <ul className="list-disc pl-6 space-y-0.5 text-[11px] text-rose-700 dark:text-rose-300">
              {remediationSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {statusNote && !errorMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/25 border border-emerald-500/35 text-emerald-800 dark:text-emerald-200 text-xs flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{statusNote}</span>
        </div>
      )}

      {/* Configuration Mode & Docker Runtime Parameters */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>1. Preset Topology &amp; Container Settings</span>
            </h3>
            <span className="text-[11px] text-slate-600 dark:text-slate-400">
              Select the standalone Quickstart, Listeners/CORS, or ClawDock MCP Bridge pattern
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="AgentGateway configuration mode">
            {MODE_OPTIONS.map((opt) => {
              const active = settings.configMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleModeChange(opt.id)}
                  data-testid={`agentgateway-mode-${opt.id}`}
                  aria-pressed={active}
                  className={`text-left p-4 rounded-xl border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                    active
                      ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-500 text-slate-900 dark:text-white'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{opt.title}</span>
                    <span className="text-[11px] font-mono text-indigo-700 dark:text-indigo-300 tabular-nums">
                      :{opt.defaultPort}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">{opt.subtitle}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Inputs Row */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="ag-image-select" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Docker Image Registry
            </label>
            <select
              id="ag-image-select"
              value={settings.image}
              onChange={(e) => setSettings({ ...settings, image: e.target.value })}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              {AGENTGATEWAY_IMAGES.map((img) => (
                <option key={img.id} value={img.id}>
                  {img.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ag-container-name" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Container Name
            </label>
            <input
              id="ag-container-name"
              type="text"
              value={settings.containerName}
              onChange={(e) => setSettings({ ...settings, containerName: e.target.value })}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
              placeholder="agentgateway"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ag-gateway-port" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Gateway / Listener Port
            </label>
            <input
              id="ag-gateway-port"
              type="number"
              min={1024}
              max={65535}
              value={settings.gatewayPort}
              onChange={(e) => setSettings({ ...settings, gatewayPort: Number(e.target.value) })}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ag-admin-port" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Admin UI Port (<code className="font-mono text-indigo-700 dark:text-indigo-300">ADMIN_ADDR</code>)
            </label>
            <input
              id="ag-admin-port"
              type="number"
              min={1024}
              max={65535}
              value={settings.adminPort}
              onChange={(e) => setSettings({ ...settings, adminPort: Number(e.target.value) })}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        {/* Docker Flag Checkboxes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2">
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer hover:border-slate-300 dark:hover:border-slate-700">
            <input
              type="checkbox"
              checked={settings.sqliteEnabled}
              onChange={(e) => handleToggleSetting('sqliteEnabled', e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>SQLite /data</span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">Persist state in data.db</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer hover:border-slate-300 dark:hover:border-slate-700">
            <input
              type="checkbox"
              checked={settings.useCurrentUser}
              onChange={(e) => handleToggleSetting('useCurrentUser', e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">Host UID:GID</div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">--user &quot;$(id -u):$(id -g)&quot;</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer hover:border-slate-300 dark:hover:border-slate-700">
            <input
              type="checkbox"
              checked={settings.readOnlyConfig}
              onChange={(e) => handleToggleSetting('readOnlyConfig', e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">Mount :ro</div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">Read-only /config.yaml</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer hover:border-slate-300 dark:hover:border-slate-700">
            <input
              type="checkbox"
              checked={settings.exposeAdminPort}
              onChange={(e) => handleToggleSetting('exposeAdminPort', e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">Localhost Admin</div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">127.0.0.1:{settings.adminPort}</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer hover:border-slate-300 dark:hover:border-slate-700">
            <input
              type="checkbox"
              checked={settings.joinClawNetwork}
              onChange={(e) => handleToggleSetting('joinClawNetwork', e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-white dark:bg-slate-900 text-indigo-500 focus:ring-indigo-500"
            />
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">claw-network</div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">Reach ClawDock agents</div>
            </div>
          </label>
        </div>
      </div>

      {/* Config YAML Editor & Generated Docker / Compose Commands */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: config.yaml Editor */}
        <div className="lg:col-span-6 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="space-y-0.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>2. AgentGateway config.yaml</span>
              </h3>
              <div className="text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                {yamlStats.lines} lines · {yamlStats.bytes} bytes
                {yamlDirty ? ' · Unsaved edits' : ''}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleResetYamlPreset}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset to Preset</span>
              </button>

              <button
                type="button"
                onClick={handleSaveConfig}
                disabled={isBusy}
                data-testid="agentgateway-save-config-btn"
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingConfig ? 'Saving...' : 'Save config.yaml & Data Dir'}</span>
              </button>
            </div>
          </div>

          <textarea
            value={configYaml}
            onChange={(e) => {
              setConfigYaml(e.target.value);
              setYamlDirty(true);
            }}
            spellCheck={false}
            data-testid="agentgateway-config-yaml"
            aria-label="AgentGateway config.yaml contents"
            className="w-full min-h-[340px] flex-1 p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
          />
        </div>

        {/* Right: Generated docker run + docker-compose.yml */}
        <div className="lg:col-span-6 space-y-6">
          {/* docker run CLI */}
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>3. Generated docker run Command</span>
              </h3>
              <button
                type="button"
                onClick={() => handleCopy('docker', dockerRunCommand)}
                data-testid="agentgateway-copy-docker-run"
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                {copiedTarget === 'docker' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedTarget === 'docker' ? 'Copied' : 'Copy CLI'}</span>
              </button>
            </div>

            <pre
              data-testid="agentgateway-docker-run-preview"
              className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-indigo-800 dark:text-indigo-200 font-mono overflow-x-auto leading-relaxed"
            >
              {dockerRunCommand}
            </pre>
          </div>

          {/* docker-compose.yml sync */}
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FolderGit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>4. docker-compose.yml Service</span>
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('compose', composePreview)}
                  className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  {copiedTarget === 'compose' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedTarget === 'compose' ? 'Copied' : 'Copy YAML'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleComposeSync}
                  disabled={isBusy}
                  data-testid="agentgateway-sync-compose-btn"
                  className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingCompose ? 'animate-spin' : ''}`} />
                  <span>{syncingCompose ? 'Syncing...' : 'Sync to docker-compose.yml'}</span>
                </button>
              </div>
            </div>

            <pre className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-800 dark:text-slate-200 font-mono overflow-x-auto leading-relaxed">
              {composePreview}
            </pre>
          </div>
        </div>
      </div>

      {/* Container Logs */}
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
            AgentGateway Container &amp; Setup Logs
          </h3>
          <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
            {combinedLogs.length} entries
          </span>
        </div>
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 max-h-48 overflow-y-auto font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-1">
          {combinedLogs.length === 0 ? (
            <div className="text-slate-500">
              No container log lines recorded yet. Save config.yaml or click Start Container to launch AgentGateway.
            </div>
          ) : (
            combinedLogs.map((line, idx) => (
              <div key={`${idx}-${line.slice(0, 16)}`} className="whitespace-pre-wrap break-all">
                {line}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default AgentGatewayDockerSetup;
