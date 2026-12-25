import React from 'react';
import {
  Brain,
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  HardDrive,
  Layers,
  Plus,
  RefreshCw,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { EverOSConfig, EverOSStats } from '../../types';

export interface EverOSHeroBannerProps {
  config: EverOSConfig;
  stats: EverOSStats;
  daemonReachable: boolean | null;
  resolvedApiBase: string;
  syncStatus: 'Synced' | 'Syncing...' | 'Offline';
  searchLatency: number | null;
  isSyncingMemory: boolean;
  isTakingSnapshot: boolean;
  isConsolidating: boolean;
  consolidationSuccess: string | null;
  onSyncMemory: () => void;
  onTakeSnapshot: () => void;
  onOpenAddMemory: () => void;
  onTriggerConsolidation: () => void;
}

export const EverOSHeroBanner: React.FC<EverOSHeroBannerProps> = ({
  config,
  stats,
  daemonReachable,
  resolvedApiBase,
  syncStatus,
  searchLatency,
  isSyncingMemory,
  isTakingSnapshot,
  isConsolidating,
  consolidationSuccess,
  onSyncMemory,
  onTakeSnapshot,
  onOpenAddMemory,
  onTriggerConsolidation,
}) => {
  const isOffline = daemonReachable === false || Boolean(stats.sampleMode);
  const apiBaseLabel = resolvedApiBase || `${config.serverUrl.replace(/\/+$/, '')}/api/v2`;
  const latencyDisplay = isOffline
    ? '—'
    : stats.hybridSearchLatencyMs != null
      ? `${stats.hybridSearchLatencyMs} ms`
      : searchLatency != null
        ? `${searchLatency} ms`
        : '—';

  return (
    <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-white dark:from-slate-900 via-indigo-50 dark:via-indigo-950/20 to-white dark:to-slate-900 p-6 shadow-xl relative overflow-hidden">
      <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20"></div>

      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6 relative z-10">
        <div className="space-y-2 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 shadow-inner">
              <Brain className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">EverOS Memory Operating System</h2>
            <span
              className={`px-2.5 py-0.5 rounded-md text-xs font-mono border flex items-center gap-1.5 ${
                daemonReachable === true
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : daemonReachable === false
                    ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                    : 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/30'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  daemonReachable === true
                    ? 'bg-emerald-400 animate-pulse'
                    : daemonReachable === false
                      ? 'bg-amber-400'
                      : 'bg-slate-400 animate-pulse'
                }`}
              ></span>
              {daemonReachable === true
                ? `Daemon Live (${apiBaseLabel})`
                : daemonReachable === false
                  ? `Daemon Offline (${apiBaseLabel})`
                  : 'Probing Daemon...'}
            </span>
            {isOffline && (
              <span
                data-testid="everos-offline-sample-badge"
                className="px-2.5 py-0.5 rounded-md text-xs font-mono font-semibold border bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/40"
              >
                Offline Sample
              </span>
            )}
            <span
              className={`px-2.5 py-0.5 rounded-md text-xs font-mono border flex items-center gap-1.5 ${
                syncStatus === 'Synced'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : syncStatus === 'Syncing...'
                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  syncStatus === 'Synced'
                    ? 'bg-emerald-400 animate-pulse'
                    : syncStatus === 'Syncing...'
                      ? 'bg-amber-400 animate-ping'
                      : 'bg-rose-400'
                }`}
              ></span>
              EverOS Sync: {syncStatus}
            </span>
            <a
              href="https://evermind.ai/everos"
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-0.5 rounded-md text-xs font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1"
            >
              evermind.ai/everos
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            Unified persistent memory layer across <strong className="text-slate-900 dark:text-white">Hermes-Agent</strong>, <strong className="text-slate-900 dark:text-white">ZeroClaw</strong>, <strong className="text-slate-900 dark:text-white">OpenClaw</strong>, and <strong className="text-slate-900 dark:text-white">PicoClaw</strong>. Powered by a 3-part stack: <span className="text-indigo-700 dark:text-indigo-300 font-semibold">human-readable Markdown</span> files + <span className="text-indigo-700 dark:text-indigo-300 font-semibold">SQLite BM25</span> keyword indexing + <span className="text-indigo-700 dark:text-indigo-300 font-semibold">LanceDB embedded vectors</span> for hybrid mRAG.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-600 dark:text-slate-400">
            <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
              <HardDrive className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Local-First &amp; Git Portable
            </span>
            <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
              <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              No Redis / Postgres Bloat
            </span>
            <span className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-300/60 dark:border-slate-700/60">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Self-Evolving Trajectory Cases &rarr; Skills
            </span>
          </div>
        </div>

        {/* Quick Header CTA buttons */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            id="everos-sync-memory-btn"
            onClick={onSyncMemory}
            disabled={isSyncingMemory}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-lg shadow-emerald-600/25 flex items-center gap-2 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 cursor-pointer"
            title="Trigger manual vector database memory consolidation between agent container and host persistence storage"
          >
            <Database className={`w-4 h-4 text-emerald-100 ${isSyncingMemory ? 'animate-spin' : ''}`} />
            {isSyncingMemory ? 'Consolidating Memory...' : 'Sync EverOS Memory'}
          </button>
          <button
            onClick={onTakeSnapshot}
            disabled={isTakingSnapshot}
            className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-semibold flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
          >
            <Camera className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            {isTakingSnapshot ? 'Saving...' : 'Take Snapshot'}
          </button>
          <button
            id="everos-add-memory-btn"
            onClick={onOpenAddMemory}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/25 flex items-center gap-2 transition-all hover:scale-[1.02] active:scale-[0.98] cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Store Memory
          </button>
          <button
            id="everos-consolidate-now-btn"
            onClick={onTriggerConsolidation}
            disabled={isConsolidating}
            className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-semibold flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 text-emerald-600 dark:text-emerald-400 ${isConsolidating ? 'animate-spin' : ''}`} />
            {isConsolidating ? 'Distilling Skills...' : 'Consolidate Cases'}
          </button>
        </div>
      </div>

      {/* Success Alert Banner */}
      {consolidationSuccess && (
        <div className="mt-4 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2.5 animate-fadeIn">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{consolidationSuccess}</span>
        </div>
      )}

      {/* Real-time Metrics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-6 pt-5 border-t border-slate-200/80 dark:border-slate-800/80">
        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Markdown Files
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {isOffline ? 0 : stats.markdownFiles}
          </div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'Daemon offline' : 'Human-readable .md'}</div>
        </div>

        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            Trajectory Cases
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {isOffline ? 0 : stats.totalCases}
          </div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'Daemon offline' : 'Autonomous runs'}</div>
        </div>

        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Distilled Skills
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {isOffline ? 0 : stats.consolidatedSkills}
          </div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'Daemon offline' : 'Self-evolved'}</div>
        </div>

        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
            LanceDB Vectors
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {isOffline ? 0 : stats.vectorEmbeddings}
          </div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'Daemon offline' : 'Dense embeddings'}</div>
        </div>

        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            mRAG Latency
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">{latencyDisplay}</div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'No live daemon' : '<500ms p95 SLA'}</div>
        </div>

        <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
            Disk Usage
          </div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {isOffline ? '0 MB' : `${stats.diskUsageMb} MB`}
          </div>
          <div className="text-[10px] text-slate-500">{isOffline ? 'Daemon offline' : 'Zero external DB'}</div>
        </div>
      </div>
    </div>
  );
};
