import React from 'react';
import { Table } from 'lucide-react';
import type { AgentTaskItem, EverOSMemoryItem } from '../../types';
import type { D3GraphLink, D3GraphNode } from './relationshipVizTypes';
import { getLinkEndpointId, getMemoryTypeColor } from './relationshipVizUtils';

export interface EverOSAffinityMatrixTableProps {
  links: D3GraphLink[];
  memories: EverOSMemoryItem[];
  tasks: AgentTaskItem[];
  onSelectMemoryNode: (node: D3GraphNode) => void;
}

export const EverOSAffinityMatrixTable: React.FC<EverOSAffinityMatrixTableProps> = ({
  links,
  memories,
  tasks,
  onSelectMemoryNode,
}) => {
  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden shadow-2xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-bold text-slate-900 dark:text-white font-mono flex items-center gap-2">
          <Table className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Memory &harr; Task Relationship Affinity Matrix ({links.length} Active Linkages)
        </h4>
        <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
          Sorted by weight coefficient
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800/80">
        <table className="w-full text-left text-xs font-mono">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 text-[11px]">
              <th className="py-2.5 px-3">Memory Chunk</th>
              <th className="py-2.5 px-3">Type</th>
              <th className="py-2.5 px-3">Target Agent Task</th>
              <th className="py-2.5 px-3">Agent</th>
              <th className="py-2.5 px-3">Relationship Weight</th>
              <th className="py-2.5 px-3">Reason / Context</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
            {links.map((link) => {
              const mem = memories.find((m) => m.id === getLinkEndpointId(link.source));
              const task = tasks.find((t) => t.id === getLinkEndpointId(link.target));
              if (!mem || !task) return null;

              const weightPct = Math.round(link.weight * 100);

              return (
                <tr
                  key={link.id}
                  onClick={() =>
                    onSelectMemoryNode({
                      id: mem.id,
                      type: 'memory',
                      title: mem.title,
                      subtitle: `Connected to task: ${task.title}`,
                      categoryOrType: mem.type,
                      agentId: task.agentId,
                      weight: link.weight,
                      data: mem,
                      color: getMemoryTypeColor(mem.type),
                      radius: 20,
                      linkCount: 1,
                    })
                  }
                  className="hover:bg-slate-100/50 dark:hover:bg-slate-900/50 cursor-pointer transition-colors"
                >
                  <td className="py-2.5 px-3 text-slate-900 dark:text-white font-semibold line-clamp-1 max-w-[200px]">
                    {mem.title}
                  </td>
                  <td className="py-2.5 px-3">
                    <span className="px-2 py-0.5 rounded text-[10px] uppercase font-bold bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 border border-slate-300 dark:border-slate-700">
                      {mem.type}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 line-clamp-1 max-w-[220px]">
                    {task.title}
                  </td>
                  <td className="py-2.5 px-3">
                    <span className="px-2 py-0.5 rounded text-[10px] bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                      {task.agentId}
                    </span>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="flex items-center gap-2">
                      <div className="w-16 bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-blue-500 to-emerald-400 rounded-full"
                          style={{ width: `${weightPct}%` }}
                        />
                      </div>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400 text-[11px]">{weightPct}%</span>
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 text-[11px] max-w-[260px] truncate">
                    {link.reason}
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
