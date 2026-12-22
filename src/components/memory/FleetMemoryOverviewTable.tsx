import React from 'react';
import type { AgentFullConfig, AgentId, AgentInfo } from '../../types';
import { DEFAULT_CONFIGS } from '../../data/defaults';
import { ContainerHealthDot } from '../ContainerHealthDot';
import { getRecommendedEmbeddingCacheMb } from '../EmbeddingCacheSlider';
import { MEMORY_BACKEND_META } from './memoryBackendCatalog';

interface FleetMemoryOverviewTableProps {
  agents: AgentInfo[];
  configs: Record<AgentId, AgentFullConfig>;
  selectedAgentId: AgentId;
  onSelectAgent?: (agentId: AgentId) => void;
}

export const FleetMemoryOverviewTable: React.FC<FleetMemoryOverviewTableProps> = ({
  agents,
  configs,
  selectedAgentId,
  onSelectAgent,
}) => {
  return (
    <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Fleet Memory Matrix</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Live memory backend configuration across every orchestrated agent container.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
              <th className="px-5 py-3 font-medium">Agent</th>
              <th className="px-4 py-3 font-medium">Backend Engine</th>
              <th className="px-4 py-3 font-medium">Storage Path</th>
              <th className="px-4 py-3 font-medium">Endpoint URI</th>
              <th className="px-4 py-3 font-medium text-right">Cache (MB)</th>
              <th className="px-4 py-3 font-medium text-right">Summarize</th>
              <th className="px-4 py-3 font-medium text-right">Max Turns</th>
              <th className="px-5 py-3 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {agents.map((ag) => {
              const st = configs[ag.id]?.storage || DEFAULT_CONFIGS[ag.id]?.storage;
              const meta = MEMORY_BACKEND_META[st?.memoryBackend || 'everos'] || MEMORY_BACKEND_META.everos;
              const isCurrent = ag.id === selectedAgentId;
              return (
                <tr
                  key={ag.id}
                  className={`transition-colors ${
                    isCurrent ? 'bg-indigo-600/10' : 'hover:bg-slate-100/80 dark:hover:bg-slate-900/80'
                  }`}
                >
                  <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <ContainerHealthDot status={ag.status} size="xs" />
                      <span>{ag.name}</span>
                    </span>
                  </td>
                  <td className="px-4 py-3 text-indigo-700 dark:text-indigo-300 font-medium whitespace-nowrap">
                    {meta.label}
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-300">{st?.dbPath || '—'}</td>
                  <td className="px-4 py-3 font-mono text-slate-600 dark:text-slate-400">{st?.vectorDbUrl || 'local'}</td>
                  <td className="px-4 py-3 font-mono tabular-nums text-indigo-700 dark:text-indigo-300 text-right">
                    {st?.embeddingCacheSizeMb ?? getRecommendedEmbeddingCacheMb(ag.id, st?.memoryBackend || 'everos')} MB
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 text-right">
                    {st?.autoSummarizeInterval ?? 25}
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 text-right">
                    {st?.maxHistoryTurns ?? 100}
                  </td>
                  <td className="px-5 py-3 text-right whitespace-nowrap">
                    {onSelectAgent && (
                      <button
                        type="button"
                        onClick={() => onSelectAgent(ag.id)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                          isCurrent
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {isCurrent ? 'Editing' : 'Configure'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
