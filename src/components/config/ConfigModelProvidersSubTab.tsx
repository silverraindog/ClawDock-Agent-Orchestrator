import React from 'react';
import {
  Zap,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Key,
  Eye,
  EyeOff,
  Terminal,
} from 'lucide-react';
import type { AgentFullConfig, AgentId, LLMProvider, ReasoningEffort } from '../../types';
import { DEFAULT_PROVIDER_MODELS, type ModelOptionItem } from '../../utils/apiBridge';
import { VALID_PROVIDERS } from '../../utils/configValidator';

interface ConfigModelProvidersSubTabProps {
  agentId: AgentId;
  safeConfig: AgentFullConfig;
  availableModels: ModelOptionItem[];
  modelAdvisory?: string;
  isProbingModels: boolean;
  showApiKey: boolean;
  cliCommandInput: string;
  connectionStatus?: { status: string; message: string } | null;
  onChangeConfig: (cfg: AgentFullConfig) => void;
  updateModelField: <K extends keyof AgentFullConfig['model']>(
    field: K,
    value: AgentFullConfig['model'][K]
  ) => void;
  onProbeLiveModels: () => void;
  onTestConnection?: (provider?: string, apiKey?: string, baseUrl?: string) => void;
  onClearProbedModels: () => void;
  onToggleShowApiKey: () => void;
  onChangeCliCommandInput: (value: string) => void;
  onExecuteCommand?: (command: string) => void;
}

