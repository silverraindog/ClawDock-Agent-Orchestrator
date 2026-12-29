import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import type { AgentId, AgentInfo } from '../../types';
import { SUPPORTED_AGENT_IDS } from '../../utils/configPreflight';
import { parseDockerTimestampedLine } from '../../utils/dockerLogLine';
import { redactTextSecrets } from '../../utils/diagnosticBundle';
import { copyTextToClipboard } from '../../utils/clipboard';
import { apiFetch } from '../../utils/api/core';

export interface CrossAgentLogItem {
  id: string;
  agentId: AgentId;
  agentName: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  rawLine: string;
}

export interface FleetLogSearchPanelProps {
  agents: AgentInfo[];
  initialLogsByAgent?: Partial<Record<AgentId, string[]>>;
  onJumpToAgent: (agentId: AgentId) => void;
}

export function inferLogLevel(line: string): 'INFO' | 'WARN' | 'ERROR' {
  const lower = (line || '').toLowerCase();
  if (
    lower.includes('error') ||
    lower.includes('fail') ||
    lower.includes('fatal') ||
    lower.includes('exception') ||
    lower.includes('invalid config') ||
    lower.includes('traceback')
  ) {
    return 'ERROR';
  }
  if (lower.includes('warn') || lower.includes('deprecated') || lower.includes('alert') || lower.includes('timeout')) {
    return 'WARN';
  }
  return 'INFO';
}

export function buildCrossAgentLogEntries(
  logsByAgent: Partial<Record<AgentId, string[]>>,
  agents: AgentInfo[]
): CrossAgentLogItem[] {
  const nameMap = new Map<string, string>();
  for (const agent of agents || []) {
    nameMap.set(agent.id, agent.name);
  }
  const items: CrossAgentLogItem[] = [];
  for (const agentId of SUPPORTED_AGENT_IDS) {
    const lines = logsByAgent[agentId] || [];
    const agentName = nameMap.get(agentId) || agentId;
    lines.forEach((rawLine, idx) => {
      const parsed = parseDockerTimestampedLine(String(rawLine ?? ''));
      const redactedMessage = redactTextSecrets(parsed.message);
      items.push({
        id: `${agentId}-${idx}`,
        agentId,
        agentName,
        timestamp: parsed.hasTimestamp ? parsed.timestamp : 'CONTAINER',
        level: inferLogLevel(parsed.message),
        message: redactedMessage,
        rawLine: redactTextSecrets(String(rawLine ?? '')),
      });
    });
  }
  return items;
}

