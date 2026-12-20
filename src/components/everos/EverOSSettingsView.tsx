import React from 'react';
import { Check, Copy, Database, Sliders } from 'lucide-react';
import type { EverOSConfig } from '../../types';

const EVEROS_COMPOSE_SNIPPET = `everos:
  image: evermind/everos-server:latest
  container_name: everos
  restart: unless-stopped
  ports:
    - "8888:8888"
  volumes:
    - ./data/everos:/data/everos
    - ./workspace:/workspace:ro
  environment:
    - EVEROS_PORT=8888
    - EVEROS_STORAGE_DIR=/data/everos
    - EVEROS_DEFAULT_STORAGE=markdown_sqlite_lancedb
    - EVEROS_HYBRID_MRAG_ALPHA=0.60
  networks:
    - claw-network`;

export interface EverOSSettingsViewProps {
  config: EverOSConfig;
  setConfig: React.Dispatch<React.SetStateAction<EverOSConfig>>;
  isSyncingMemory: boolean;
  onSyncEverOSMemory: () => void;
  copiedId: string | null;
  onCopyToClipboard: (text: string, id: string) => void;
}

export const EverOSSettingsView: React.FC<EverOSSettingsViewProps> = ({
  config,
  setConfig,
  isSyncingMemory,
  onSyncEverOSMemory,
  copiedId,
  onCopyToClipboard,
}) => {
  return (
    <div className="space-y-6">
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <Sliders className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          EverOS Daemon &amp; Docker Storage Setup
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          The EverOS runtime daemon connects directly into the containerized stack alongside Hermes, ZeroClaw, OpenClaw, and PicoClaw.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">EverOS Server URL</label>
            <input
              type="text"
              value={config.serverUrl}
              onChange={(e) => setConfig((prev) => ({ ...prev, serverUrl: e.target.value }))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
            />
            <span className="text-[10px] text-slate-500">Internal Docker DNS hostname: http://everos:8888</span>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Storage Directory</label>
            <input
              type="text"
              value={config.storagePath}
              onChange={(e) => setConfig((prev) => ({ ...prev, storagePath: e.target.value }))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
            />
            <span className="text-[10px] text-slate-500">Mounted volume: ./data/everos:/data/everos</span>
          </div>
        </div>

        {/* Manual Sync Vector Memory Action Box */}
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-500/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Container &ndash; Host Storage Vector Memory Sync
            </div>
            <p className="text-[11px] text-slate-700 dark:text-slate-300">
              Flushes in-memory LanceDB vector embeddings and SQLite BM25 indices directly into the host persistent mount{' '}
              <code className="text-emerald-700 dark:text-emerald-300 font-mono">./data/everos</code>.
            </p>
          </div>
          <button
            type="button"
            id="everos-config-sync-memory-btn"
            onClick={onSyncEverOSMemory}
            disabled={isSyncingMemory}
            className="shrink-0 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md shadow-emerald-600/20 flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
          >
            <Database className={`w-3.5 h-3.5 ${isSyncingMemory ? 'animate-spin' : ''}`} />
            {isSyncingMemory ? 'Consolidating...' : 'Sync EverOS Memory'}
          </button>
        </div>

        {/* Docker compose snippet */}
        <div className="pt-3 space-y-2">
          <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center justify-between">
            <span>Docker Compose Service Definition:</span>
            <button
              type="button"
              onClick={() => onCopyToClipboard(EVEROS_COMPOSE_SNIPPET, 'compose')}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 dark:hover:text-indigo-300 flex items-center gap-1 font-mono cursor-pointer"
            >
              {copiedId === 'compose' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy YAML
            </button>
          </span>
          <pre className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-indigo-700 dark:text-indigo-300 font-mono overflow-x-auto">
            {EVEROS_COMPOSE_SNIPPET}
          </pre>
        </div>
      </div>
    </div>
  );
};
