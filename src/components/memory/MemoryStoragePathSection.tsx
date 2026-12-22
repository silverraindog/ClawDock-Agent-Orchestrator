import React from 'react';
import { Network, Server } from 'lucide-react';
import type { AgentFullConfig, AgentId } from '../../types';

export interface MemoryStoragePathSectionProps {
  agentId: AgentId;
  config: AgentFullConfig;
  onUpdateStorage: (storage: AgentFullConfig['storage']) => void;
}

export const MemoryStoragePathSection: React.FC<MemoryStoragePathSectionProps> = ({
  agentId,
  config,
  onUpdateStorage,
}) => {
  const storage = config.storage || {
    memoryBackend: 'everos',
    dbPath: `/data/everos/memories/${agentId}`,
    vectorDbUrl: 'http://everos:8080',
    embeddingCacheSizeMb: 256,
  };

  return (
    <div
      data-testid="memory-storage-path-section"
      className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4 shadow-sm"
    >
      <div className="flex items-center gap-2.5">
        <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 dark:text-indigo-400">
          <Server className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
            Hybrid mRAG &amp; Storage Path Configuration
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Configure VectorDB URL, SQLite path, and embedding cache allocation for [{agentId}].
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="space-y-1.5">
          <label className="font-semibold text-slate-700 dark:text-slate-300 block">
            Memory Backend Engine:
          </label>
          <select
            aria-label="Memory Backend Engine"
            value={storage.memoryBackend || 'everos'}
            onChange={(e) =>
              onUpdateStorage({
                ...storage,
                memoryBackend: e.target.value as AgentFullConfig['storage']['memoryBackend'],
              })
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200"
          >
            <option value="everos">EverOS Hybrid mRAG (Default)</option>
            <option value="sqlite">SQLite Vector Local</option>
            <option value="qdrant">Qdrant Vector Cluster</option>
            <option value="chroma">Chroma DB Service</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold text-slate-700 dark:text-slate-300 block">
            Vector DB Endpoint URL:
          </label>
          <input
            type="text"
            value={storage.vectorDbUrl || 'http://everos:8080'}
            onChange={(e) =>
              onUpdateStorage({
                ...storage,
                vectorDbUrl: e.target.value.trim(),
              })
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 font-mono"
            placeholder="http://everos:8080"
          />
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold text-slate-700 dark:text-slate-300 block">
            Database Storage Path:
          </label>
          <input
            type="text"
            value={storage.dbPath || `/data/everos/memories/${agentId}`}
            onChange={(e) =>
              onUpdateStorage({
                ...storage,
                dbPath: e.target.value.trim(),
              })
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 font-mono"
          />
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold text-slate-700 dark:text-slate-300 block">
            Embedding Cache Size (MB):
          </label>
          <input
            type="number"
            min={32}
            max={4096}
            value={storage.embeddingCacheSizeMb ?? 256}
            onChange={(e) =>
              onUpdateStorage({
                ...storage,
                embeddingCacheSizeMb: Number.parseInt(e.target.value, 10) || 256,
              })
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 font-mono tabular-nums"
          />
        </div>
      </div>
    </div>
  );
};

export default MemoryStoragePathSection;
