import React from 'react';
import { Database, Plus, Trash2 } from 'lucide-react';
import type { AgentFullConfig, AgentId, MemoryBackend, SandboxMode } from '../../types';
import { VALID_MEMORY_BACKENDS, VALID_SANDBOX_MODES } from '../../utils/configValidator';

type SystemPreset = AgentFullConfig['system']['preset'];

interface ConfigSystemStorageSubTabProps {
  agentId: AgentId;
  safeConfig: AgentFullConfig;
  customEnvKey: string;
  customEnvVal: string;
  onChangeConfig: (cfg: AgentFullConfig) => void;
  onOpenMemoryBackend: () => void;
  onChangeCustomEnvKey: (value: string) => void;
  onChangeCustomEnvVal: (value: string) => void;
}

export const ConfigSystemStorageSubTab: React.FC<ConfigSystemStorageSubTabProps> = ({
  agentId,
  safeConfig,
  customEnvKey,
  customEnvVal,
  onChangeConfig,
  onOpenMemoryBackend,
  onChangeCustomEnvKey,
  onChangeCustomEnvVal,
}) => {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Persona &amp; System Prompt</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Agent Name</label>
            <input
              type="text"
              value={safeConfig.system.agentName}
              onChange={(e) =>
                onChangeConfig({
                  ...safeConfig,
                  system: { ...safeConfig.system, agentName: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Persona Preset</label>
            <select
              value={safeConfig.system.preset}
              onChange={(e) =>
                onChangeConfig({
                  ...safeConfig,
                  system: { ...safeConfig.system, preset: e.target.value as SystemPreset },
                })
              }
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            >
              <option value="engineer">Engineer</option>
              <option value="researcher">Researcher</option>
              <option value="devops">DevOps</option>
              <option value="edge_assistant">Edge Assistant</option>
              <option value="custom">Custom</option>
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">System Instructions</label>
          <textarea
            rows={5}
            value={safeConfig.system.systemPrompt}
            onChange={(e) =>
              onChangeConfig({
                ...safeConfig,
                system: { ...safeConfig.system, systemPrompt: e.target.value },
              })
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-800 dark:text-slate-200 font-mono"
          />
        </div>
      </div>

      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <Database className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Sandbox Security &amp; Memory Storage
        </h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Sandbox Mode</label>
            <select
              value={safeConfig.security.sandboxMode}
              onChange={(e) =>
                onChangeConfig({
                  ...safeConfig,
                  security: { ...safeConfig.security, sandboxMode: e.target.value as SandboxMode },
                })
              }
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            >
              {VALID_SANDBOX_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs text-slate-600 dark:text-slate-400">Memory Backend</label>
              <button
                type="button"
                onClick={onOpenMemoryBackend}
                className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 underline cursor-pointer"
              >
                Open Memory Backend
              </button>
            </div>
            <select
              value={safeConfig.storage.memoryBackend}
              onChange={(e) =>
                onChangeConfig({
                  ...safeConfig,
                  storage: { ...safeConfig.storage, memoryBackend: e.target.value as MemoryBackend },
                })
              }
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            >
              {VALID_MEMORY_BACKENDS.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-slate-400">
              <span className="truncate">{safeConfig.storage.dbPath || `/data/everos/memories/${agentId}`}</span>
              {safeConfig.storage.embeddingCacheSizeMb !== undefined && (
                <span className="text-indigo-700 dark:text-indigo-300 shrink-0 ml-2">
                  {safeConfig.storage.embeddingCacheSizeMb} MB cache
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Environment Variables</label>
          <div className="space-y-1.5 max-h-36 overflow-y-auto">
            {Object.entries(safeConfig.customEnv || {}).map(([k, v]) => (
              <div key={k} className="flex items-center gap-2 text-xs font-mono">
                <span className="px-2 py-1 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-indigo-700 dark:text-indigo-300 flex-1 truncate">
                  {k}={v}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const nextEnv = { ...(safeConfig.customEnv || {}) };
                    delete nextEnv[k];
                    onChangeConfig({ ...safeConfig, customEnv: nextEnv });
                  }}
                  className="p-1 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={customEnvKey}
              onChange={(e) => onChangeCustomEnvKey(e.target.value)}
              placeholder="VAR_NAME"
              className="w-1/3 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
            />
            <input
              type="text"
              value={customEnvVal}
              onChange={(e) => onChangeCustomEnvVal(e.target.value)}
              placeholder="value"
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
            />
            <button
              type="button"
              onClick={() => {
                if (customEnvKey.trim()) {
                  onChangeConfig({
                    ...safeConfig,
                    customEnv: { ...(safeConfig.customEnv || {}), [customEnvKey.trim()]: customEnvVal },
                  });
                  onChangeCustomEnvKey('');
                  onChangeCustomEnvVal('');
                }
              }}
              className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
