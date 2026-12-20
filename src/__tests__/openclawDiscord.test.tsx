import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { DiscordGatewayCard, buildSyncedDiscordCustomEnv } from '../components/DiscordGatewayCard';

describe('OpenClaw Discord Gateway & Env Sync', () => {
  it('builds OpenClaw Discord env placeholders safely and renders DiscordGatewayCard for openclaw', () => {
    const discordState = {
      ...DEFAULT_CONFIGS.openclaw.channels.discord,
      enabled: true,
      botToken: 'env:OPENCLAW_DISCORD_TOKEN',
      clientId: '',
      webhookUrl: 'env:DISCORD_WEBHOOK_URL',
      guildIds: '200000000000000002',
      allowedUsers: '300000000000000003',
      requireMention: true,
    };

    const syncedCustomEnv = buildSyncedDiscordCustomEnv('openclaw', discordState, {
      NODE_ENV: 'production',
    });

    expect(syncedCustomEnv.DISCORD_BOT_TOKEN).toBe('${DISCORD_BOT_TOKEN}');
    expect(syncedCustomEnv.OPENCLAW_DISCORD_TOKEN).toBe('${OPENCLAW_DISCORD_TOKEN}');
    expect(syncedCustomEnv.OPENCLAW_CHANNELS_DISCORD_TOKEN).toBe('${OPENCLAW_CHANNELS_DISCORD_TOKEN}');
    expect(syncedCustomEnv.DISCORD_WEBHOOK_URL).toBe('${DISCORD_WEBHOOK_URL}');
    expect(syncedCustomEnv.DISCORD_GUILD_ID).toBe('200000000000000002');
    expect(syncedCustomEnv.DISCORD_ALLOWED_USERS).toBe('300000000000000003');
    expect(syncedCustomEnv.DISCORD_REQUIRE_MENTION).toBe('true');

    const cardHtml = renderToStaticMarkup(
      <DiscordGatewayCard
        agentId="openclaw"
        agentLabel="OpenClaw"
        config={{
          ...DEFAULT_CONFIGS.openclaw,
          channels: {
            ...DEFAULT_CONFIGS.openclaw.channels,
            discord: discordState,
          },
          customEnv: syncedCustomEnv,
        }}
        onChangeConfig={vi.fn()}
        onSaveAndApply={vi.fn()}
      />
    );

    expect(cardHtml).toContain('data-testid="openclaw-discord-gateway-card"');
    expect(cardHtml).toContain('OPENCLAW_DISCORD_TOKEN');
    expect(cardHtml).toContain('OPENCLAW_CHANNELS_DISCORD_TOKEN');
    expect(cardHtml).toContain('channels.discord');
  });
});
