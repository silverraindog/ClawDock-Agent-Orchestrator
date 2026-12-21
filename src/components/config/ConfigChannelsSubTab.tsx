import React from 'react';
import type { AgentFullConfig, AgentId } from '../../types';
import { HermesDiscordSetup } from '../HermesDiscordSetup';
import { DiscordGatewayCard } from '../DiscordGatewayCard';

export interface ConfigChannelsSubTabProps {
  agentId: AgentId;
  safeConfig: AgentFullConfig;
  onChangeConfig: (next: AgentFullConfig) => void;
  onSaveConfig: (restartContainer?: boolean) => void | Promise<void>;
}

export const ConfigChannelsSubTab: React.FC<ConfigChannelsSubTabProps> = ({
  agentId,
  safeConfig,
  onChangeConfig,
  onSaveConfig,
}) => {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
      {/* Telegram */}
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Telegram Bot</h4>
          <input
            type="checkbox"
            checked={safeConfig.channels.telegram.enabled}
            onChange={e =>
              onChangeConfig({
                ...safeConfig,
                channels: {
                  ...safeConfig.channels,
                  telegram: { ...safeConfig.channels.telegram, enabled: e.target.checked }
                }
              })
            }
            className="h-4 w-4 accent-indigo-500"
          />
        </div>
        <input
          type="text"
          value={safeConfig.channels.telegram.botToken}
          onChange={e =>
            onChangeConfig({
              ...safeConfig,
              channels: {
                ...safeConfig.channels,
                telegram: { ...safeConfig.channels.telegram, botToken: e.target.value }
              }
            })
          }
          placeholder="Bot Token (e.g. env:TELEGRAM_BOT_TOKEN)"
          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
        />
        <input
          type="text"
          value={safeConfig.channels.telegram.allowedUsers}
          onChange={e =>
            onChangeConfig({
              ...safeConfig,
              channels: {
                ...safeConfig.channels,
                telegram: { ...safeConfig.channels.telegram, allowedUsers: e.target.value }
              }
            })
          }
          placeholder="Allowed users (@admin, @dev)"
          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
        />
      </div>

      {/* Discord */}
      {agentId === 'hermes-agent' ? (
        <HermesDiscordSetup
          config={safeConfig}
          onChangeConfig={onChangeConfig}
          onSaveConfig={(restart) => onSaveConfig(restart)}
        />
      ) : (
        <DiscordGatewayCard
          agentId={agentId}
          agentLabel={agentId === 'openclaw' ? 'OpenClaw' : agentId === 'zeroclaw' ? 'ZeroClaw' : 'PicoClaw'}
          config={safeConfig}
          onChangeConfig={onChangeConfig}
          onSaveAndApply={() => onSaveConfig(true)}
        />
      )}

      {/* Slack */}
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Slack App</h4>
          <input
            type="checkbox"
            checked={safeConfig.channels.slack.enabled}
            onChange={e =>
              onChangeConfig({
                ...safeConfig,
                channels: {
                  ...safeConfig.channels,
                  slack: { ...safeConfig.channels.slack, enabled: e.target.checked }
                }
              })
            }
            className="h-4 w-4 accent-indigo-500"
          />
        </div>
        <input
          type="text"
          value={safeConfig.channels.slack.botToken}
          onChange={e =>
            onChangeConfig({
              ...safeConfig,
              channels: {
                ...safeConfig.channels,
                slack: { ...safeConfig.channels.slack, botToken: e.target.value }
              }
            })
          }
          placeholder="Slack Bot Token"
          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
        />
        <input
          type="text"
          value={safeConfig.channels.slack.appToken}
          onChange={e =>
            onChangeConfig({
              ...safeConfig,
              channels: {
                ...safeConfig.channels,
                slack: { ...safeConfig.channels.slack, appToken: e.target.value }
              }
            })
          }
          placeholder="Slack App Token"
          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
        />
      </div>

      {/* Webhook */}
      <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">HTTP Webhook Server</h4>
          <input
            type="checkbox"
            checked={safeConfig.channels.webhook.enabled}
            onChange={e =>
              onChangeConfig({
                ...safeConfig,
                channels: {
                  ...safeConfig.channels,
                  webhook: { ...safeConfig.channels.webhook, enabled: e.target.checked }
                }
              })
            }
            className="h-4 w-4 accent-indigo-500"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <input
            type="number"
            value={safeConfig.channels.webhook.port}
            onChange={e =>
              onChangeConfig({
                ...safeConfig,
                channels: {
                  ...safeConfig.channels,
                  webhook: { ...safeConfig.channels.webhook, port: parseInt(e.target.value, 10) || 8080 }
                }
              })
            }
            placeholder="Port"
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
          />
          <input
            type="text"
            value={safeConfig.channels.webhook.authToken}
            onChange={e =>
              onChangeConfig({
                ...safeConfig,
                channels: {
                  ...safeConfig.channels,
                  webhook: { ...safeConfig.channels.webhook, authToken: e.target.value }
                }
              })
            }
            placeholder="Bearer Auth Token"
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-900 dark:text-white"
          />
        </div>
      </div>
    </div>
  );
};
