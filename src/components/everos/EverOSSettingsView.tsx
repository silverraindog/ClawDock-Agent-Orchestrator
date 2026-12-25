import React from 'react';
import { Check, Copy, Database, Sliders } from 'lucide-react';
import type { EverOSConfig, EverosVerificationReport } from '../../types';
import { EverOSHealthVerificationWidget } from './EverOSHealthVerificationWidget';
import { EverOSTomlConfigCard } from './EverOSTomlConfigCard';
import { EverOSMcpInspectorCard } from './EverOSMcpInspectorCard';

const EVEROS_COMPOSE_SNIPPET = `everos:
  image: ghcr.io/silverraindog/everos:0.11.0
  container_name: everos
  restart: unless-stopped
  ports:
    - "8888:8888"
  volumes:
    - /opt/bots/home/everos/data:/data/everos
    # Create before first start: touch /opt/bots/home/everos/everos.toml
    - /opt/bots/home/everos/everos.toml:/data/everos/everos.toml
  environment:
    - EVEROS_PORT=8888
    - EVEROS_STORAGE_DIR=/data/everos
    - EVEROS_ROOT=/data/everos
    - EVEROS_CONFIG_PATH=/data/everos/everos.toml
    - EVEROS_DEFAULT_STORAGE=markdown_sqlite_lancedb
    - EVEROS_HYBRID_MRAG_ALPHA=0.60
  networks:
    - claw-network`;

export interface EverOSSettingsViewProps {
  config: EverOSConfig;
  setConfig: React.Dispatch<React.SetStateAction<EverOSConfig>>;
  isSyncingMemory: boolean;
  onSyncEverOSMemory: () => void;
  onSaveConfig?: () => void;
  isSavingConfig?: boolean;
  saveConfigNotice?: { ok: boolean; text: string } | null;
  apiBase?: string;
  copiedId: string | null;
  onCopyToClipboard: (text: string, id: string) => void;
  verificationReport?: EverosVerificationReport | null;
  isProbingEndpoints?: boolean;
  probeError?: string | null;
  autoProbeEnabled?: boolean;
  onToggleAutoProbe?: () => void;
  onRunVerification?: () => void;
  onOpenGatewayLogs?: () => void;
}

export const EverOSSettingsView: React.FC<EverOSSettingsViewProps> = ({
  config,
  setConfig,
  isSyncingMemory,
  onSyncEverOSMemory,
  onSaveConfig,
  isSavingConfig = false,
  saveConfigNotice = null,
  apiBase,
  copiedId,
  onCopyToClipboard,
  verificationReport = null,
  isProbingEndpoints = false,
  probeError = null,
  autoProbeEnabled = false,
  onToggleAutoProbe,
  onRunVerification,
  onOpenGatewayLogs,
}) => {
  const effectiveApiBase =
    apiBase || `${(config.serverUrl || 'http://everos:8888').replace(/\/+$/, '')}/api/v2`;

  return (
    <div className="space-y-6">
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              EverOS Daemon &amp; Docker Storage Setup
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Proxies live EverOS v2 requests (<code className="font-mono">{effectiveApiBase}</code>) when the EverOS daemon is reachable.
            </p>
          </div>
          {onSaveConfig && (
            <button
              type="button"
              id="everos-save-config-btn"
              onClick={onSaveConfig}
              disabled={isSavingConfig}
              className="shrink-0 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-md shadow-indigo-600/20 transition-all disabled:opacity-50 cursor-pointer"
            >
              {isSavingConfig ? 'Saving & Reconnecting...' : 'Save & Reconnect'}
            </button>
          )}
        </div>

        {saveConfigNotice && (
          <div
            className={`p-3 rounded-xl text-xs border ${
              saveConfigNotice.ok
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
            }`}
          >
            {saveConfigNotice.text}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">EverOS Server URL</label>
            <input
              type="text"
              value={config.serverUrl}
              onChange={(e) => setConfig((prev) => ({ ...prev, serverUrl: e.target.value }))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-200 text-xs font-mono"
            />
            <span className="text-[10px] text-slate-500">Base URL (e.g. http://everos:8888 &rarr; probes /health and proxies /api/v2/*)</span>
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
              Triggers live EverOS OME/cascade sync and flushes local snapshot state into{' '}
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

      <EverOSTomlConfigCard
        copiedId={copiedId}
        onCopyToClipboard={onCopyToClipboard}
      />

      <EverOSMcpInspectorCard />

      {onRunVerification && onToggleAutoProbe && (
        <EverOSHealthVerificationWidget
          serverUrl={config.serverUrl}
          apiBase={effectiveApiBase}
          report={verificationReport}
          isProbing={isProbingEndpoints}
          probeError={probeError}
          autoProbeEnabled={autoProbeEnabled}
          onToggleAutoProbe={onToggleAutoProbe}
          onRunVerification={onRunVerification}
          onOpenGatewayLogs={onOpenGatewayLogs}
        />
      )}
    </div>
  );
};
