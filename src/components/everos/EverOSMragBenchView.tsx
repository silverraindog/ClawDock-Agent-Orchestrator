import React from 'react';
import { AlertCircle, Check, Copy, FolderTree, Search, Sliders, Tag } from 'lucide-react';
import type { EverOSMemoryItem } from '../../types';

export interface EverOSMragBenchViewProps {
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  mragAlpha: number;
  setMragAlpha: (a: number) => void;
  isSearching: boolean;
  searchResults: EverOSMemoryItem[];
  searchLatency: number | null;
  selectedMemory: EverOSMemoryItem | null;
  setSelectedMemory: (m: EverOSMemoryItem | null) => void;
  copiedId: string | null;
  isOfflineSample?: boolean;
  onSearch: (queryText?: string) => void;
  onCopyToClipboard: (text: string, id: string) => void;
}

export const EverOSMragBenchView: React.FC<EverOSMragBenchViewProps> = ({
  searchQuery,
  setSearchQuery,
  mragAlpha,
  setMragAlpha,
  isSearching,
  searchResults,
  searchLatency,
  selectedMemory,
  setSelectedMemory,
  copiedId,
  isOfflineSample = false,
  onSearch,
  onCopyToClipboard,
}) => {
  return (
    <div className="space-y-6">
      {isOfflineSample && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs">
          <strong className="font-semibold">Offline Sample:</strong> EverOS daemon is unreachable. Search results reflect local sample records only.
        </div>
      )}
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Search className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Hybrid mRAG Retrieval Bench (BM25 + LanceDB Vectors)
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            Test EverOS contextual recall with real-time scoring. Balanced hybrid retrieval avoids semantic hallucination by combining exact keyword matching with dense embedding cosine similarity.
          </p>
        </div>

        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-600 dark:text-slate-400 absolute left-3.5 top-3" />
            <input
              id="everos-mrag-query-input"
              type="text"
              placeholder="Enter query (e.g. 'Docker socket volume mount permissions', 'Telegram rate limits', 'FastAPI Pydantic v2')..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') onSearch(); }}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:border-indigo-500 font-mono"
            />
          </div>
          <button
            id="everos-mrag-search-btn"
            onClick={() => onSearch()}
            disabled={isSearching}
            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-2 shadow-lg shadow-indigo-600/20 disabled:opacity-50"
          >
            <Search className={`w-3.5 h-3.5 ${isSearching ? 'animate-spin' : ''}`} />
            {isSearching ? 'Searching...' : 'Run mRAG Search'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500 text-[11px]">Quick Tests:</span>
          {[
            'Docker socket and networking bridge',
            'User coding styleguide and TypeScript',
            'ZeroClaw memory optimization under 15MB',
            'Telegram webhook rate limits and retry',
            'PicoClaw RISC-V build flags',
          ].map((preset, idx) => (
            <button
              key={idx}
              onClick={() => {
                setSearchQuery(preset);
                onSearch(preset);
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-300/80 dark:border-slate-700/80 text-[11px] transition-colors"
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Hybrid mRAG Alpha Weight: <span className="font-mono text-indigo-600 dark:text-indigo-400">{mragAlpha.toFixed(2)}</span>
            </span>
            <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
              {Math.round((1 - mragAlpha) * 100)}% BM25 Keywords &bull; {Math.round(mragAlpha * 100)}% LanceDB Vectors
            </span>
          </div>
          <input
            type="range"
            min="0.0"
            max="1.0"
            step="0.05"
            value={mragAlpha}
            onChange={(e) => {
              const val = parseFloat(e.target.value);
              setMragAlpha(val);
              onSearch();
            }}
            className="w-full accent-indigo-500 cursor-pointer"
          />
          <div className="flex justify-between text-[10px] text-slate-500 font-mono">
            <span>0.0 (Pure BM25 Full-Text)</span>
            <span>0.5 (Balanced Hybrid)</span>
            <span>1.0 (Pure Semantic Embeddings)</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 px-1">
            <span>Top Ranked Memory Items ({searchResults.length})</span>
            <span className="font-mono text-emerald-600 dark:text-emerald-400 text-[11px]">
              {searchLatency != null ? `Returned in ${searchLatency}ms` : 'Latency: —'}
            </span>
          </div>

          {searchResults.length === 0 ? (
            <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-2">
              <AlertCircle className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-xs text-slate-600 dark:text-slate-400">No matching memories found for "{searchQuery}".</p>
            </div>
          ) : (
            searchResults.map(mem => (
              <div
                key={mem.id}
                onClick={() => setSelectedMemory(mem)}
                className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                  selectedMemory?.id === mem.id
                    ? 'bg-indigo-50 dark:bg-indigo-950/30 border-indigo-500/50 shadow-md'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">{mem.title}</h4>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 shrink-0">
                    {Math.round((mem.relevanceScore || 0.9) * 100)}% Match
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 mt-2 text-[10px] text-slate-600 dark:text-slate-400 font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    Source: {mem.sourceBot}
                  </span>
                  <span className="text-slate-500">BM25: {Math.round((mem.bm25Score || 0.9) * 100)}%</span>
                  <span className="text-slate-500">&bull;</span>
                  <span className="text-slate-500">Vector: {Math.round((mem.vectorScore || 0.9) * 100)}%</span>
                </div>

                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-2 line-clamp-2">
                  {mem.content.replace(/^#+ .*\n/, '')}
                </p>
              </div>
            ))
          )}
        </div>

        <div className="lg:col-span-7">
          {selectedMemory ? (
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 sticky top-6">
              <div className="flex items-start justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase font-bold tracking-wider bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 border border-slate-300 dark:border-slate-700 inline-block mb-1.5">
                    {selectedMemory.type}
                  </span>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">{selectedMemory.title}</h3>
                  <div className="text-[11px] font-mono text-slate-500 mt-1 flex items-center gap-2">
                    <FolderTree className="w-3 h-3 text-slate-600 dark:text-slate-400" />
                    {selectedMemory.filePath}
                  </div>
                </div>

                <button
                  onClick={() => onCopyToClipboard(selectedMemory.content, selectedMemory.id)}
                  className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors"
                  title="Copy Markdown Content"
                >
                  {copiedId === selectedMemory.id ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed max-h-[380px] overflow-y-auto">
                {selectedMemory.content}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-slate-500" />
                  {(selectedMemory.tags || []).map((tag, i) => (
                    <span key={i} className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-mono">
                      #{tag}
                    </span>
                  ))}
                </div>

                <span className="text-[11px] text-slate-500 font-mono">
                  Accessed {selectedMemory.accessCount} times &bull; Last used: {selectedMemory.lastAccessed}
                </span>
              </div>
            </div>
          ) : (
            <div className="p-12 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
              Select a memory item on the left to preview its Markdown file and vector metadata.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