export const FleetLogSearchPanel: React.FC<FleetLogSearchPanelProps> = ({
  agents,
  initialLogsByAgent,
  onJumpToAgent,
}) => {
  const [logsByAgent, setLogsByAgent] = useState<Partial<Record<AgentId, string[]>>>(
    () => initialLogsByAgent || {}
  );
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [agentFilter, setAgentFilter] = useState<'ALL' | AgentId>('ALL');
  const [levelFilter, setLevelFilter] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const [copied, setCopied] = useState(false);

  const fetchAllLogs = useCallback(async () => {
    setLoading(true);
    try {
      const results = await Promise.all(
        SUPPORTED_AGENT_IDS.map(async (agentId) => {
          try {
            const res = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/logs?tail=150`, {
              headers: { Accept: 'application/json' },
              cache: 'no-store',
            });
            if (!res.ok) return [agentId, [] as string[]] as const;
            const data = await res.json();
            return [agentId, Array.isArray(data?.logs) ? (data.logs as string[]) : []] as const;
          } catch {
            return [agentId, [] as string[]] as const;
          }
        })
      );
      const next: Partial<Record<AgentId, string[]>> = {};
      for (const [id, lines] of results) {
        next[id] = lines;
      }
      setLogsByAgent(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialLogsByAgent) {
      void fetchAllLogs();
    }
  }, [fetchAllLogs, initialLogsByAgent]);

  const allEntries = useMemo(
    () => buildCrossAgentLogEntries(logsByAgent, agents),
    [logsByAgent, agents]
  );

  const { regex, invalidRegex } = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!useRegex || !trimmed) {
      return { regex: null as RegExp | null, invalidRegex: false };
    }
    try {
      return { regex: new RegExp(trimmed, 'i'), invalidRegex: false };
    } catch {
      return { regex: null, invalidRegex: true };
    }
  }, [searchQuery, useRegex]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (agentFilter !== 'ALL' && entry.agentId !== agentFilter) return false;
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (!searchQuery.trim()) return true;
      if (useRegex) {
        if (!regex) return true;
        return regex.test(entry.message) || regex.test(entry.agentName) || regex.test(entry.timestamp);
      }
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.agentName.toLowerCase().includes(q) ||
        entry.agentId.toLowerCase().includes(q) ||
        entry.timestamp.toLowerCase().includes(q)
      );
    });
  }, [allEntries, agentFilter, levelFilter, searchQuery, useRegex, regex]);

  const formatRedactedExport = () =>
    filteredEntries
      .map(
        (entry) =>
          `[${entry.agentId}] ${entry.timestamp !== 'CONTAINER' ? `${entry.timestamp} ` : ''}[${entry.level}] ${entry.message}`
      )
      .join('\n') || '// No matching cross-agent log events.';

  const handleCopyRedacted = async () => {
    const text = redactTextSecrets(formatRedactedExport());
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownloadRedacted = () => {
    if (typeof document === 'undefined' || !document.body) return;
    const text = redactTextSecrets(formatRedactedExport());
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clawdock-fleet-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section
      data-testid="fleet-log-search-panel"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
    >
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Fleet-Wide Log Search</span>
            <span
              data-testid="fleet-log-match-count"
              className="text-[11px] font-mono font-semibold text-slate-600 dark:text-slate-400 tabular-nums"
            >
              {filteredEntries.length} / {allEntries.length} matches
            </span>
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
            Search tail logs across Hermes, ZeroClaw, OpenClaw, and PicoClaw with automatic secret redaction on copy or export.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-testid="fleet-log-refresh-btn"
            onClick={() => void fetchAllLogs()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Fleet</span>
          </button>

          <button
            type="button"
            data-testid="fleet-log-copy-btn"
            onClick={() => void handleCopyRedacted()}
            disabled={filteredEntries.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-40"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copied ? 'Copied Redacted' : 'Copy Redacted'}</span>
          </button>

          <button
            type="button"
            data-testid="fleet-log-export-btn"
            onClick={handleDownloadRedacted}
            disabled={filteredEntries.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Log</span>
          </button>
        </div>
      </div>

      {/* Filter Controls */}
      <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center gap-2.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="fleet-log-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              useRegex
                ? 'Regex filter across all 4 agents...'
                : 'Search errors, startup lines, port conflicts across all agents...'
            }
            className={`w-full pl-8 pr-16 py-1.5 rounded-lg text-xs font-mono bg-slate-50 dark:bg-slate-950 border text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none ${
              invalidRegex
                ? 'border-amber-500'
                : 'border-slate-200 dark:border-slate-800 focus:border-indigo-500'
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear fleet log search"
              onClick={() => setSearchQuery('')}
              className="absolute right-9 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="fleet-log-regex-toggle"
            onClick={() => setUseRegex((prev) => !prev)}
            title="Toggle regular expression search"
            className={`absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border cursor-pointer ${
              useRegex
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
            }`}
          >
            .*
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            aria-label="Filter logs by agent"
            data-testid="fleet-log-agent-filter"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value as 'ALL' | AgentId)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Agents (4)</option>
            {SUPPORTED_AGENT_IDS.map((id) => {
              const label = agents.find((a) => a.id === id)?.name || id;
              return (
                <option key={id} value={id}>
                  {label}
                </option>
              );
            })}
          </select>

          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-950 p-1 rounded-lg border border-slate-200 dark:border-slate-800">
            {(['ALL', 'ERROR', 'WARN', 'INFO'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                data-testid={`fleet-log-level-${lvl}`}
                onClick={() => setLevelFilter(lvl)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer ${
                  levelFilter === lvl
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Results List */}
      <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
        {filteredEntries.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No fleet log entries match the current filters.
          </div>
        ) : (
          filteredEntries.slice(0, 120).map((entry) => (
            <div
              key={entry.id}
              data-testid={`fleet-log-row-${entry.agentId}`}
              className="px-4 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
            >
              <div className="flex items-start gap-2 min-w-0 flex-1 font-mono">
                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                  {entry.agentName}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${
                    entry.level === 'ERROR'
                      ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                      : entry.level === 'WARN'
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
                      : 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="text-[11px] text-slate-800 dark:text-slate-200 break-all">
                  {entry.message}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                <span className="text-[10px] font-mono text-slate-500 tabular-nums">
                  {entry.timestamp}
                </span>
                <button
                  type="button"
                  data-testid={`fleet-log-jump-${entry.agentId}`}
                  onClick={() => onJumpToAgent(entry.agentId)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200 dark:border-indigo-500/30 cursor-pointer"
                >
                  <span>Focus</span>
                  <ArrowRight className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
};

export default FleetLogSearchPanel;
