import React, { useState, useEffect } from 'react';
import {
  Network,
  Server,
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Save,
  KeyRound,
  Container
} from 'lucide-react';
import { AgentId, AgentFullConfig, GatewayOnboardingStatus } from '../types';
import { AgentGatewayDockerSetup } from './AgentGatewayDockerSetup';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';
import { apiFetch } from '../utils/api/core';

interface GatewayTabProps {
  selectedAgentId: AgentId;
  config: AgentFullConfig;
  openclawConfig?: AgentFullConfig;
  gatewayStatus?: GatewayOnboardingStatus;
  onSetupGateway?: (options?: {
    mode?: string;
    port?: number;
    bind?: string;
    authToken?: string;
    auto?: boolean;
  }) => Promise<void>;
  onRefreshGatewayCheck?: () => Promise<void>;
  onUpdateConfig: (newConfig: AgentFullConfig) => void;
  onSaveConfig: () => Promise<void>;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, message: string) => void;
  isSettingUp?: boolean;
  isReadOnly?: boolean;
}

export const GatewayTab: React.FC<GatewayTabProps> = ({
  selectedAgentId,
  config,
  openclawConfig,
  gatewayStatus,
  onSetupGateway,
  onRefreshGatewayCheck,
  onUpdateConfig,
  onSaveConfig,
  onAddToast,
  isSettingUp = false,
  isReadOnly = false
}) => {
  const effectiveSource = openclawConfig?.gateway || config?.gateway;

  const [gatewayView, setGatewayView] = useState<'agentgateway' | 'openclaw'>('agentgateway');
  const [gatewayMode, setGatewayMode] = useState<string>(effectiveSource?.mode || 'local');
  const [gatewayPort, setGatewayPort] = useState<number>(effectiveSource?.port || 8082);
  const [gatewayBind, setGatewayBind] = useState<string>(effectiveSource?.bind || 'lan');
  const [authToken, setAuthToken] = useState<string>(effectiveSource?.auth?.token || '');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<{
    checked: boolean;
    modeExists: boolean;
    message: string;
  }>({
    checked: Boolean(gatewayStatus?.checked),
    modeExists: gatewayStatus?.modeExists ?? Boolean(effectiveSource?.mode),
    message: gatewayStatus?.message || 'Checking persistence.json for gateway.mode...'
  });

  useEffect(() => {
    const gw = openclawConfig?.gateway || config?.gateway;
    if (gw) {
      if (gw.mode) setGatewayMode(gw.mode);
      if (gw.port) setGatewayPort(gw.port);
      if (gw.bind) setGatewayBind(gw.bind);
      if (gw.auth?.token) setAuthToken(gw.auth.token);
    }
  }, [config, openclawConfig, selectedAgentId]);

  useEffect(() => {
    if (gatewayStatus && gatewayStatus.checked) {
      setLocalStatus({
        checked: true,
        modeExists: gatewayStatus.modeExists,
        message: gatewayStatus.message
      });
      if (gatewayStatus.mode) setGatewayMode(gatewayStatus.mode);
      if (gatewayStatus.port) setGatewayPort(gatewayStatus.port);
      if (gatewayStatus.bind) setGatewayBind(gatewayStatus.bind);
    } else {
      checkGatewayPersistence();
    }
  }, [gatewayStatus]);

  const checkGatewayPersistence = async () => {
    setErrorMsg(null);
    if (onRefreshGatewayCheck) {
      await onRefreshGatewayCheck();
      return;
    }

    try {
      const res = await apiFetch('/api/persistence', { timeoutMs: 10000 });
      if (res.ok) {
        const payload = await res.json();
        const topGw = payload?.data?.gateway;
        const ocGw = payload?.data?.configs?.openclaw?.gateway;
        const agentGw = payload?.data?.configs?.[selectedAgentId]?.gateway;
        const gw = (topGw && typeof topGw === 'object' ? topGw : null)
          || (ocGw && typeof ocGw === 'object' ? ocGw : null)
          || (agentGw && typeof agentGw === 'object' ? agentGw : null);

        const hasMode = Boolean(gw?.mode && String(gw.mode).trim() !== '');
        if (hasMode && gw) {
          setGatewayMode(gw.mode);
          if (gw.port) setGatewayPort(Number(gw.port) || 8082);
          if (gw.bind) setGatewayBind(gw.bind);
          if (gw.auth?.token) setAuthToken(gw.auth.token);
        }
        setLocalStatus({
          checked: true,
          modeExists: hasMode,
          message: hasMode
            ? `Gateway mode "${gw.mode}" verified in persistence.json.`
            : "Missing 'gateway.mode' in persistence.json. Initialize gateway with mode='local' to unblock OpenClaw startup."
        });
      }
    } catch {
      const fallbackHasMode = Boolean(effectiveSource?.mode);
      setLocalStatus({
        checked: true,
        modeExists: fallbackHasMode,
        message: fallbackHasMode
          ? `Gateway mode "${effectiveSource?.mode}" active in local configuration.`
          : "Missing 'gateway.mode' in configuration."
      });
    }
  };

  const handleAutoOnboard = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const nextMode = 'local';
      const nextPort = Number(gatewayPort) || 8082;
      const nextBind = gatewayBind || 'lan';
      setGatewayMode(nextMode);

      if (onSetupGateway) {
        await onSetupGateway({
          mode: nextMode,
          port: nextPort,
          bind: nextBind,
          authToken,
          auto: false
        });
      } else {
        const onboardRes = await apiFetch('/api/gateway/onboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: nextMode,
            port: nextPort,
            bind: nextBind,
            auth: { mode: 'token', token: authToken || '' }
          }),
          timeoutMs: 12000,
        });
        if (!onboardRes.ok) {
          throw new Error(`HTTP ${onboardRes.status}: Failed to onboard gateway`);
        }
        const updated: AgentFullConfig = {
          ...config,
          gateway: {
            ...(config.gateway || {}),
            mode: nextMode,
            port: nextPort,
            bind: nextBind,
            auth: { mode: 'token', token: authToken || '' }
          }
        };
        onUpdateConfig(updated);
        await onSaveConfig();
      }

      setLocalStatus({
        checked: true,
        modeExists: true,
        message: `Gateway initialized with mode="${nextMode}" in persistence.json and OpenClaw configuration.`
      });
    } catch (err: any) {
      const message = err?.message || 'Unknown error while onboarding gateway';
      setErrorMsg(message);
      setLocalStatus({
        checked: true,
        modeExists: false,
        message: `Gateway setup failed: ${message}`
      });
      onAddToast?.('error', 'Gateway Setup Failed', message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGateway = async () => {
    setSaving(true);
    setErrorMsg(null);
    const nextMode = (gatewayMode || 'local').trim() || 'local';
    const nextPort = Number(gatewayPort) || 8082;
    const nextBind = gatewayBind || 'lan';
    const nextAuth = { mode: 'token', token: authToken || '' };

    try {
      if (onSetupGateway) {
        await onSetupGateway({
          mode: nextMode,
          port: nextPort,
          bind: nextBind,
          authToken: nextAuth.token,
          auto: false
        });
      } else {
        const res = await apiFetch('/api/gateway/onboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: nextMode,
            port: nextPort,
            bind: nextBind,
            auth: nextAuth
          }),
          timeoutMs: 12000,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: Failed to persist gateway configuration`);
        }

        const updated: AgentFullConfig = {
          ...config,
          gateway: {
            ...(config.gateway || {}),
            mode: nextMode,
            port: nextPort,
            bind: nextBind,
            auth: nextAuth
          }
        };
        onUpdateConfig(updated);
        await onSaveConfig();
      }

      setLocalStatus({
        checked: true,
        modeExists: true,
        message: `Gateway mode="${nextMode}" (port ${nextPort}, bind ${nextBind}) persisted to persistence.json.`
      });
    } catch (err: any) {
      const message = err?.message || 'Failed to save gateway config';
      setErrorMsg(message);
      onAddToast?.('error', 'Gateway Save Error', message);
    } finally {
      setSaving(false);
    }
  };

  const isBusy = saving || isSettingUp;
  const effectiveStatus = gatewayStatus?.checked ? gatewayStatus : localStatus;

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fadeIn pb-12">
      {/* Sub-view Segmented Control */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
        <div
          className="inline-flex items-center p-1 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
          role="tablist"
          aria-label="Gateway management views"
          onKeyDown={(e) =>
            handleAriaTabListKeyDown(e, ['agentgateway', 'openclaw'] as const, gatewayView, setGatewayView)
          }
        >
          <button
            type="button"
            role="tab"
            aria-selected={gatewayView === 'agentgateway'}
            tabIndex={gatewayView === 'agentgateway' ? 0 : -1}
            data-testid="gateway-subtab-agentgateway"
            onClick={() => setGatewayView('agentgateway')}
            className={`whitespace-nowrap shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              gatewayView === 'agentgateway'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Container className="w-4 h-4" />
            <span>AgentGateway (Docker)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={gatewayView === 'openclaw'}
            tabIndex={gatewayView === 'openclaw' ? 0 : -1}
            data-testid="gateway-subtab-openclaw"
            onClick={() => setGatewayView('openclaw')}
            className={`whitespace-nowrap shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              gatewayView === 'openclaw'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Network className="w-4 h-4" />
            <span>OpenClaw Gateway</span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400 px-1 flex-wrap">
          {gatewayView === 'agentgateway' && !effectiveStatus.modeExists && (
            <button
              type="button"
              onClick={() => setGatewayView('openclaw')}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300 hover:text-amber-800 dark:hover:text-amber-200 underline underline-offset-2 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>OpenClaw gateway.mode missing — Configure</span>
            </button>
          )}
          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
            Active Agent: <span className="text-slate-800 dark:text-slate-200">{selectedAgentId}</span>
          </span>
        </div>
      </div>

      {gatewayView === 'agentgateway' ? (
        <AgentGatewayDockerSetup onAddToast={onAddToast} />
      ) : (
        <>
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-indigo-50 dark:from-indigo-900/40 via-white dark:via-slate-900 to-slate-50 dark:to-slate-950 border border-indigo-500/30 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center justify-center font-bold">
              <Network className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">Gateway &amp; Mode Onboarding</h2>
            <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-mono bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
              Active Agent: {selectedAgentId}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl">
            Manage OpenClaw <code className="text-indigo-700 dark:text-indigo-300 font-mono">gateway.mode</code> configuration in{' '}
            <code className="text-slate-700 dark:text-slate-300 font-mono">persistence.json</code> and <code className="text-slate-700 dark:text-slate-300 font-mono">openclaw.json</code>, toggle between local/remote modes, and run gateway onboarding directly from ClawDock.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={checkGatewayPersistence}
            disabled={isBusy}
            className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold border border-slate-300 dark:border-slate-700 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
            <span>Re-check</span>
          </button>
          <button
            type="button"
            onClick={handleAutoOnboard}
            disabled={isReadOnly || isBusy}
            title={isReadOnly ? 'Read-only viewer role cannot modify gateway settings' : 'Setup Gateway (mode=local)'}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-500/25 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ShieldCheck className={`w-4 h-4 ${isBusy ? 'animate-spin' : ''}`} />
            <span>Setup Gateway (mode=local)</span>
          </button>
        </div>
      </div>

      {/* Onboarding Health Status Card */}
      <div
        className={`p-4 rounded-xl border flex items-start justify-between gap-3 ${
          effectiveStatus.modeExists
            ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
            : 'bg-amber-50 dark:bg-amber-950/30 border-amber-500/40 text-amber-700 dark:text-amber-300'
        }`}
      >
        <div className="flex items-start gap-3">
          {effectiveStatus.modeExists ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1 text-xs">
            <div className="font-bold flex items-center gap-2 flex-wrap">
              <span>persistence.json Status:</span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono ${
                  effectiveStatus.modeExists
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                }`}
              >
                {effectiveStatus.modeExists
                  ? `gateway.mode = "${gatewayStatus?.mode || gatewayMode}"`
                  : 'Missing gateway.mode'}
              </span>
            </div>
            <p className="opacity-90">{effectiveStatus.message}</p>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Gateway Configuration Form */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Gateway Parameters &amp; Runtime Mode
          </h3>

          {/* Quick Mode Toggle */}
          <div className="inline-flex items-center p-1 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {(['local', 'remote', 'gateway'] as const).map((modeOption) => {
              const active = gatewayMode === modeOption;
              return (
                <button
                  key={modeOption}
                  type="button"
                  onClick={() => setGatewayMode(modeOption)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {modeOption}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          {/* Gateway Mode */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Gateway Mode (<code className="text-indigo-600 dark:text-indigo-400 font-mono">gateway.mode</code>)
            </label>
            <select
              value={gatewayMode}
              onChange={(e) => setGatewayMode(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
            >
              <option value="local">local (Default &amp; Recommended)</option>
              <option value="remote">remote</option>
              <option value="gateway">gateway</option>
            </select>
            <p className="text-[10px] text-slate-500">
              Prevents &quot;missing gateway.mode&quot; startup blocks on OpenClaw launch.
            </p>
          </div>

          {/* Gateway Port */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Gateway Port (<code className="text-indigo-600 dark:text-indigo-400 font-mono">gateway.port</code>)
            </label>
            <input
              type="number"
              value={gatewayPort}
              onChange={(e) => setGatewayPort(Number(e.target.value))}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
            />
            <p className="text-[10px] text-slate-500">
              TCP port for incoming hub requests (default 8082).
            </p>
          </div>

          {/* Gateway Bind */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Network Binding (<code className="text-indigo-600 dark:text-indigo-400 font-mono">gateway.bind</code>)
            </label>
            <select
              value={gatewayBind}
              onChange={(e) => setGatewayBind(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
            >
              <option value="lan">lan (Local Area Network)</option>
              <option value="loopback">loopback (127.0.0.1 only)</option>
              <option value="auto">auto</option>
              <option value="tailnet">tailnet</option>
            </select>
            <p className="text-[10px] text-slate-500">
              Interface binding scope for incoming gateway connections.
            </p>
          </div>

          {/* Auth Token */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Gateway Auth Token</span>
            </label>
            <input
              type="text"
              value={authToken}
              onChange={(e) => setAuthToken(e.target.value)}
              placeholder="Enter gateway token or env:OPENCLAW_GATEWAY_TOKEN"
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
            />
            <p className="text-[10px] text-slate-500">
              Shared token written under <code className="font-mono text-slate-600 dark:text-slate-400">gateway.auth.token</code>.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between flex-wrap gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div className="text-[11px] text-slate-600 dark:text-slate-400 font-mono">
            Equivalent CLI: <span className="text-indigo-700 dark:text-indigo-300">openclaw onboard --mode {gatewayMode}</span>
          </div>
          <button
            type="button"
            onClick={handleSaveGateway}
            disabled={isReadOnly || isBusy}
            title={isReadOnly ? 'Read-only viewer role cannot save gateway settings' : 'Save & Persist Gateway Settings'}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isBusy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save &amp; Persist Gateway Settings</span>
          </button>
        </div>
      </div>
        </>
      )}
    </div>
  );
};

export default GatewayTab;
