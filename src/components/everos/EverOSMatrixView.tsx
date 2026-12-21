import React from 'react';
import { Activity, ArrowRight, Bot, Brain, HardDrive, Zap } from 'lucide-react';
import type { AgentId, EverOSConfig, EverOSMemoryItem, EverOSSkillItem } from '../../types';

export interface EverOSMatrixViewProps {
  config: EverOSConfig;
  setConfig: React.Dispatch<React.SetStateAction<EverOSConfig>>;
  botsList: { id: AgentId; name: string; framework: string; iconClass: string }[];
  memories: EverOSMemoryItem[];
  skills: EverOSSkillItem[];
  toggleBotSync: (agentId: AgentId) => void;
  onOpenAgentConfig?: (agentId: AgentId) => void;
}

export const EverOSMatrixView: React.FC<EverOSMatrixViewProps> = ({
  config,
  setConfig,
  botsList,
  memories,
  skills,
  toggleBotSync,
  onOpenAgentConfig,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Brain className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Shared Digital Brain Matrix
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Every bot reads and writes to the common EverOS persistent memory layer inside <code className="text-indigo-700 dark:text-indigo-300">/data/everos</code>.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-600 dark:text-slate-400">Global Shared Namespace:</span>
          <button
            id="everos-shared-namespace-toggle"
            onClick={() => setConfig(prev => ({ ...prev, sharedNamespace: !prev.sharedNamespace }))}
            className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
              config.sharedNamespace
                ? 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/40'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
            }`}
          >
            {config.sharedNamespace ? 'Enabled (Global Cross-Agent Memory)' : 'Partitioned (Per-Bot Isolation)'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {botsList.map(bot => {
          const sync = config.botSync[bot.id] || {
            enabled: true,
            namespace: 'global',
            autoRecordCases: true,
            mragInjection: true,
            maxContextTokens: 2048,
          };

          const botMemoriesCount = memories.filter(m => m.sourceBot === bot.id).length;
          const botSkillsCount = skills.filter(s => s.sourceBot === bot.id).length;

          return (
            <div
              key={bot.id}
              className={`p-5 rounded-2xl border transition-all ${
                sync.enabled
                  ? 'bg-white/90 dark:bg-slate-900/90 border-slate-200 dark:border-slate-800 hover:border-indigo-500/40'
                  : 'bg-white/75 dark:bg-slate-900/40 border-slate-200/60 dark:border-slate-800/60 opacity-70'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 flex items-center justify-center font-mono font-bold text-sm text-indigo-600 dark:text-indigo-400">
                    <Bot className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      {bot?.name || bot?.id}
                      <span className="text-[10px] font-mono font-normal px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700">
                        {bot.id}
                      </span>
                    </h4>
                    <div className="text-xs text-slate-600 dark:text-slate-400">{bot.framework}</div>
                  </div>
                </div>

                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sync.enabled}
                    onChange={() => toggleBotSync(bot.id)}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-slate-100 dark:bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
                </label>
              </div>

              <div className="mt-4 pt-4 border-t border-slate-200/80 dark:border-slate-800/80 grid grid-cols-2 gap-3 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400 block">Memories Contributed</span>
                  <span className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 block">{botMemoriesCount} files</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400 block">Distilled Skills</span>
                  <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400 mt-0.5 block">{botSkillsCount} procedural</span>
                </div>
              </div>

              <div className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between p-2 rounded-lg bg-slate-50/75 dark:bg-slate-950/40">
                  <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    Record Execution Trajectories (Cases)
                  </span>
                  <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">Active</span>
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-slate-50/75 dark:bg-slate-950/40">
                  <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    Hybrid mRAG Context Injection
                  </span>
                  <span className="text-[11px] font-mono text-indigo-700 dark:text-indigo-300">sub-350ms</span>
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-slate-50/75 dark:bg-slate-950/40">
                  <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <HardDrive className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                    Container Storage Mount
                  </span>
                  <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400">/data/everos</span>
                </div>
              </div>

              {onOpenAgentConfig && (
                <button
                  onClick={() => onOpenAgentConfig(bot.id)}
                  className="w-full mt-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  Configure {bot?.name || bot?.id} Storage Settings
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
