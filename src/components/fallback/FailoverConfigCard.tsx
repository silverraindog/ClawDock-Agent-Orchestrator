import React from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { FallbackConfig } from '../../types';
import { FALLBACK_PROVIDER_OPTIONS } from './fallbackCatalog';

export interface FallbackTestResult {
  status: 'untested' | 'testing' | 'connected' | 'failed';
  message?: string;
  latencyMs?: number;
  modelCount?: number;
}

export interface FailoverConfigCardProps {
  fallbackConfig: FallbackConfig;
  showFallbackApiKey: boolean;
  onToggleShowFallbackApiKey: () => void;
  fallbackTesting: boolean;
  fallbackTestResult: FallbackTestResult;
  onUpdateFallback: (updates: Partial<FallbackConfig>) => void;
  onTestFallbackConnection: () => void | Promise<void>;
}

export const FailoverConfigCard: React.FC<FailoverConfigCardProps> = ({
  fallbackConfig,
  showFallbackApiKey,
  onToggleShowFallbackApiKey,
  fallbackTesting,
  fallbackTestResult,
  onUpdateFallback,
  onTestFallbackConnection,
}) => {
  return (
    <div
      className={`p-5 rounded-2xl border transition-all ${
        fallbackConfig.enabled
          ? 'border-emerald-500/40 bg-gradient-to-br from-emerald-50 dark:from-emerald-950/20 via-white/90 dark:via-slate-900/90 to-slate-50/90 dark:to-slate-950/90 shadow-lg shadow-emerald-950/20'
          : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/70'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <div
            className={`p-3 rounded-xl border transition-colors ${
              fallbackConfig.enabled
                ? 'bg-emerald-600/25 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-500'
            }`}
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Failover Provider &amp; High-Availability Fallback
              </h3>
              <span
                className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${
                  fallbackConfig.enabled
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                }`}
              >
                {fallbackConfig.enabled ? '● FAILOVER ACTIVE' : '○ DISABLED'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Automatically routes agent requests to a backup provider when primary LLM endpoints encounter network drops, rate limits (429), or server errors.
            </p>
          </div>
        </div>

        {/* Master Fallback Toggle */}
        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              id="failover-provider-master-toggle"
              checked={fallbackConfig.enabled}
              onChange={(e) => onUpdateFallback({ enabled: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-100 dark:bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
            <span className="ml-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
              {fallbackConfig.enabled ? 'Enabled' : 'Disabled'}
            </span>
          </label>
        </div>
      </div>

      {/* Fallback Configuration Form */}
      {fallbackConfig.enabled && (
        <div className="mt-5 pt-5 border-t border-slate-200/80 dark:border-slate-800/80 space-y-4 animate-fadeIn">
          {/* Strategy & Threshold */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6 space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Failover Trigger Strategy</span>
              </label>
              <select
                value={fallbackConfig.strategy}
                onChange={(e) =>
                  onUpdateFallback({ strategy: e.target.value as FallbackConfig['strategy'] })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:border-emerald-500 font-mono"
              >
                <option value="on_offline">Switch on Primary Offline / Timeout (Recommended)</option>
                <option value="on_error">Switch on 4xx/5xx API Errors or Rate Limits (429)</option>
                <option value="on_latency">Switch when Latency Exceeds Threshold</option>
              </select>
            </div>

            {fallbackConfig.strategy === 'on_latency' ? (
              <div className="md:col-span-6 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Latency Threshold</span>
                  </span>
                  <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                    {fallbackConfig.latencyThresholdMs || 3000} ms
                  </span>
                </label>
                <input
                  type="range"
                  min="500"
                  max="15000"
                  step="250"
                  value={fallbackConfig.latencyThresholdMs || 3000}
                  onChange={(e) => onUpdateFallback({ latencyThresholdMs: Number(e.target.value) })}
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>
            ) : (
              <div className="md:col-span-6 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>Quick Failover Presets</span>
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFallback({
                        fallbackProvider: 'ollama',
                        provider: 'ollama',
                        fallbackModel: 'qwen2.5-coder:7b',
                        model: 'qwen2.5-coder:7b',
                        baseUrl: 'http://192.168.1.49:11434',
                        apiKey: '',
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    LAN Ollama
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFallback({
                        fallbackProvider: 'openrouter',
                        provider: 'openrouter',
                        fallbackModel: 'deepseek/deepseek-chat',
                        model: 'deepseek/deepseek-chat',
                        baseUrl: 'https://openrouter.ai/api/v1',
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    OpenRouter
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFallback({
                        fallbackProvider: 'anthropic',
                        provider: 'anthropic',
                        fallbackModel: 'claude-3-7-sonnet',
                        model: 'claude-3-7-sonnet',
                        baseUrl: 'https://api.anthropic.com/v1',
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    Anthropic Claude
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Provider & Model Selectors */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            {/* Fallback Provider */}
            <div className="md:col-span-5 space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Failover Provider</span>
                <span className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">
                  Backup Destination
                </span>
              </label>
              <select
                value={fallbackConfig.fallbackProvider || fallbackConfig.provider || 'ollama'}
                onChange={(e) => {
                  const newProv = e.target.value;
                  const opt = FALLBACK_PROVIDER_OPTIONS.find((p) => p.id === newProv);
                  onUpdateFallback({
                    fallbackProvider: newProv,
                    provider: newProv,
                    baseUrl: opt?.defaultBaseUrl || fallbackConfig.baseUrl,
                  });
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
              >
                {FALLBACK_PROVIDER_OPTIONS.map((opt) => (
                  <option key={`fallback-prov-${opt.id}`} value={opt.id}>
                    {opt.label} [{opt.badge}]
                  </option>
                ))}
              </select>
            </div>

            {/* Fallback Model */}
            <div className="md:col-span-7 space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Failover Model Identifier</span>
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono">
                  Exact Model Checkpoint
                </span>
              </label>
              <div className="flex gap-2">
                <select
                  value={fallbackConfig.fallbackModel || fallbackConfig.model || 'qwen2.5-coder:7b'}
                  onChange={(e) =>
                    onUpdateFallback({
                      fallbackModel: e.target.value,
                      model: e.target.value,
                    })
                  }
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                >
                  <option value={fallbackConfig.fallbackModel || fallbackConfig.model}>
                    {fallbackConfig.fallbackModel || fallbackConfig.model} (Selected)
                  </option>
                  <option value="qwen2.5-coder:7b">qwen2.5-coder:7b (Local Edge Coder)</option>
                  <option value="deepseek-r1:8b">deepseek-r1:8b (Local Reasoning)</option>
                  <option value="gemma4-soul:latest">gemma4-soul:latest (Local Edge)</option>
                  <option value="claude-3-7-sonnet">claude-3-7-sonnet (Anthropic Frontier)</option>
                  <option value="claude-3-5-sonnet">claude-3-5-sonnet (Anthropic Flagship)</option>
                  <option value="gpt-4o">gpt-4o (OpenAI Flagship)</option>
                  <option value="gpt-4o-mini">gpt-4o-mini (OpenAI Fast)</option>
                  <option value="deepseek/deepseek-chat">deepseek/deepseek-chat (OpenRouter)</option>
                </select>
                <input
                  type="text"
                  value={fallbackConfig.fallbackModel || fallbackConfig.model || ''}
                  onChange={(e) =>
                    onUpdateFallback({
                      fallbackModel: e.target.value,
                      model: e.target.value,
                    })
                  }
                  placeholder="Custom model..."
                  className="w-36 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          {/* Base URL & API Key */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div className="md:col-span-6 space-y-1">
              <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Failover Endpoint Base URL
              </label>
              <input
                type="text"
                value={fallbackConfig.baseUrl || ''}
                onChange={(e) => onUpdateFallback({ baseUrl: e.target.value })}
                placeholder="http://192.168.1.49:11434"
                className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="md:col-span-6 space-y-1">
              <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400 flex items-center justify-between">
                <span>Failover API Key (if required)</span>
                <button
                  type="button"
                  onClick={onToggleShowFallbackApiKey}
                  className="text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showFallbackApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </label>
              <input
                type={showFallbackApiKey ? 'text' : 'password'}
                value={fallbackConfig.apiKey || ''}
                onChange={(e) => onUpdateFallback({ apiKey: e.target.value })}
                placeholder="sk-... (Leave empty for Local LAN Ollama)"
                className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Connection Test & Health Status */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                id="test-failover-connection-btn"
                onClick={() => void onTestFallbackConnection()}
                disabled={fallbackTesting}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center gap-2 cursor-pointer shadow"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fallbackTesting ? 'animate-spin' : ''}`} />
                <span>{fallbackTesting ? 'Testing Failover Connection...' : 'Test Failover Connection'}</span>
              </button>

              {fallbackTestResult.status === 'connected' && (
                <span className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{fallbackTestResult.message || 'Connected'}</span>
                </span>
              )}

              {fallbackTestResult.status === 'failed' && (
                <span className="text-xs text-rose-700 dark:text-rose-300 flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                  <span>{fallbackTestResult.message || 'Failed to reach failover provider'}</span>
                </span>
              )}
            </div>

            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
              Fallback Target:{' '}
              <span className="text-emerald-600 dark:text-emerald-400">
                {fallbackConfig.fallbackModel || fallbackConfig.model}
              </span>{' '}
              @{' '}
              <span className="text-slate-700 dark:text-slate-300">
                {fallbackConfig.fallbackProvider || fallbackConfig.provider}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
