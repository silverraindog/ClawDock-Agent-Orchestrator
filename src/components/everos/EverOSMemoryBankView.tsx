import React from 'react';
import { Check, Copy, Network, Trash2 } from 'lucide-react';
import type { EverOSMemoryItem } from '../../types';

export interface EverOSMemoryBankViewProps {
  memories: EverOSMemoryItem[];
  filterType: string;
  setFilterType: (t: string) => void;
  filterBot: string;
  setFilterBot: (b: string) => void;
  copiedId: string | null;
  isOfflineSample?: boolean;
  onCopyToClipboard: (text: string, id: string) => void;
  onDeleteMemory: (id: string) => void;
  onOpenGraph: () => void;
}

export const EverOSMemoryBankView: React.FC<EverOSMemoryBankViewProps> = ({
  memories,
  filterType,
  setFilterType,
  filterBot,
  setFilterBot,
  copiedId,
  isOfflineSample = false,
  onCopyToClipboard,
  onDeleteMemory,
  onOpenGraph,
}) => {
  return (
    <div className="space-y-5">
      {isOfflineSample && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-center justify-between gap-2">
          <span>
            <strong className="font-semibold">Offline Sample:</strong> EverOS daemon is unreachable. Showing local sample records until live sync resumes.
          </span>
        </div>
      )}

      {/* Controls Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">Type:</span>
          {['all', 'fact', 'preference', 'case', 'skill', 'code_snippet'].map((t) => (
            <button
              key={t}
              onClick={() => setFilterType(t)}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono capitalize transition-colors cursor-pointer ${
                filterType === t
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">Author:</span>
          {['all', 'hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw', 'user'].map((b) => (
            <button
              key={b}
              onClick={() => setFilterBot(b)}
              className={`px-2 py-1 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                filterBot === b
                  ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white'
                  : 'bg-slate-100/80 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {b}
            </button>
          ))}
        </div>
      </div>

      {/* Memory Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {memories.map((mem) => (
          <div
            key={mem.id}
            className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/40 transition-all flex flex-col justify-between space-y-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase font-bold tracking-wider bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 border border-slate-300 dark:border-slate-700">
                  {mem.type}
                </span>
                <span className="text-[10px] font-mono text-slate-500">By {mem.sourceBot}</span>
              </div>

              <h4 className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">{mem.title}</h4>

              <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-3 leading-relaxed">
                {mem.content.replace(/^#+ .*\n/, '')}
              </p>
            </div>

            <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
              <span className="font-mono text-[10px] truncate max-w-[150px]">{mem.filePath}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={onOpenGraph}
                  className="text-slate-600 dark:text-slate-400 hover:text-cyan-600 dark:hover:text-cyan-400 transition-colors p-1 cursor-pointer"
                  title="View memory in D3 Graph / Treemap"
                >
                  <Network className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => onCopyToClipboard(mem.content, mem.id)}
                  className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors p-1 cursor-pointer"
                  title="Copy content"
                >
                  {copiedId === mem.id ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={() => onDeleteMemory(mem.id)}
                  className="text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors p-1 cursor-pointer"
                  title="Delete memory"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
