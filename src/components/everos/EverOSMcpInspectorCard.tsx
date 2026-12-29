import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Plug,
  RefreshCw,
  Share2,
  Wrench,
} from 'lucide-react';
import type { McpProbeResponse } from '../../types';
import { apiFetch } from '../../utils/api/core';

const DEFAULT_EVEROS_MCP_URL = 'http://everos-mcp:8765/mcp';

export interface EverOSMcpInspectorCardProps {
  initialUrl?: string;
}

export const EverOSMcpInspectorCard: React.FC<EverOSMcpInspectorCardProps> = ({
  initialUrl = DEFAULT_EVEROS_MCP_URL,
}) => {
  const [mcpUrl, setMcpUrl] = useState(initialUrl);
  const [syncTransport, setSyncTransport] = useState<'stdio' | 'http'>('stdio');
  const [isProbing, setIsProbing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [probeResult, setProbeResult] = useState<McpProbeResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const handleProbe = async () => {
    setIsProbing(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/mcp/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: mcpUrl.trim() }),
        timeoutMs: 12000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setProbeResult(null);
        setErrorMsg(data?.error || `MCP probe failed (HTTP ${res.status}).`);
        return;
      }
      setProbeResult(data as McpProbeResponse);
    } catch (err: unknown) {
      setProbeResult(null);
      setErrorMsg(err instanceof Error ? err.message : 'Network error probing everos-mcp.');
    } finally {
      setIsProbing(false);
    }
  };

  const handleSyncAllAgents = async () => {
    setIsSyncing(true);
    setSyncNotice(null);
    try {
      const payload =
        syncTransport === 'stdio'
          ? { transport: 'stdio', command: 'everos-mcp', args: [] }
          : { transport: 'http', url: mcpUrl.trim() };
      const res = await apiFetch('/api/mcp/sync-everos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        timeoutMs: 15000,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setSyncNotice({ ok: false, text: data?.error || `Sync failed (HTTP ${res.status}).` });
        return;
      }
      setSyncNotice({
        ok: true,
        text:
          data?.message ||
          (syncTransport === 'stdio'
            ? 'Synced everos-mcp (stdio) to all 4 agents.'
            : `Synced ${mcpUrl.trim()} to all 4 agents.`),
      });
    } catch (err: unknown) {
      setSyncNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Network error syncing everos-mcp.',
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const tools = probeResult?.tools || [];

  return (
    <section
      id="everos-mcp-inspector-card"
      aria-label="EverOS MCP Inspector"
      className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
    >
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Plug className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              EverOS-MCP Live Health &amp; Tools Inspector
            </h3>
            {probeResult && (
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                  probeResult.reachable
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                }`}
              >
                {probeResult.reachable
                  ? `Online · ${probeResult.transportDetected?.toUpperCase() || 'HTTP'} · ${probeResult.latencyMs}ms`
                  : 'Unreachable'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            All 4 bots bundle <code className="font-mono">everos-mcp</code> for in-container <code className="font-mono">stdio</code> transport pointing at <code className="font-mono">http://everos:8888</code>; optionally probe or sync an HTTP bridge endpoint below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            id="everos-mcp-probe-btn"
            onClick={() => void handleProbe()}
            disabled={isProbing || !mcpUrl.trim()}
            className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Activity className={`w-3.5 h-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            {isProbing ? 'Probing...' : 'Probe & List Tools'}
          </button>
          <button
            type="button"
            id="everos-mcp-sync-all-btn"
            onClick={() => void handleSyncAllAgents()}
            disabled={isSyncing || (syncTransport === 'http' && !mcpUrl.trim())}
            className="px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {isSyncing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Share2 className="w-3.5 h-3.5" />
            )}
            {isSyncing ? 'Syncing...' : 'Sync to All 4 Agents'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <label htmlFor="everos-mcp-sync-transport" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Bot Sync Transport
          </label>
          <select
            id="everos-mcp-sync-transport"
            value={syncTransport}
            onChange={(e) => setSyncTransport(e.target.value === 'http' ? 'http' : 'stdio')}
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
          >
            <option value="stdio">stdio (everos-mcp in-container)</option>
            <option value="http">http (remote MCP URL)</option>
          </select>
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor="everos-mcp-url-input" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Optional HTTP Bridge Probe / URL
          </label>
          <input
            id="everos-mcp-url-input"
            type="text"
            value={mcpUrl}
            onChange={(e) => setMcpUrl(e.target.value)}
            placeholder="http://everos-mcp:8765/mcp"
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
          />
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {syncNotice && (
        <div
          className={`p-3 rounded-xl text-xs border flex items-start gap-2 ${
            syncNotice.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
          }`}
        >
          {syncNotice.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
          )}
          <span>{syncNotice.text}</span>
        </div>
      )}

      {probeResult && (
        <div className="space-y-3 pt-1">
          <div
            className={`p-3 rounded-xl border text-xs ${
              probeResult.reachable
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
            }`}
          >
            <div className="font-medium">{probeResult.message}</div>
            {(probeResult.serverInfo || probeResult.protocolVersion) && (
              <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] opacity-90">
                {probeResult.serverInfo && (
                  <span>
                    Server: {probeResult.serverInfo.name}
                    {probeResult.serverInfo.version ? ` v${probeResult.serverInfo.version}` : ''}
                  </span>
                )}
                {probeResult.protocolVersion && (
                  <span>Protocol: {probeResult.protocolVersion}</span>
                )}
                <span>Probed: {probeResult.probedUrl}</span>
              </div>
            )}
          </div>

          {tools.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Discovered Tools ({tools.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {tools.map((tool) => (
                  <div
                    key={tool.name}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1"
                  >
                    <div className="font-mono text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                      {tool.name}
                    </div>
                    {tool.description && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                        {tool.description}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {probeResult.reachable && tools.length === 0 && probeResult.toolsError && (
            <div className="text-[11px] font-mono text-amber-700 dark:text-amber-300 px-1">
              {probeResult.toolsError}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
