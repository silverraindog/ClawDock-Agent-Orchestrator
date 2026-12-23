import React from 'react';
import {
  Activity,
  Brain,
  CheckCircle2,
  LayoutGrid,
  Network,
  Search,
  Sliders,
  Sparkles,
  Table,
  Zap,
} from 'lucide-react';
import type { TreemapGroupBy, VizMode } from './relationshipVizTypes';

export interface EverOSVizMetrics {
  totalLinks: number;
  avgWeight: number;
  totalMemories: number;
  totalTasks: number;
}

export interface EverOSVizControlsBarProps {
  vizMode: VizMode;
  onChangeVizMode: (mode: VizMode) => void;
  isSimulating: boolean;
  onSimulateReinforcement: () => void;
  metrics: EverOSVizMetrics;
  simulationToast: string | null;
  searchQuery: string;
  onChangeSearchQuery: (query: string) => void;
  minWeight: number;
  onChangeMinWeight: (weight: number) => void;
  selectedAgentFilter: string;
  onChangeSelectedAgentFilter: (agentId: string) => void;
  selectedTypeFilter: string;
  onChangeSelectedTypeFilter: (memoryType: string) => void;
  treemapGroupBy: TreemapGroupBy;
  onChangeTreemapGroupBy: (groupBy: TreemapGroupBy) => void;
}

export const EverOSVizControlsBar: React.FC<EverOSVizControlsBarProps> = ({
  vizMode,
  onChangeVizMode,
  isSimulating,
  onSimulateReinforcement,
  metrics,
  simulationToast,
  searchQuery,
  onChangeSearchQuery,
  minWeight,
  onChangeMinWeight,
  selectedAgentFilter,
  onChangeSelectedAgentFilter,
  selectedTypeFilter,
  onChangeSelectedTypeFilter,
  treemapGroupBy,
  onChangeTreemapGroupBy,
}) => {
  return (
    <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30">
              <Network className="w-5 h-5" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              EverOS Memory &amp; Task Relationship Topology
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                D3.js Live Physics
              </span>
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl">
            Interactive force-directed graph and hierarchical treemap visualizing real-time contextual affinity weights connecting stored EverOS Markdown memory chunks to active autonomous agent tasks.
          </p>
        </div>

        {/* Mode Switcher & Simulation Button */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex p-1 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <button
              id="viz-mode-graph"
              type="button"
              onClick={() => onChangeVizMode('graph')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                vizMode === 'graph'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              Force Graph
            </button>

            <button
              id="viz-mode-treemap"
              type="button"
              onClick={() => onChangeVizMode('treemap')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                vizMode === 'treemap'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Treemap Hierarchy
            </button>

            <button
              id="viz-mode-matrix"
              type="button"
              onClick={() => onChangeVizMode('matrix')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                vizMode === 'matrix'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Table className="w-3.5 h-3.5" />
              Affinity Matrix
            </button>
          </div>

          <button
            id="simulate-reinforcement-btn"
            type="button"
            onClick={onSimulateReinforcement}
            disabled={isSimulating}
            className="px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-xs font-semibold flex items-center gap-1.5 transition-all disabled:opacity-50"
          >
            <Zap className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${isSimulating ? 'animate-spin' : ''}`} />
            {isSimulating ? 'Reinforcing...' : 'Simulate Memory Pulse'}
          </button>
        </div>
      </div>

      {/* Real-time Ticker Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-800/80 text-xs">
        <div className="p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="text-slate-600 dark:text-slate-400 text-[11px] flex items-center gap-1.5">
            <Network className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Active Linkages:
          </span>
          <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">{metrics.totalLinks}</span>
        </div>

        <div className="p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="text-slate-600 dark:text-slate-400 text-[11px] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Mean Weight Affinity:
          </span>
          <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-xs">{metrics.avgWeight}%</span>
        </div>

        <div className="p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="text-slate-600 dark:text-slate-400 text-[11px] flex items-center gap-1.5">
            <Brain className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
            Memory Chunks:
          </span>
          <span className="font-mono font-bold text-purple-700 dark:text-purple-300 text-xs">{metrics.totalMemories}</span>
        </div>

        <div className="p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="text-slate-600 dark:text-slate-400 text-[11px] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
            Active Tasks:
          </span>
          <span className="font-mono font-bold text-cyan-700 dark:text-cyan-300 text-xs">{metrics.totalTasks}</span>
        </div>
      </div>

      {/* Simulation Notification */}
      {simulationToast && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2 animate-fadeIn">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{simulationToast}</span>
        </div>
      )}

      {/* Controls, Sliders & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2">
        <div className="md:col-span-4 relative">
          <Search className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Search memories or tasks..."
            value={searchQuery}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
          />
        </div>

        <div className="md:col-span-4 p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <span className="text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap flex items-center gap-1">
            <Sliders className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
            Min Weight: <strong className="text-indigo-700 dark:text-indigo-300 font-mono">{Math.round(minWeight * 100)}%</strong>
          </span>
          <input
            type="range"
            min="0.0"
            max="0.95"
            step="0.05"
            value={minWeight}
            onChange={(e) => onChangeMinWeight(parseFloat(e.target.value))}
            className="w-full accent-indigo-500 cursor-pointer h-1.5"
          />
        </div>

        <div className="md:col-span-2">
          <select
            value={selectedAgentFilter}
            onChange={(e) => onChangeSelectedAgentFilter(e.target.value)}
            className="w-full py-1.5 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 text-xs focus:outline-none focus:border-indigo-500 font-mono"
          >
            <option value="all">All Agents</option>
            <option value="hermes-agent">Hermes Agent</option>
            <option value="zeroclaw">ZeroClaw</option>
            <option value="openclaw">OpenClaw</option>
            <option value="picoclaw">PicoClaw</option>
            <option value="everos-daemon">EverOS Daemon</option>
          </select>
        </div>

        <div className="md:col-span-2">
          {vizMode === 'treemap' ? (
            <select
              value={treemapGroupBy}
              onChange={(e) => onChangeTreemapGroupBy(e.target.value as TreemapGroupBy)}
              className="w-full py-1.5 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-indigo-500/40 text-indigo-700 dark:text-indigo-300 text-xs focus:outline-none font-mono"
            >
              <option value="agent">Group by Agent</option>
              <option value="type">Group by Type</option>
              <option value="task">Group by Task</option>
            </select>
          ) : (
            <select
              value={selectedTypeFilter}
              onChange={(e) => onChangeSelectedTypeFilter(e.target.value)}
              className="w-full py-1.5 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 text-xs focus:outline-none focus:border-indigo-500 font-mono"
            >
              <option value="all">All Memory Types</option>
              <option value="fact">Facts</option>
              <option value="preference">Preferences</option>
              <option value="case">Cases</option>
              <option value="skill">Skills</option>
              <option value="code_snippet">Code Snippets</option>
            </select>
          )}
        </div>
      </div>
    </div>
  );
};
