import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { AgentFullConfig, AgentId } from '../types';
import { DiscordWebhookTestCard } from './DiscordWebhookTestCard';
import {
  DiscordBotTestResponse,
  DiscordGatewayStatusResponse,
  fetchDiscordGatewayStatus,
  testDiscordBotToken,
} from '../utils/apiBridge';

export interface DiscordGatewayCardProps {
  agentId: AgentId;
  agentLabel: string;
  config: AgentFullConfig;
  onChangeConfig: (nextConfig: AgentFullConfig) => void;
  onSaveAndApply?: () => Promise<void> | void;
}

export const DiscordGatewayCard: React.FC<DiscordGatewayCardProps> = ({
  agentId,
  agentLabel,
  config,
  onChangeConfig,
  onSaveAndApply,
}) => {
  const dc = config.channels.discord;
  const [showBotToken, setShowBotToken] = useState(false);
  const [status, setStatus] = useState<DiscordGatewayStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [verifyingBot, setVerifyingBot] = useState(false);
  const [botTestResult, setBotTestResult] = useState<DiscordBotTestResponse | null>(null);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const next = await fetchDiscordGatewayStatus(agentId);
      if (next) setStatus(next);
    } finally {
      setLoadingStatus(false);
    }
  }, [agentId]);

  useEffect(() => {
    setBotTestResult(null);
    void refreshStatus();
  }, [refreshStatus]);

  const updateDiscordField = (patch: Partial<AgentFullConfig['channels']['discord']>) => {
    onChangeConfig({
      ...config,
      channels: {
        ...config.channels,
        discord: {
          ...dc,
          ...patch,
        },
      },
    });
  };

  const handleVerifyBotToken = async () => {
    setVerifyingBot(true);
    setBotTestResult(null);
    try {
      const result = await testDiscordBotToken(agentId, dc.botToken);
      setBotTestResult(result);
      await refreshStatus();
    } finally {
      setVerifyingBot(false);
    }
  };

  const tokenValue = (dc.botToken || '').trim();
  const isEnvRef = tokenValue.startsWith('env:') || /^\$\{[A-Z0-9_]+\}$/.test(tokenValue);
  const hasRealInlineToken = Boolean(tokenValue && !isEnvRef && tokenValue !== '********');
  const hasBotToken = Boolean(hasRealInlineToken || status?.botTokenPresent);
  const webhookOnlyWarning = Boolean(
    (status?.webhookConfigured || (dc.webhookUrl || '').trim()) &&
      (!hasBotToken || !dc.enabled || (agentId === 'picoclaw' && status && !status.configHasDiscordChannel))
  );

  return (
    <div
      data-testid={`${agentId}-discord-gateway-card`}
      className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Bot className="w-4 h-4 text-indigo-400 shrink-0" />
          <h4 className="text-sm font-bold text-white">Discord Gateway</h4>
          {status && (
            <span
              data-testid={`${agentId}-discord-readiness`}
              className={`text-[11px] font-mono ${
                status.ready ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              · {status.ready ? 'Gateway Ready' : 'Needs Bot Setup'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshStatus()}
            disabled={loadingStatus}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700 cursor-pointer"
            title="Refresh Discord connection readiness"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          </button>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <span>Enabled</span>
            <input
              type="checkbox"
              aria-label="Enable Discord Gateway"
              checked={Boolean(dc.enabled)}
              onChange={(e) => updateDiscordField({ enabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-500"
            />
          </label>
        </div>
      </div>

      {/* Diagnostic Clarification: Webhook vs Bot Gateway */}
      {webhookOnlyWarning && (
        <div
          role="status"
          data-testid={`${agentId}-discord-webhook-vs-bot-notice`}
          className="p-3 rounded-xl bg-amber-950/35 border border-amber-700/50 text-xs text-amber-200 space-y-1.5"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-amber-100">
                Webhook notifications are one-way only — Bot Token required for live Discord chat
              </div>
              <p className="text-[11px] text-amber-200/90 leading-relaxed">
                Sending a webhook test only posts an outbound HTTPS notification to a channel URL and does not bring{' '}
                {agentLabel} online in Discord. Paste a Discord <strong>Bot Token</strong> (from Discord Developer Portal
                → Bot), verify it below, then click <strong>Save &amp; Apply to Agent</strong> so the container writes{' '}
                <code className="font-mono text-amber-100">channel_list.discord</code> and restarts.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Compact Connection Readiness Row */}
      {status && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono bg-slate-950/70 border border-slate-800 rounded-xl p-2.5">
          <div>
            <span className="text-slate-500 block">Bot Token</span>
            <span className={hasBotToken ? 'text-emerald-400' : 'text-rose-400'}>
              {hasBotToken
                ? status.tokenSource === 'env'
                  ? 'Saved in .env'
                  : 'Configured'
                : 'Missing'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Gateway</span>
            <span className={dc.enabled ? 'text-emerald-400' : 'text-slate-400'}>
              {dc.enabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Native Config</span>
            <span className={status.configHasDiscordChannel ? 'text-emerald-400' : 'text-amber-300'}>
              {status.configHasDiscordChannel ? 'channel_list.discord' : 'Not written'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Webhook</span>
            <span className={status.webhookConfigured ? 'text-sky-400' : 'text-slate-500'}>
              {status.webhookConfigured ? 'Active (outbound)' : 'Optional'}
            </span>
          </div>
        </div>
      )}

      {/* Bot Gateway Fields */}
      <div className="space-y-3">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-medium text-slate-300">
              Bot Token <code className="text-[10px] font-mono text-indigo-300">DISCORD_BOT_TOKEN</code>
            </label>
            {status?.botTokenPresent && isEnvRef && (
              <span className="text-[10px] font-mono text-emerald-400">Token resolved from .env</span>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1 flex items-center">
              <input
                type={showBotToken ? 'text' : 'password'}
                data-testid={`${agentId}-discord-bot-token`}
                value={dc.botToken}
                onChange={(e) => updateDiscordField({ botToken: e.target.value })}
                placeholder="Discord Bot Token"
                className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowBotToken((v) => !v)}
                className="absolute right-2.5 text-slate-400 hover:text-slate-200 cursor-pointer"
                title={showBotToken ? 'Hide Bot Token' : 'Show Bot Token'}
              >
                {showBotToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <button
              type="button"
              data-testid={`${agentId}-verify-discord-bot-btn`}
              onClick={() => void handleVerifyBotToken()}
              disabled={verifyingBot}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-600/20 hover:bg-indigo-600/30 disabled:opacity-50 text-indigo-200 border border-indigo-500/40 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <ShieldCheck className={`w-3.5 h-3.5 ${verifyingBot ? 'animate-pulse' : ''}`} />
              <span>{verifyingBot ? 'Verifying...' : 'Verify Bot Token'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Guild / Server IDs</label>
            <input
              type="text"
              data-testid={`${agentId}-discord-guild-ids`}
              value={dc.guildIds || ''}
              onChange={(e) => updateDiscordField({ guildIds: e.target.value })}
              placeholder="Guild IDs"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Allowed User / Channel IDs</label>
            <input
              type="text"
              data-testid={`${agentId}-discord-allowed-users`}
              value={dc.allowedUsers || ''}
              onChange={(e) => updateDiscordField({ allowedUsers: e.target.value })}
              placeholder="Comma-separated user or channel IDs"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(dc.requireMention)}
              onChange={(e) => updateDiscordField({ requireMention: e.target.checked })}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            <span>Require @mention in server channels</span>
          </label>

          {onSaveAndApply && status && !status.ready && hasBotToken && dc.enabled && (
            <button
              type="button"
              data-testid={`${agentId}-discord-apply-now-btn`}
              onClick={() => void onSaveAndApply()}
              className="px-3 py-1 rounded-lg text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-colors"
            >
              Push Config &amp; Restart {agentLabel}
            </button>
          )}
        </div>

        {agentId === 'openclaw' && (
          <p className="text-xs text-slate-400">
            Numeric IDs form an allowlist. New guild entries allow all their channels, subject to OpenClaw&apos;s mention
            and sender policies.
          </p>
        )}

        {botTestResult && (
          <div
            role={botTestResult.success ? 'status' : 'alert'}
            data-testid={`${agentId}-discord-bot-test-feedback`}
            className={`p-2.5 rounded-lg border text-xs flex items-center gap-2 ${
              botTestResult.success
                ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-200'
                : 'bg-rose-950/40 border-rose-700/50 text-rose-200'
            }`}
          >
            {botTestResult.success ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{botTestResult.message || botTestResult.error}</span>
          </div>
        )}
      </div>

      {/* Outbound Notification Webhook */}
      <div className="pt-2 border-t border-slate-800/80">
        <DiscordWebhookTestCard
          agentId={agentId}
          agentLabel={agentLabel}
          webhookUrl={dc.webhookUrl || ''}
          savedInEnvMasked={Boolean(status?.webhookConfigured)}
          onChangeWebhookUrl={(nextUrl) => updateDiscordField({ webhookUrl: nextUrl })}
        />
      </div>
    </div>
  );
};

export default DiscordGatewayCard;
