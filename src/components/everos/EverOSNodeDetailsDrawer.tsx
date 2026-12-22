import React from 'react';
import { X } from 'lucide-react';
import type { AgentTaskItem, EverOSMemoryItem, MemoryTaskRelationship } from '../../types';
import type { D3GraphNode } from './relationshipVizTypes';
import { isMemoryNodeData } from './relationshipVizUtils';

export interface EverOSNodeDetailsDrawerProps {
  selectedNode: D3GraphNode;
  activeRelationships: MemoryTaskRelationship[];
  activeTasks: AgentTaskItem[];
  activeMemories: EverOSMemoryItem[];
  onClose: () => void;
}

export const EverOSNodeDetailsDrawer: React.FC<EverOSNodeDetailsDrawerProps> = ({
  selectedNode,
  activeRelationships,
  activeTasks,
  activeMemories,
  onClose,
}) => {
  const memoryData = isMemoryNodeData(selectedNode.data) ? selectedNode.data : null;
  const taskData = !memoryData ? selectedNode.data : null;

  return (
    <div className="lg:col-span-4 p-5 rounded-2xl border border-indigo-500/40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-2xl space-y-4 animate-fadeIn">
      <div className="flex items-start justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase font-bold tracking-wider bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 inline-block">
            {selectedNode.type === 'memory'
              ? `Memory Chunk (${selectedNode.categoryOrType})`
              : 'Autonomous Agent Task'}
          </span>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">{selectedNode.title}</h4>
          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
            {selectedNode.subtitle}
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close node inspector"
          className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {selectedNode.type === 'memory' && memoryData && (
        <div className="space-y-3">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs space-y-2">
            <div className="text-slate-600 dark:text-slate-400 text-[11px]">Storage File:</div>
            <div className="text-indigo-700 dark:text-indigo-300 text-[11px] break-all">
              {memoryData.filePath}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed max-h-[160px] overflow-y-auto">
            {memoryData.content}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono flex items-center justify-between">
              <span>Connected Agent Tasks:</span>
              <span className="text-indigo-600 dark:text-indigo-400 text-[11px]">Relationship Weight</span>
            </div>

            {activeRelationships
              .filter((r) => r.memoryId === selectedNode.id)
              .map((rel) => {
                const t = activeTasks.find((task) => task.id === rel.taskId);
                if (!t) return null;
                return (
                  <div
                    key={rel.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900 dark:text-white text-[11px]">{t.title}</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        {Math.round(rel.weight * 100)}%
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-tight">{rel.reason}</p>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {selectedNode.type === 'task' && taskData && (
        <div className="space-y-3">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs space-y-2">
            <div className="text-slate-600 dark:text-slate-400 text-[11px]">Task Description:</div>
            <p className="text-slate-800 dark:text-slate-200 leading-relaxed text-xs">
              {taskData.description}
            </p>
            <div className="flex items-center gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-[10px] text-slate-600 dark:text-slate-400">
              <span>
                Status: <strong className="text-emerald-600 dark:text-emerald-400">{taskData.status}</strong>
              </span>
              <span>&bull;</span>
              <span>Started: {taskData.startedAt}</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono flex items-center justify-between">
              <span>Associated Memory Chunks:</span>
              <span className="text-indigo-600 dark:text-indigo-400 text-[11px]">Affinity</span>
            </div>

            {activeRelationships
              .filter((r) => r.taskId === selectedNode.id)
              .map((rel) => {
                const m = activeMemories.find((mem) => mem.id === rel.memoryId);
                if (!m) return null;
                return (
                  <div
                    key={rel.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900 dark:text-white text-[11px] line-clamp-1">
                        {m.title}
                      </span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        {Math.round(rel.weight * 100)}%
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-tight">{rel.reason}</p>
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
};