export const ConfigModelProvidersSubTab: React.FC<ConfigModelProvidersSubTabProps> = ({
  agentId,
  safeConfig,
  availableModels,
  modelAdvisory,
  isProbingModels,
  showApiKey,
  cliCommandInput,
  connectionStatus,
  onChangeConfig,
  updateModelField,
  onProbeLiveModels,
  onTestConnection,
  onClearProbedModels,
  onToggleShowApiKey,
  onChangeCliCommandInput,
  onExecuteCommand,
}) => {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Zap className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Primary Model &amp; Provider Endpoint
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onProbeLiveModels}
              disabled={isProbingModels}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 border border-slate-300 dark:border-slate-700 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isProbingModels ? 'animate-spin' : ''}`} />
              <span>Probe Models</span>
            </button>
            {onTestConnection && (
              <button
                type="button"
                onClick={() =>
                  onTestConnection(
                    safeConfig.model.provider,
                    safeConfig.model.apiKey,
                    safeConfig.model.baseUrl
                  )
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Test Connection</span>
              </button>
            )}
          </div>
        </div>

        {connectionStatus && connectionStatus.status !== 'disconnected' && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
              connectionStatus.status === 'connected'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : connectionStatus.status === 'testing'
                  ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-500/30 text-amber-700 dark:text-amber-300'
                  : 'bg-rose-50 dark:bg-rose-950/30 border-rose-500/30 text-rose-700 dark:text-rose-300'
            }`}
          >
            {connectionStatus.status === 'connected' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{connectionStatus.message}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              LLM Provider
            </label>
            <select
              value={safeConfig.model.provider}
              onChange={(e) => {
                const nextProv = e.target.value as LLMProvider;
                const defaultModels = DEFAULT_PROVIDER_MODELS[nextProv] || [];
                const firstModel = defaultModels[0]?.value || safeConfig.model.model;
                onChangeConfig({
                  ...safeConfig,
                  model: {
                    ...safeConfig.model,
                    provider: nextProv,
                    model: firstModel,
                  },
                });
                onClearProbedModels();
              }}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            >
              {VALID_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Model Preset &amp; Specifications
            </label>
            <select
              value={
                availableModels.some((m) => m.value === safeConfig.model.model)
                  ? safeConfig.model.model
                  : '__custom__'
              }
              onChange={(e) => {
                if (e.target.value !== '__custom__') {
                  const selected = availableModels.find((m) => m.value === e.target.value);
                  const updates: Partial<AgentFullConfig['model']> = { model: e.target.value };
                  if (selected?.contextWindow) {
                    updates.contextWindow = selected.contextWindow;
                  }
                  onChangeConfig({
                    ...safeConfig,
                    model: {
                      ...safeConfig.model,
                      ...updates,
                    },
                  });
                }
              }}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500 mb-2.5"
            >
              {availableModels.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label} {m.modelSize ? `• ${m.modelSize}` : ''} {m.contextWindow ? `• ${Math.round(m.contextWindow / 1000)}k ctx` : ''}
                </option>
              ))}
              <option value="__custom__">Custom Model Identifier...</option>
            </select>

            {(() => {
              const activeMeta = availableModels.find((m) => m.value === safeConfig.model.model);
              return (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                      <span>Specifications for</span>
                      <span className="font-mono text-indigo-600 dark:text-indigo-400">{safeConfig.model.model}</span>
                    </div>
                    {activeMeta?.modelSize && (
                      <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-mono text-[11px] border border-indigo-200 dark:border-indigo-800">
                        Size / RAM: {activeMeta.modelSize}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
                    <div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 block mb-0.5 font-medium">Context Length:</span>
                      <span className="font-mono text-slate-900 dark:text-white font-semibold">
                        {activeMeta?.contextWindow ? `${activeMeta.contextWindow.toLocaleString()} tokens` : `${safeConfig.model.contextWindow.toLocaleString()} tokens`}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 block mb-0.5 font-medium">Supported Features:</span>
                      <div className="flex flex-wrap gap-1">
                        {activeMeta?.supportedFeatures && activeMeta.supportedFeatures.length > 0 ? (
                          activeMeta.supportedFeatures.map((feat) => (
                            <span key={feat} className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-medium">
                              {feat}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500 italic text-[11px]">Standard API / Custom capabilities</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Active Model Identifier
            </label>
            <input
              type="text"
              value={safeConfig.model.model}
              onChange={(e) => updateModelField('model', e.target.value)}
              placeholder="e.g. gemma4-soul:latest or claude-3-7-sonnet"
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            />
            {modelAdvisory && (
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">{modelAdvisory}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Base URL / Endpoint
            </label>
            <input
              type="text"
              value={safeConfig.model.baseUrl || ''}
              onChange={(e) => updateModelField('baseUrl', e.target.value)}
              placeholder="http://192.168.1.49:11434"
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              API Key
            </label>
            <div className="relative">
              <Key className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
              <input
                type={showApiKey ? 'text' : 'password'}
                value={safeConfig.model.apiKey || ''}
                onChange={(e) => updateModelField('apiKey', e.target.value)}
                placeholder="ollama or env:API_KEY"
                className="w-full pl-8 pr-9 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={onToggleShowApiKey}
                className="absolute right-2.5 top-2 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Sampling & Inference Parameters */}
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Inference Hyperparameters</h3>

        <div>
          <div className="flex justify-between text-xs mb-1">
            <span className="text-slate-600 dark:text-slate-400">Temperature</span>
            <span className="font-mono text-indigo-700 dark:text-indigo-300">{safeConfig.model.temperature}</span>
          </div>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={safeConfig.model.temperature}
            onChange={(e) => updateModelField('temperature', parseFloat(e.target.value))}
            className="w-full accent-indigo-500"
          />
        </div>

        <div>
          <div className="flex justify-between text-xs mb-1">
            <span className="text-slate-600 dark:text-slate-400">Top P</span>
            <span className="font-mono text-indigo-700 dark:text-indigo-300">{safeConfig.model.topP}</span>
          </div>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={safeConfig.model.topP}
            onChange={(e) => updateModelField('topP', parseFloat(e.target.value))}
            className="w-full accent-indigo-500"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Reasoning Effort
          </label>
          <select
            value={safeConfig.model.reasoningEffort}
            onChange={(e) => updateModelField('reasoningEffort', e.target.value as ReasoningEffort)}
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
          >
            {(['none', 'low', 'medium', 'high', 'extended'] as ReasoningEffort[]).map((r) => (
              <option key={r} value={r}>
                {r.toUpperCase()}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Max Tokens</label>
            <input
              type="number"
              value={safeConfig.model.maxTokens}
              onChange={(e) => updateModelField('maxTokens', parseInt(e.target.value, 10) || 4096)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Context Window</label>
            <input
              type="number"
              value={safeConfig.model.contextWindow}
              onChange={(e) => updateModelField('contextWindow', parseInt(e.target.value, 10) || 128000)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>
        </div>

        {onExecuteCommand && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Quick Container CLI Exec</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cliCommandInput}
                onChange={(e) => onChangeCliCommandInput(e.target.value)}
                placeholder={
                  agentId === 'zeroclaw'
                    ? 'e.g. zeroclaw status'
                    : agentId === 'openclaw'
                      ? 'e.g. openclaw status'
                      : agentId === 'picoclaw'
                        ? 'e.g. picoclaw status'
                        : 'e.g. hermes config'
                }
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => {
                  if (cliCommandInput.trim()) {
                    onExecuteCommand(cliCommandInput.trim());
                    onChangeCliCommandInput('');
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                Run
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
