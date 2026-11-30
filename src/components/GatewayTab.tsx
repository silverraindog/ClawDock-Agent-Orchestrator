import React, { useState, useEffect } from 'react';
import { Network, Server, ShieldCheck, RefreshCw, CheckCircle2, AlertTriangle, Save, Globe } from 'lucide-react';
import { AgentId, AgentFullConfig } from '../types';

interface GatewayTabProps {
  selectedAgentId: AgentId;
  config: AgentFullConfig;
  onUpdateConfig: (newConfig: AgentFullConfig) => void;
  onSaveConfig: () => Promise<void>;
}

export const GatewayTab: React.FC<GatewayTabProps> = ({
  selectedAgentId,
  config,
  onUpdateConfig,
  onSaveConfig
}) => {
  const [gatewayMode, setGatewayMode] = useState<string>('local');
  const [gatewayPort, setGatewayPort] = useState<number>(8082);
  const [gatewayBind, setGatewayBind] = useState<string>('lan');
  const [saving, setSaving] = useState(false);
  const [onboardStatus, setOnboardStatus] = useState<{ checked: boolean; modeExists: boolean; message: string }>({
    checked: false,
    modeExists: true,
    message: ''
  });

  useEffect(() => {
    // Read gateway settings from config if present or initialize defaults
    const currentGateway = (config as any)?.gateway || {};
    setGatewayMode(currentGateway.mode || 'local');
    setGatewayPort(currentGateway.port || 8082);
    setGatewayBind(currentGateway.bind || 'lan');

    // Run auto-onboarding check
    checkGatewayOnboarding();
  }, [config, selectedAgentId]);

  const checkGatewayOnboarding = async () => {
    try {
      const res = await fetch('/api/persistence');
      if (res.ok) {
        const payload = await res.json();
        const cfg = payload?.data?.configs?.[selectedAgentId] || payload?.configs?.[selectedAgentId] || config;
        const gw = (cfg as any)?.gateway;
        const hasMode = gw && gw.mode !== undefined && gw.mode !== null && gw.mode !== '';
        setOnboardStatus({
          checked: true,
          modeExists: hasMode,
          message: hasMode
            ? `Gateway mode "${gw.mode}" initialized and verified in persistence store.`
            : `Warning: 'gateway.mode' is missing in persistence store. Auto-onboarding recommended.`
        });
      }
    } catch {
      setOnboardStatus({
        checked: true,
        modeExists: Boolean((config as any)?.gateway?.mode),
        message: 'Checked local configuration state.'
      });
    }
  };

  const handleAutoOnboard = async () => {
    setSaving(true);
    try {
      const updated: AgentFullConfig = {
        ...config,
        gateway: {
          ...((config as any)?.gateway || {}),
          mode: 'local',
          port: gatewayPort || 8082,
          bind: gatewayBind || 'lan',
          auth: { mode: 'token', token: 'openclaw_hub_token' }
        }
      } as any;

      onUpdateConfig(updated);
      await onSaveConfig();
      setOnboardStatus({
        checked: true,
        modeExists: true,
        message: 'Gateway successfully onboarded with mode="local" and saved to persistence.'
      });
    } catch (err: any) {
      setOnboardStatus({
        checked: true,
        modeExists: false,
        message: `Auto-onboarding failed: ${err?.message || 'unknown error'}`
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGateway = async () => {
    setSaving(true);
    try {
      const updated: AgentFullConfig = {
        ...config,
        gateway: {
          ...((config as any)?.gateway || {}),
          mode: gatewayMode,
          port: Number(gatewayPort) || 8082,
          bind: gatewayBind
        }
      } as any;

      onUpdateConfig(updated);
      await onSaveConfig();
      setOnboardStatus({
        checked: true,
        modeExists: true,
        message: 'Gateway configuration updated and persisted successfully.'
      });
    } catch (err: any) {
      alert(`Failed to save gateway config: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-fadeIn pb-12">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-indigo-900/40 via-slate-900 to-slate-950 border border-indigo-500/30 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center font-bold">
              <Network className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-white">Gateway &amp; Mode Onboarding</h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              Active Agent: {selectedAgentId}
            </span>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            Manage gateway mode configurations, verify auto-onboarding status against persistence store, and control local or remote networking bindings.
          </p>
        </div>

        <button
          onClick={handleAutoOnboard}
          disabled={saving}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-500/25 transition-all cursor-pointer disabled:opacity-50 shrink-0"
        >
          <ShieldCheck className={`w-4 h-4 ${saving ? 'animate-spin' : ''}`} />
          <span>Setup Gateway (Auto-Onboard)</span>
        </button>
      </div>

      {/* Onboarding Health Status Card */}
      <div className={`p-4 rounded-xl border flex items-start gap-3 ${onboardStatus.modeExists ? 'bg-emerald-950/20 border-emerald-500/30 text-emerald-300' : 'bg-amber-950/30 border-amber-500/40 text-amber-300'}`}>
        {onboardStatus.modeExists ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
        ) : (
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        )}
        <div className="space-y-1 text-xs">
          <div className="font-bold flex items-center gap-2">
            <span>Gateway Onboarding Status:</span>
            <span className={`px-2 py-0.5 rounded text-[10px] font-mono ${onboardStatus.modeExists ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>
              {onboardStatus.modeExists ? 'Configured & Valid' : 'Missing gateway.mode'}
            </span>
          </div>
          <p className="opacity-90">{onboardStatus.message}</p>
        </div>
      </div>

      {/* Gateway Configuration Form */}
      <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-6 shadow-xl">
        <h3 className="text-sm font-bold text-white flex items-center gap-2 border-b border-slate-800 pb-3">
          <Server className="w-4 h-4 text-indigo-400" />
          Gateway Parameters &amp; Runtime Mode
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Gateway Mode */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-300 block">
              Gateway Mode (<code className="text-indigo-400 font-mono">gateway.mode</code>)
            </label>
            <select
              value={gatewayMode}
              onChange={(e) => setGatewayMode(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
            >
              <option value="local">local (Default &amp; Recommended)</option>
              <option value="remote">remote</option>
              <option value="gateway">gateway</option>
            </select>
            <p className="text-[10px] text-slate-500">
              Controls standalone daemon vs cooperative cloud gateway routing.
            </p>
          </div>

          {/* Gateway Port */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-300 block">
              Gateway Port (<code className="text-indigo-400 font-mono">gateway.port</code>)
            </label>
            <input
              type="number"
              value={gatewayPort}
              onChange={(e) => setGatewayPort(Number(e.target.value))}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
            />
            <p className="text-[10px] text-slate-500">
              TCP port for incoming hub requests (e.g., 8082).
            </p>
          </div>

          {/* Gateway Bind */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-300 block">
              Network Binding (<code className="text-indigo-400 font-mono">gateway.bind</code>)
            </label>
            <select
              value={gatewayBind}
              onChange={(e) => setGatewayBind(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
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
        </div>

        <div className="flex items-center justify-end pt-4 border-t border-slate-800">
          <button
            onClick={handleSaveGateway}
            disabled={saving}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition-all cursor-pointer disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save &amp; Persist Gateway Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default GatewayTab;
