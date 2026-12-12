import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DiscordGatewayCard, buildSyncedDiscordCustomEnv } from '../components/DiscordGatewayCard';
import { ZeroClawSettings } from '../components/ZeroClawSettings';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';
import { generateZeroClawToml, parseNativeConfigToSchema } from '../utils/configParser';

describe('ZeroClaw unified configuration interface', () => {
  it('renders the same unified configuration interface and action toolbar as other agents', () => {
    const html = renderToStaticMarkup(
      <ConfigTab
        agentId="zeroclaw"
        config={DEFAULT_CONFIGS.zeroclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
        onInjectConfig={vi.fn()}
        onSaveLastKnownGoodCheckpoint={vi.fn()}
        onExecuteCommand={vi.fn()}
      />
    );

    expect(html).toContain('ZeroClaw Configuration');
    expect(html).toContain('zeroclaw.toml');
    expect(html).toContain('Save File');
    expect(html).toContain('Save &amp; Apply to Agent');
    expect(html).toContain('Inject from Container');
    expect(html).toContain('Pin Checkpoint');
    expect(html).toContain('Runtime Profile');
    expect(html).toContain('Environment Files');
    expect(html).toContain('Model &amp; Providers');
    expect(html).toContain('MoA &amp; Failover');
    expect(html).toContain('Channels');
    expect(html).toContain('Memory Backend');
    expect(html).toContain('System &amp; Security');
    expect(html).toContain('Native (zeroclaw.toml)');
    expect(html).toContain('Checkpoints');
    expect(html).toContain('Primary Model &amp; Provider Endpoint');
    expect(html).toContain('e.g. zeroclaw status');
  });

  it('opens the TOML preview and repair view when initialNative is true', () => {
    const html = renderToStaticMarkup(
      <ConfigTab
        agentId="zeroclaw"
        initialNative
        config={DEFAULT_CONFIGS.zeroclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
      />
    );

    expect(html).toContain('config.toml');
    expect(html).toContain('Refresh TOML Preview');
  });

  it('supports embedded ZeroClawSettings rendering with Memory Backend quick access and without duplicate outer header', () => {
    const embeddedHtml = renderToStaticMarkup(
      <ZeroClawSettings
        embedded
        config={DEFAULT_CONFIGS.zeroclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onOpenMemoryBackendTab={vi.fn()}
      />
    );
    expect(embeddedHtml).toContain('ZeroClaw Runtime Profile Fields');
    expect(embeddedHtml).toContain('Reload Live Form');
    expect(embeddedHtml).toContain('data-testid="zeroclaw-settings-memory-backend-btn"');
    expect(embeddedHtml).toContain('Memory Backend (everos)');
    expect(embeddedHtml).toContain('Full Memory Tab');
    expect(embeddedHtml).not.toContain('ZeroClaw Configuration');

    const standaloneHtml = renderToStaticMarkup(<ZeroClawSettings config={DEFAULT_CONFIGS.zeroclaw} />);
    expect(standaloneHtml).toContain('Memory Backend');
    expect(standaloneHtml).toContain('Environment Files');
  });

  it('auto-builds safe ZeroClaw Discord env vars, displays synced strip, and serializes [channels.discord.main] TOML safely', () => {
    const discordState = {
      ...DEFAULT_CONFIGS.zeroclaw.channels.discord,
      enabled: true,
      botToken: 'env:ZEROCLAW_DISCORD_TOKEN',
      webhookUrl: 'env:DISCORD_WEBHOOK_URL',
      guildIds: '200000000000000002',
      allowedUsers: '@zero_admin',
      requireMention: true,
    };
    const syncedCustomEnv = buildSyncedDiscordCustomEnv('zeroclaw', discordState, {
      LOG_LEVEL: 'info',
    });

    expect(syncedCustomEnv.DISCORD_BOT_TOKEN).toBe('${DISCORD_BOT_TOKEN}');
    expect(syncedCustomEnv.ZEROCLAW_CHANNELS_DISCORD_TOKEN).toBe('${ZEROCLAW_CHANNELS_DISCORD_TOKEN}');
    expect(syncedCustomEnv.ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN).toBe('${ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN}');
    expect(syncedCustomEnv.ZEROCLAW_DISCORD_TOKEN).toBe('${ZEROCLAW_DISCORD_TOKEN}');
    expect(syncedCustomEnv.DISCORD_WEBHOOK_URL).toBe('${DISCORD_WEBHOOK_URL}');
    expect(syncedCustomEnv.DISCORD_GUILD_ID).toBe('200000000000000002');
    expect(syncedCustomEnv.DISCORD_ALLOWED_USERS).toBe('@zero_admin');
    expect(syncedCustomEnv.DISCORD_REQUIRE_MENTION).toBe('true');

    const cardHtml = renderToStaticMarkup(
      <DiscordGatewayCard
        agentId="zeroclaw"
        agentLabel="ZeroClaw"
        config={{
          ...DEFAULT_CONFIGS.zeroclaw,
          channels: { ...DEFAULT_CONFIGS.zeroclaw.channels, discord: discordState },
          customEnv: syncedCustomEnv,
        }}
        onChangeConfig={vi.fn()}
        onSaveAndApply={vi.fn()}
      />
    );
    expect(cardHtml).toContain('ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN');
    expect(cardHtml).toContain('ZEROCLAW_DISCORD_TOKEN');
    expect(cardHtml).toContain('[channels.discord.main]');

    const toml = generateZeroClawToml({
      ...DEFAULT_CONFIGS.zeroclaw,
      channels: { ...DEFAULT_CONFIGS.zeroclaw.channels, discord: discordState },
    });
    expect(toml).toContain('[channels.discord.main]');
    expect(toml).toContain('enabled = true');
    expect(toml).toContain('bot_token = "env:ZEROCLAW_DISCORD_TOKEN"');
    expect(toml).toContain('200000000000000002');
    expect(toml).toContain('mention_only = true');
    expect(toml).not.toContain('require_mention');

    const parsed = parseNativeConfigToSchema('zeroclaw', toml, 'toml');
    expect(parsed.channels.discord.enabled).toBe(true);
    expect(parsed.channels.discord.guildIds).toBe('200000000000000002');
    expect(parsed.channels.discord.requireMention).toBe(true);
  });

  it('surfaces runtime token mismatches, bound ZeroClaw alias, and actionable status issues inside DiscordGatewayCard', () => {
    const discordState = {
      ...DEFAULT_CONFIGS.zeroclaw.channels.discord,
      enabled: true,
      botToken: 'env:ZEROCLAW_DISCORD_TOKEN',
      webhookUrl: 'env:DISCORD_WEBHOOK_URL',
    };

    const html = renderToStaticMarkup(
      <DiscordGatewayCard
        agentId="zeroclaw"
        agentLabel="ZeroClaw"
        config={{
          ...DEFAULT_CONFIGS.zeroclaw,
          channels: { ...DEFAULT_CONFIGS.zeroclaw.channels, discord: discordState },
        }}
        initialStatus={{
          success: true,
          agentId: 'zeroclaw',
          webhookConfigured: true,
          botEnabled: true,
          botTokenPresent: true,
          tokenSource: 'env',
          configHasDiscordChannel: true,
          runtimeTokenResolved: false,
          runtimeTokenMatchesEnv: false,
          activeDiscordAlias: 'discord',
          tokenReferenceInConfig: 'resolved in runtime config',
          ready: false,
          issues: [
            'The bot token inside [channels.discord.discord] in config.toml does not match the Bot Token in .env (causing 401 Unauthorized on Discord gateway/bot). Click Save & Apply to sync and restart zeroclaw.',
          ],
        }}
        onChangeConfig={vi.fn()}
        onSaveAndApply={vi.fn()}
      />
    );

    expect(html).toContain('[channels.discord.discord]');
    expect(html).toContain('data-testid="zeroclaw-discord-status-issues"');
    expect(html).toContain('401 Unauthorized on Discord gateway/bot');
    expect(html).toContain('data-testid="zeroclaw-discord-sync-restart-btn"');
    expect(html).toContain('Sync Config &amp; Restart ZeroClaw');
  });
});
