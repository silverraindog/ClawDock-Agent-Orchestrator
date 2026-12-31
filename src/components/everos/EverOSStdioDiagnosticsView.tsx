import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  Play,
  Radio,
  RefreshCw,
  Server,
  Terminal,
  WifiOff,
  Wrench,
} from 'lucide-react';
import {
  fetchEverosStdioStreams,
  healEverosStdioStreamsClient,
  probeEverosStdioStreamsClient,
  type EverosContainerStdioStatusItem,
  type EverosStdioHealResponse,
  type EverosStdioStreamsResponse,
} from '../../utils/api/everos';

export const EverOSStdioDiagnosticsView: React.FC = () => {
  const [snapshot, setSnapshot] = useState<EverosStdioStreamsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [probingTarget, setProbingTarget] = useState<string | null>(null);
  const [healingTarget, setHealingTarget] = useState<string | null>(null);
  const [healResult, setHealResult] = useState<EverosStdioHealResponse | null>(null);
  const [pollIntervalSec, setPollIntervalSec] = useState<number>(5);
  const [runningOnly, setRunningOnly] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchEverosStdioStreams();
      setSnapshot(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch stdio pipe diagnostics.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleProbe = useCallback(async (agentId: string) => {
    setProbingTarget(agentId);
    setErrorMsg(null);
    try {
      const data = await probeEverosStdioStreamsClient({
        agentId,
        command: 'everos-mcp',
        timeoutMs: 4000,
      });
      setSnapshot(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Stdio pipe probe failed.');
    } finally {
      setProbingTarget(null);
    }
  }, []);

  const handleHeal = useCallback(async (agentId: string, dryRun: boolean) => {
    setHealingTarget(`${agentId}:${dryRun ? 'dry' : 'apply'}`);
    setErrorMsg(null);
    try {
      const data = await healEverosStdioStreamsClient({ agentId, dryRun });
      setHealResult(data);
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Stdio pipe healing failed.');
    } finally {
      setHealingTarget(null);
    }
  }, []);

  const handleExportDiagnostics = useCallback(() => {
    if (!snapshot || typeof window === 'undefined' || typeof Blob === 'undefined') return;
    const payload = {
      exportedAt: new Date().toISOString(),
      snapshot,
      lastHealResult: healResult,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `clawdock-stdio-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [snapshot, healResult]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (pollIntervalSec <= 0) return;
    const timer = setInterval(() => {
      void loadSnapshot();
    }, pollIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [pollIntervalSec, loadSnapshot]);

  const visibleContainers = useMemo(() => {
    const items = snapshot?.containers || [];
    return runningOnly ? items.filter((c) => c.running) : items;
  }, [snapshot, runningOnly]);

  const renderHealthBadge = (item: EverosContainerStdioStatusItem) => {
    if (item.pipeHealth === 'healthy') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono border bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Pipe Healthy
        </span>
      );
    }
    if (item.pipeHealth === 'degraded') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono border bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30">
          <AlertTriangle className="w-3 h-3" />
          Degraded
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono border bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/30">
        <WifiOff className="w-3 h-3" />
        Offline
      </span>
    );
  };

  return (
    <div data-testid="everos-stdio-diagnostics-view" className="space-y-5">
      {/* Header Toolbar */}
      <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Stdio Pipe Health &amp; Active Container Streams
              </h3>
              {snapshot && (
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                    snapshot.dockerChannelAvailable
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                  }`}
                >
                  {snapshot.dockerChannelAvailable ? 'Docker Control Connected' : 'Docker Socket Unattached'}
                </span>
              )}
              {snapshot?.everosDaemon && (
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                    snapshot.everosDaemon.running
                      ? 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
                      : 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/30'
                  }`}
                >
                  everos daemon: {snapshot.everosDaemon.state}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Monitors <code className="font-mono">everos-mcp</code> stdin/stdout pipe bindings, active child worker processes, SSE gateway subscribers, and container stdout/stderr streams across running agent containers.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={runningOnly}
                onChange={(e) => setRunningOnly(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>Running Only</span>
            </label>

            <select
              aria-label="Stdio stream poll interval"
              value={pollIntervalSec}
              onChange={(e) => setPollIntervalSec(Number(e.target.value))}
              className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-700 dark:text-slate-300"
            >
              <option value={3}>Poll: 3s</option>
              <option value={5}>Poll: 5s</option>
              <option value={10}>Poll: 10s</option>
              <option value={0}>Poll: Manual</option>
            </select>

            <button
              type="button"
              data-testid="everos-stdio-refresh-btn"
              onClick={() => void loadSnapshot()}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              data-testid="everos-stdio-dryheal-btn"
              onClick={() => void handleHeal('all', true)}
              disabled={healingTarget !== null}
              className="px-3 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-xs font-medium text-amber-800 dark:text-amber-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>{healingTarget === 'all:dry' ? 'Simulating...' : 'Dry-Run Heal'}</span>
            </button>

            <button
              type="button"
              data-testid="everos-stdio-heal-all-btn"
              onClick={() => void handleHeal('all', false)}
              disabled={healingTarget !== null}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Wrench className={`w-3.5 h-3.5 ${healingTarget === 'all:apply' ? 'animate-spin' : ''}`} />
              <span>{healingTarget === 'all:apply' ? 'Healing...' : 'Heal Stdio Pipes'}</span>
            </button>

            <button
              type="button"
              data-testid="everos-stdio-probe-all-btn"
              onClick={() => void handleProbe('all')}
              disabled={probingTarget !== null}
              className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className={`w-3.5 h-3.5 ${probingTarget === 'all' ? 'animate-pulse' : ''}`} />
              <span>{probingTarget === 'all' ? 'Probing...' : 'Probe All Stdio Pipes'}</span>
            </button>

            <button
              type="button"
              data-testid="everos-stdio-export-btn"
              onClick={handleExportDiagnostics}
              disabled={!snapshot}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>
          </div>
        </div>

        {healResult && (
          <div
            data-testid="everos-stdio-heal-summary"
            className="px-3.5 py-2.5 rounded-xl border border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/60 dark:bg-emerald-950/20 text-xs text-slate-800 dark:text-slate-200 space-y-1.5"
          >
            <div className="font-semibold flex items-center justify-between gap-2">
              <span>{healResult.message}</span>
              <span className="font-mono text-[10px] text-slate-500">
                {healResult.dryRun ? 'DRY RUN' : 'APPLIED'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {healResult.actions.map((act) => (
                <div
                  key={act.agentId}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-[11px] font-mono"
                >
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {act.agentId} · {act.restartStatus}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate" title={act.detail}>
                    {act.detail}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-xl border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300"
          >
            {errorMsg}
          </div>
        )}

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Running Containers</span>
              <Server className="w-3.5 h-3.5 text-indigo-500" />
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {snapshot ? `${snapshot.runningContainersCount} / ${snapshot.containers.length}` : '—'}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Healthy Stdio Pipes</span>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {snapshot ? snapshot.healthyPipesCount : '—'}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Active Streams</span>
              <Activity className="w-3.5 h-3.5 text-cyan-500" />
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {snapshot ? snapshot.activeStreamsCount : '—'}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Gateway SSE Listeners</span>
              <Radio className="w-3.5 h-3.5 text-amber-500" />
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {snapshot ? snapshot.gatewaySseSubscribers : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Container Stdio Cards */}
      {visibleContainers.length === 0 ? (
        <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500 dark:text-slate-400">
          {snapshot
            ? 'No running agent containers match the current filter. Uncheck "Running Only" to view stopped containers.'
            : 'Loading stdio pipe diagnostics...'}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {visibleContainers.map((item) => (
            <div
              key={item.agentId}
              data-testid={`everos-stdio-container-${item.agentId}`}
              className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {item.agentId}
                    </span>
                    {renderHealthBadge(item)}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    Container: {item.containerName || '—'} · State: {item.containerState}
                    {item.pid ? ` · PID ${item.pid}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid={`everos-stdio-heal-${item.agentId}`}
                    onClick={() => void handleHeal(item.agentId, false)}
                    disabled={healingTarget !== null}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Wrench className={`w-3.5 h-3.5 ${healingTarget === `${item.agentId}:apply` ? 'animate-spin' : ''}`} />
                    <span>{healingTarget === `${item.agentId}:apply` ? 'Healing...' : 'Heal Pipe'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`everos-stdio-probe-${item.agentId}`}
                    onClick={() => void handleProbe(item.agentId)}
                    disabled={probingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Activity className={`w-3.5 h-3.5 ${probingTarget === item.agentId ? 'animate-spin' : ''}`} />
                    <span>{probingTarget === item.agentId ? 'Probing...' : 'Probe Pipe'}</span>
                  </button>
                </div>
              </div>

              {/* Target Env Binding */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono bg-slate-50 dark:bg-slate-950/70 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase text-slate-400">Transport</div>
                  <div className="text-slate-800 dark:text-slate-200 truncate">{item.transportConfigured}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] uppercase text-slate-400">EVEROS_BASE_URL</div>
                  <div className="text-slate-800 dark:text-slate-200 truncate" title={item.everosBaseUrl}>
                    {item.everosBaseUrl}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] uppercase text-slate-400">EVEROS_USER_ID</div>
                  <div className="text-slate-800 dark:text-slate-200 truncate">{item.everosUserId}</div>
                </div>
              </div>

              {/* Pipe Descriptor Flags */}
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                {(
                  [
                    ['OpenStdin', item.pipeFlags.openStdin],
                    ['AttachStdin', item.pipeFlags.attachStdin],
                    ['AttachStdout', item.pipeFlags.attachStdout],
                    ['AttachStderr', item.pipeFlags.attachStderr],
                    ['TTY', item.pipeFlags.tty],
                  ] as const
                ).map(([label, enabled]) => (
                  <span
                    key={label}
                    className={`px-2 py-0.5 rounded border ${
                      enabled
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                        : 'bg-slate-100 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {label}: {enabled ? 'on' : 'off'}
                  </span>
                ))}
              </div>

              {/* Active Streams */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Active Streams ({item.activeStreams.length})
                </div>
                {item.activeStreams.length === 0 ? (
                  <div className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] text-slate-500">
                    No active streams — start {item.agentId} to open stdio &amp; multiplexed stdout pipes.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {item.activeStreams.map((stream) => (
                      <div
                        key={stream.id}
                        className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              stream.status === 'active'
                                ? 'bg-emerald-500'
                                : stream.status === 'idle'
                                  ? 'bg-amber-500'
                                  : 'bg-slate-400'
                            }`}
                          />
                          <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 shrink-0">
                            {stream.kind}
                          </span>
                          <span className="text-slate-600 dark:text-slate-400 truncate">
                            {stream.detail}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0 uppercase">
                          {stream.direction}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Active Processes & Last Probe */}
              {item.activeProcesses.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Container Processes ({item.activeProcesses.length})</span>
                  </div>
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-300 font-mono text-[10px] p-2 space-y-1">
                    {item.activeProcesses.map((proc) => (
                      <div key={`${proc.pid}-${proc.command}`} className="truncate">
                        <span className="text-slate-500 mr-2">{proc.pid}</span>
                        <span>{proc.command}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {item.lastProbe && (
                <div
                  className={`px-3 py-2 rounded-lg border text-[11px] ${
                    item.lastProbe.reachable
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  <div className="font-medium">{item.lastProbe.message}</div>
                  {item.lastProbe.error && (
                    <div className="font-mono text-[10px] opacity-90 mt-0.5">{item.lastProbe.error}</div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
