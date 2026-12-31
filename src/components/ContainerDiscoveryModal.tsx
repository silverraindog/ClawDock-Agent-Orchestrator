import React, { useState, useEffect, useId, useRef } from 'react';
import { 
  Search, 
  Container, 
  Check, 
  X, 
  RefreshCw, 
  CheckCircle2, 
  AlertCircle, 
  ArrowRight, 
  HelpCircle, 
  Play, 
  Unlink, 
  Layers,
  Sparkles,
  Filter,
  ExternalLink,
  Cpu,
  ShieldAlert,
  Terminal,
  RotateCcw
} from 'lucide-react';
import { AgentInfo, AgentId, DiscoveredContainer } from '../types';
import { INITIAL_AGENTS } from '../data/defaults';
import { buildAgentSelectionMap, normalizeDiscoveredContainers } from '../utils/containerDiscovery';
import { apiFetch } from '../utils/api/core';
import { useModalEscape } from '../utils/useModalEscape';

interface ContainerDiscoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  agents: AgentInfo[];
  onBindContainer: (agentId: AgentId, container: DiscoveredContainer) => Promise<void>;
  onUnbindContainer: (agentId: AgentId) => Promise<void>;
  onStartAgent: (agentId: AgentId) => void;
}

export const ContainerDiscoveryModal: React.FC<ContainerDiscoveryModalProps> = ({
  isOpen,
  onClose,
  agents,
  onBindContainer,
  onUnbindContainer,
  onStartAgent
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(isOpen, onClose, false, dialogRef);
  const linkableAgents = React.useMemo<AgentInfo[]>(() => {
    const map = new Map<AgentId, AgentInfo>();
    INITIAL_AGENTS.forEach(ag => map.set(ag.id, ag));
    (agents || []).forEach(ag => {
      const base = map.get(ag.id);
      map.set(ag.id, base ? { ...base, ...ag } : ag);
    });
    return Array.from(map.values());
  }, [agents]);

  const [pattern, setPattern] = useState('*openclaw-gateway*, *zeroclaw*, *hermes-agent*, *picoclaw-launcher*');
  const [loading, setLoading] = useState(false);
  const [discoveredContainers, setDiscoveredContainers] = useState<DiscoveredContainer[]>([]);
  const [selectedAgentMap, setSelectedAgentMap] = useState<Record<string, AgentId>>({});
  const [bindingState, setBindingState] = useState<Record<string, boolean>>({});
  
  // Manual link & socket diagnostics state
  const [manualContainerInput, setManualContainerInput] = useState('');
  const [manualAgentSelect, setManualAgentSelect] = useState<AgentId>('hermes-agent');
  const [validatingPing, setValidatingPing] = useState(false);
  const [pingResult, setPingResult] = useState<{ success?: boolean; message?: string; reachable?: boolean } | null>(null);

  // Diagnostic state
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagnosticData, setDiagnosticData] = useState<any>(null);
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(false);

  // Manual re-scan / cache verification state
  const [isManualRescanning, setIsManualRescanning] = useState(false);
  const [manualRescanReport, setManualRescanReport] = useState<{
    timestamp: string;
    totalFound: number;
    cacheMatched: boolean;
    addedCount: number;
    removedCount: number;
    scanType: string;
    simulated: boolean;
    cacheControl: string;
  } | null>(null);

  const presetFilters = [
    { label: 'Primary Agents', query: '*openclaw-gateway*, *zeroclaw*, *hermes-agent*, *picoclaw-launcher*' },
    { label: 'Hermes Only', query: '*hermes*' },
    { label: 'ZeroClaw Only', query: '*zeroclaw*' },
    { label: 'OpenClaw Only', query: '*openclaw-gateway*' },
    { label: 'PicoClaw Only', query: '*picoclaw-launcher*' },
    { label: 'All Host Containers (*)', query: '*' }
  ];

  const searchContainers = async (searchPattern?: string, options?: { forceRescan?: boolean }) => {
    const isManual = Boolean(options?.forceRescan);
    if (isManual) {
      setIsManualRescanning(true);
    } else {
      setLoading(true);
    }
    const p = searchPattern !== undefined ? searchPattern : pattern;
    const previousContainers = discoveredContainers;
    const endpoint = isManual
      ? `/api/docker/containers/search?pattern=${encodeURIComponent(p)}&forceRescan=1&manualRescan=1&_t=${Date.now()}`
      : `/api/docker/containers/search?pattern=${encodeURIComponent(p)}`;

    try {
      const res = await apiFetch(
        endpoint,
        isManual
          ? {
              cache: 'no-store',
              headers: {
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                Pragma: 'no-cache'
              }
            }
          : undefined
      );
      const rawResponseText = await res.text();
      let parsedPayload: any = null;
      try {
        parsedPayload = rawResponseText ? JSON.parse(rawResponseText) : null;
      } catch (parseErr) {
        console.error('[ContainerDiscoveryModal] Failed to parse raw discovery JSON:', parseErr, rawResponseText);
      }

      const containers: DiscoveredContainer[] = normalizeDiscoveredContainers(
        parsedPayload?.containers
      );

      const cacheControlHeader = res.headers.get('cache-control') || '(none)';

      if (res.ok && parsedPayload) {
        setDiscoveredContainers(containers);
        setSelectedAgentMap(prev => buildAgentSelectionMap(containers, linkableAgents, prev));

        if (isManual) {
          const prevKeys = new Set<string>(previousContainers.map(c => `${c.id}:${c.status}:${c.isBoundTo || ''}`));
          const nextKeys = new Set<string>(containers.map(c => `${c.id}:${c.status}:${c.isBoundTo || ''}`));
          const addedCount = Array.from(nextKeys).filter(x => !prevKeys.has(x)).length;
          const removedCount = Array.from(prevKeys).filter(x => !nextKeys.has(x)).length;
          setManualRescanReport({
            timestamp: new Date().toLocaleTimeString(),
            totalFound: containers.length,
            cacheMatched: addedCount === 0 && removedCount === 0,
            addedCount,
            removedCount,
            scanType: parsedPayload.scanType || 'manual_socket_rescan',
            simulated: Boolean(parsedPayload.simulated),
            cacheControl: cacheControlHeader
          });
        }
      }
    } catch (err) {
      console.error('[ContainerDiscoveryModal] Failed to search containers:', err);
    } finally {
      if (isManual) {
        setIsManualRescanning(false);
      } else {
        setLoading(false);
      }
    }
  };

  const handleManualRescan = async () => {
    await Promise.all([
      searchContainers(pattern, { forceRescan: true }),
      runSocketDiagnostics()
    ]);
  };

  const runSocketDiagnostics = async () => {
    setLoadingDiagnostics(true);
    try {
      const res = await apiFetch('/api/docker/socket-diagnostic');
      if (res.ok) {
        const data = await res.json();
        setDiagnosticData(data);
      }
    } catch (err) {
      console.error('Failed to run socket diagnostics:', err);
    } finally {
      setLoadingDiagnostics(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      searchContainers();
      runSocketDiagnostics();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirmBind = async (container: DiscoveredContainer, startAfter: boolean = false) => {
    const rowKey = container.id || container.name;
    const rawTarget = (rowKey ? selectedAgentMap[rowKey] : undefined) || container.suggestedAgentId || linkableAgents[0]?.id || 'hermes-agent';
    const targetAgentId = linkableAgents.some(a => a.id === rawTarget) ? rawTarget : (linkableAgents[0]?.id || 'hermes-agent');
    setBindingState(prev => ({ ...prev, [rowKey]: true }));
    try {
      await onBindContainer(targetAgentId, container);
      if (startAfter && container.status !== 'running') {
        onStartAgent(targetAgentId);
      }
      await searchContainers();
    } finally {
      setBindingState(prev => ({ ...prev, [rowKey]: false }));
    }
  };

  const handleUnbind = async (agentId: AgentId, containerId: string) => {
    setBindingState(prev => ({ ...prev, [containerId]: true }));
    try {
      await onUnbindContainer(agentId);
      await searchContainers();
    } finally {
      setBindingState(prev => ({ ...prev, [containerId]: false }));
    }
  };

  const handleBindAllSuggested = async () => {
    setLoading(true);
    try {
      for (const c of discoveredContainers) {
        if (c.suggestedAgentId && !c.isBoundTo) {
          await onBindContainer(c.suggestedAgentId, c);
        }
      }
      await searchContainers();
    } finally {
      setLoading(false);
    }
  };

  const handleForceManualLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualContainerInput.trim()) return;

    setValidatingPing(true);
    setPingResult(null);

    try {
      const pingRes = await apiFetch('/api/docker/containers/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          containerId: manualContainerInput.trim(),
          containerName: manualContainerInput.trim(),
          manualForce: true,
        })
      });
      const pingData = await pingRes.json();

      if (pingData.success && pingData.reachable) {
        setPingResult({ reachable: true, message: pingData.message });
        const validatedContainer: DiscoveredContainer = {
          id: pingData.containerId,
          name: pingData.containerName,
          image: pingData.image || 'custom-agent:latest',
          status: pingData.status || 'running',
          state: 'Running (Forced Manual Link & Ping Verified)',
          created: 'Just now',
          ports: 'bridge-verified',
          suggestedAgentId: manualAgentSelect,
          confidence: 'high'
        };

        await onBindContainer(manualAgentSelect, validatedContainer);
        setManualContainerInput('');
        await searchContainers();
      } else {
        setPingResult({ reachable: false, message: pingData.message || 'Container unreachable via docker exec bridge.' });
      }
    } catch (err: any) {
      setPingResult({ reachable: false, message: err?.message || 'Network or ping validation error.' });
    } finally {
      setValidatingPing(false);
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div 
        id="container-discovery-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center font-bold">
              <Container className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id={titleId} className="text-base font-bold text-slate-900 dark:text-white">
                  Find Existing Docker Containers &amp; Socket Diagnostics
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                  Wildcard Search &amp; Force Link
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Scan your Docker daemon for existing Hermes, ZeroClaw, OpenClaw, or PicoClaw containers and link them.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close container discovery modal"
            className="p-2 rounded-xl text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Docker Socket Permission Diagnostics Accordion */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-3">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowDiagnostics(!showDiagnostics)}
                className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <ShieldAlert className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Docker Socket Permission &amp; Visibility Diagnostics</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono">
                  {diagnosticData?.socketAccessible ? '🟢 Socket Healthy' : '⚠️ Socket Restricted'}
                </span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={runSocketDiagnostics}
                  disabled={loadingDiagnostics}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-mono flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingDiagnostics ? 'animate-spin' : ''}`} />
                  <span>Re-test Socket</span>
                </button>
                <span className="text-xs text-indigo-600 dark:text-indigo-400 font-mono">
                  {showDiagnostics ? 'Hide ▲' : 'Inspect ▼'}
                </span>
              </div>
            </div>

            {showDiagnostics && diagnosticData && (
              <div className="space-y-3 pt-3 border-t border-slate-200/80 dark:border-slate-800/80 animate-fadeIn text-xs">
                <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-600 dark:text-slate-400">Socket Path:</span>
                    <span className="text-indigo-700 dark:text-indigo-300">{diagnosticData.socketPath}</span>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-600 dark:text-slate-400">Permission Status:</span>
                    <span className={diagnosticData.socketAccessible ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                      {diagnosticData.permissionStatus}
                    </span>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-600 dark:text-slate-400">Hidden Reason / Status:</span>
                    <span className="text-amber-700 dark:text-amber-300">{diagnosticData.hiddenReason}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(diagnosticData.checks || []).map((chk: any, idx: number) => (
                    <div key={idx} className="p-2.5 rounded-lg bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 flex items-start gap-2">
                      {chk.status === 'pass' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white text-[11px]">{chk.name}</div>
                        <div className="text-[10px] text-slate-600 dark:text-slate-400">{chk.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Search Controls */}
          <div className="p-4 rounded-xl bg-slate-50/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                <input
                  id="docker-wildcard-pattern-input"
                  type="text"
                  placeholder="Enter search pattern or wildcard (e.g. *claw*, *hermes*, *pico*)..."
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && searchContainers()}
                  className="w-full pl-9 pr-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300/80 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                />
              </div>

              <button
                id="execute-wildcard-scan-btn"
                onClick={() => searchContainers()}
                disabled={loading || isManualRescanning}
                className="flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm shadow-indigo-500/20 transition-all disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Scan Docker</span>
              </button>

              <button
                id="manual-socket-rescan-btn"
                type="button"
                onClick={handleManualRescan}
                disabled={loading || isManualRescanning}
                title="Bypass cached container results, perform a fresh manual Docker socket re-scan, and log raw output to the browser console"
                className="flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${isManualRescanning ? 'animate-spin' : ''}`} />
                <span>{isManualRescanning ? 'Re-scanning...' : 'Manual Re-scan'}</span>
              </button>
            </div>

            {manualRescanReport && (
              <div
                className={`p-2.5 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  manualRescanReport.cacheMatched
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                }`}
              >
                <div className="flex items-center gap-2">
                  {manualRescanReport.cacheMatched ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  )}
                  <span>
                    <strong>Manual Socket Re-scan ({manualRescanReport.timestamp}):</strong>{' '}
                    {manualRescanReport.cacheMatched
                      ? `Verified ${manualRescanReport.totalFound} containers match fresh socket state (no stale cache drift).`
                      : `Cache mismatch detected: +${manualRescanReport.addedCount} / -${manualRescanReport.removedCount} changes after clearing cache.`}
                    {manualRescanReport.simulated ? ' [Simulated Socket]' : ''}
                  </span>
                </div>
                <span className="font-mono text-[10px] opacity-80 shrink-0">
                  Raw payload logged to Console
                </span>
              </div>
            )}

            {/* Quick Presets */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-slate-500 mr-1 flex items-center gap-1">
                <Filter className="w-3 h-3" /> Quick filters:
              </span>
              {presetFilters.map((preset, idx) => (
                <button
                  key={idx}
                  onClick={() => {
                    setPattern(preset.query);
                    searchContainers(preset.query);
                  }}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-mono bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Results Summary Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>
                Found <strong className="text-slate-900 dark:text-white font-mono">{discoveredContainers.length}</strong> container{discoveredContainers.length === 1 ? '' : 's'} matching wildcard criteria
              </span>
            </div>

            {discoveredContainers.some(c => c.suggestedAgentId && !c.isBoundTo) && (
              <button
                id="link-all-suggested-btn"
                onClick={handleBindAllSuggested}
                disabled={loading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-medium transition-all cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Confirm All Auto-Matches
              </button>
            )}
          </div>

          {/* Container Cards List */}
          <div className="space-y-3">
            {discoveredContainers.length === 0 ? (
              <div className="p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/40 text-center space-y-3">
                <div className="w-12 h-12 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 flex items-center justify-center mx-auto text-slate-500">
                  <Container className="w-6 h-6" />
                </div>
                <div className="max-w-md mx-auto space-y-1">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">No Matching Containers Found</h4>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    No containers matching &quot;{pattern}&quot; were detected on the Docker socket. Try searching with <code className="text-indigo-600 dark:text-indigo-400 font-mono">*</code> or use the <strong className="text-indigo-700 dark:text-indigo-300">Force Manual Link</strong> feature below.
                  </p>
                </div>
              </div>
            ) : (
              discoveredContainers.map((container, idx) => {
                const rowKey = container.id || container.name || `row-${idx}`;
                const isBound = !!container.isBoundTo;
                const boundAgentInfo = linkableAgents.find(a => a.id === container.isBoundTo);
                const rawSelectedAgentId = selectedAgentMap[rowKey] || container.suggestedAgentId || linkableAgents[0]?.id || 'hermes-agent';
                const selectedAgentId = linkableAgents.some(a => a.id === rawSelectedAgentId)
                  ? rawSelectedAgentId
                  : (linkableAgents[0]?.id || 'hermes-agent');
                const isBinding = !!bindingState[rowKey];

                return (
                  <div
                    key={rowKey}
                    className={`p-4 rounded-xl border transition-all ${
                      isBound
                        ? 'bg-white dark:bg-slate-900 border-l-4 border-l-emerald-500 border-slate-200 dark:border-slate-800'
                        : container.confidence === 'high'
                        ? 'bg-white/90 dark:bg-slate-900/90 border-l-4 border-l-indigo-500 border-slate-200 dark:border-slate-800 shadow-md'
                        : 'bg-white/80 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      {/* Container Details */}
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900 dark:text-white font-mono flex items-center gap-2">
                            {container.name}
                          </span>

                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800">
                            id: {container.id}
                          </span>

                          {container.status === 'running' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              Running ({container.state})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                              {container.state || 'Stopped'}
                            </span>
                          )}

                          {container.confidence === 'high' && !isBound && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center gap-1">
                              <Sparkles className="w-2.5 h-2.5" />
                              Recommended Match
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-slate-600 dark:text-slate-400 font-mono truncate">
                          Image: <span className="text-slate-700 dark:text-slate-300">{container.image}</span>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                          <span>Ports: {container.ports || 'None mapped'}</span>
                          <span>•</span>
                          <span>Created: {container.created}</span>
                          {container.matchReason && (
                            <>
                              <span>•</span>
                              <span className="text-indigo-600 dark:text-indigo-400">{container.matchReason}</span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* User Confirmation / Linking Controls */}
                      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 shrink-0">
                        {isBound ? (
                          <div className="flex items-center gap-2">
                            <div className="px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-semibold flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                              <span>Linked to {boundAgentInfo?.name || container.isBoundTo}</span>
                            </div>

                            <button
                              onClick={() => handleUnbind(container.isBoundTo!, container.id)}
                              disabled={isBinding}
                              title="Unbind container from agent"
                              className="p-1.5 rounded-xl text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Unlink className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 w-full sm:w-auto">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                Link to:
                              </span>
                              <select
                                aria-label={`Link container ${container.name} to agent`}
                                data-container-id={rowKey}
                                value={selectedAgentId}
                                onChange={(e) => {
                                  const nextAgentId = e.target.value as AgentId;
                                  setSelectedAgentMap(prev => ({ ...prev, [rowKey]: nextAgentId }));
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                              >
                                {linkableAgents.map((ag) => (
                                  <option key={ag.id} value={ag.id}>
                                    {ag.name}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <button
                              onClick={() => handleConfirmBind(container, false)}
                              disabled={isBinding}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm shadow-indigo-500/20 transition-all disabled:opacity-50 cursor-pointer"
                            >
                              {isBinding ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                              Confirm &amp; Link
                            </button>

                            {container.status !== 'running' && (
                              <button
                                onClick={() => handleConfirmBind(container, true)}
                                disabled={isBinding}
                                title="Link and immediately start container"
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
                              >
                                <Play className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                <span className="hidden sm:inline">Link &amp; Start</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Force Manual Link Feature with Ping Validation */}
          <div className="p-4 rounded-xl bg-slate-50/90 dark:bg-slate-950/80 border border-indigo-500/30 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Force Manual Link &amp; Bridge Ping Validation</span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-700 dark:text-indigo-300">
                Direct Socket Exec Ping
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              If auto-discovery fails due to custom network prefixes or missing labels, enter the exact container ID or name. The orchestrator will ping and validate reachability via the docker exec bridge before binding.
            </p>

            <form onSubmit={handleForceManualLink} className="space-y-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  placeholder="Container ID or exact name (e.g. zeroclaw-daemon or 4f2a1b)..."
                  value={manualContainerInput}
                  onChange={(e) => setManualContainerInput(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                />

                <select
                  value={manualAgentSelect}
                  onChange={(e) => setManualAgentSelect(e.target.value as AgentId)}
                  className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                >
                  {linkableAgents.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      Link to {ag.name}
                    </option>
                  ))}
                </select>

                <button
                  type="submit"
                  disabled={!manualContainerInput.trim() || validatingPing}
                  className="flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer shadow"
                >
                  {validatingPing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>Validate &amp; Force Link</span>
                </button>
              </div>

              {pingResult && (
                <div className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${pingResult.reachable ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'}`}>
                  {pingResult.reachable ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-semibold">{pingResult.reachable ? 'Ping Validation Successful' : 'Ping Validation Failed'}</div>
                    <div className="text-[11px] opacity-90">{pingResult.message}</div>
                  </div>
                </div>
              )}
            </form>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Bound containers sync telemetry, port bindings, and logs in real-time.</span>
          </div>

          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export default ContainerDiscoveryModal;
