import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { HermesDiscordSetup } from '../components/HermesDiscordSetup';
import { DiscordWebhookTestCard, renderDiscordMarkdownPreview } from '../components/DiscordWebhookTestCard';
import { DiscordWebhookStatusBadge } from '../components/DiscordWebhookStatusBadge';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { generateHermesYaml, parseNativeConfigToSchema } from '../utils/configParser';

describe('Hermes Discord setup & all-agent env files UI', () => {
  it('exposes Environment Files tab across all agents and Discord Setup on hermes-agent', () => {
    for (const agentId of ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const) {
      const html = renderToStaticMarkup(
        <ConfigTab
          agentId={agentId}
          config={DEFAULT_CONFIGS[agentId]}
          onChangeConfig={vi.fn()}
          onSaveConfig={vi.fn()}
          onResetDefaults={vi.fn()}
        />
      );
      expect(html).toContain('Environment Files');
      if (agentId === 'hermes-agent') {
        expect(html).toContain('Discord Setup');
      } else {
        expect(html).not.toContain('Discord Setup');
      }
    }
  });

  it('renders HermesDiscordSetup with all documented Discord fields', () => {
    const html = renderToStaticMarkup(
      <HermesDiscordSetup
        config={DEFAULT_CONFIGS['hermes-agent']}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
      />
    );
    expect(html).toContain('Hermes Discord Gateway Setup');
    expect(html).toContain('DISCORD_BOT_TOKEN');
    expect(html).toContain('DISCORD_WEBHOOK_URL');
    expect(html).toContain('data-testid="hermes-discord-webhook-url"');
    expect(html).toContain('data-testid="hermes-discord-test-message"');
    expect(html).toContain('data-testid="hermes-discord-test-webhook-btn"');
    expect(html).toContain('data-testid="hermes-discord-template-status"');
    expect(html).toContain('data-testid="hermes-discord-template-deploy"');
    expect(html).toContain('data-testid="hermes-discord-template-alert"');
    expect(html).toContain('data-testid="hermes-discord-mode-edit"');
    expect(html).toContain('data-testid="hermes-discord-mode-preview"');
    expect(html).toContain('**Hermes-Agent Status Report**');
    expect(html).toContain('Send Test Message');
    expect(html).toContain('DISCORD_ALLOWED_USERS');
    expect(html).toContain('DISCORD_ALLOWED_CHANNELS');
    expect(html).toContain('DISCORD_FREE_RESPONSE_CHANNELS');
    expect(html).toContain('DISCORD_HOME_CHANNEL');
    expect(html).toContain('~/.hermes/.env');
    expect(html).toContain('Apply &amp; Recreate Hermes');
  });

  it('renders reusable DiscordWebhookTestCard and safe Markdown preview without raw HTML injection', () => {
    const cardHtml = renderToStaticMarkup(
      <DiscordWebhookTestCard
        agentId="openclaw"
        agentLabel="OpenClaw"
        webhookUrl=""
        onChangeWebhookUrl={vi.fn()}
      />
    );
    expect(cardHtml).toContain('data-testid="openclaw-discord-webhook-card"');
    expect(cardHtml).toContain('data-testid="openclaw-discord-webhook-status-badge"');
    expect(cardHtml).toContain('data-handshake-state="unconfigured"');
    expect(cardHtml).toContain('data-testid="openclaw-discord-check-handshake-btn"');
    expect(cardHtml).toContain('Check Handshake');
    expect(cardHtml).toContain('data-testid="openclaw-discord-test-webhook-btn"');
    expect(cardHtml).toContain('*Italic*');

    const previewHtml = renderToStaticMarkup(
      <div>
        {renderDiscordMarkdownPreview('**Alert** <script>alert(1)</script> `ping` *ok*')}
      </div>
    );
    expect(previewHtml).toContain('<strong');
    expect(previewHtml).toContain('<code');
    expect(previewHtml).toContain('<em');
    expect(previewHtml).not.toContain('<script>');
    expect(previewHtml).toContain('&lt;script&gt;');
  });

  it('renders DiscordWebhookStatusBadge across handshake liveness states with latency and safe escaping', () => {
    const liveHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge
        state="live"
        latencyMs={42}
        webhookName="<script>alert(1)</script>Alerts"
        testId="pico-webhook-badge"
        onRefresh={vi.fn()}
      />
    );
    expect(liveHtml).toContain('Handshake Live');
    expect(liveHtml).toContain('42ms');
    expect(liveHtml).toContain('data-handshake-state="live"');
    expect(liveHtml).toContain('animate-memory-status-pulse');
    expect(liveHtml).toContain('animate-memory-status-ring');
    expect(liveHtml).not.toContain('<script>');

    const checkingHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge state="checking" testId="pico-webhook-badge" />
    );
    expect(checkingHtml).toContain('Checking');
    expect(checkingHtml).toContain('animate-health-badge-pulse');

    const unauthorizedHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge state="unauthorized" latencyMs={88} testId="pico-webhook-badge" />
    );
    expect(unauthorizedHtml).toContain('Auth Rejected');
    expect(unauthorizedHtml).toContain('88ms');

    const rateLimitedHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge state="degraded" latencyMs={120} testId="pico-webhook-badge" />
    );
    expect(rateLimitedHtml).toContain('Rate Limited');
    expect(rateLimitedHtml).toContain('120ms');

    const unreachableHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge state="unreachable" testId="pico-webhook-badge" />
    );
    expect(unreachableHtml).toContain('Unreachable');
    expect(unreachableHtml).not.toContain('pico-webhook-badge-latency');

    const invalidHtml = renderToStaticMarkup(
      <DiscordWebhookStatusBadge state="invalid" testId="pico-webhook-badge" />
    );
    expect(invalidHtml).toContain('Invalid URL');
  });

  it('generates and parses Hermes Discord YAML configuration including webhook_url', () => {
    const cfg = {
      ...DEFAULT_CONFIGS['hermes-agent'],
      channels: {
        ...DEFAULT_CONFIGS['hermes-agent'].channels,
        discord: {
          ...DEFAULT_CONFIGS['hermes-agent'].channels.discord,
          enabled: true,
          allowedUsers: '111111111111111111, 222222222222222222',
          allowedChannels: '333333333333333333',
          freeResponseChannels: '444444444444444444',
          homeChannel: '333333333333333333',
          webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/sample_webhook_token_123456',
          requireMention: true,
          autoThread: false,
          ignoreNoMention: true,
        },
      },
    };
    const yaml = generateHermesYaml(cfg);
    expect(yaml).toContain('discord:\n  enabled: true');
    expect(yaml).toContain('auto_thread: false');
    expect(yaml).toContain('webhook_url: "https://discord.com/api/webhooks/123456789012345678/sample_webhook_token_123456"');
    expect(yaml).toContain('"111111111111111111"');
    expect(yaml).toContain('"444444444444444444"');

    const parsed = parseNativeConfigToSchema('hermes-agent', yaml, 'yaml');
    expect(parsed.channels?.discord?.enabled).toBe(true);
    expect(parsed.channels?.discord?.autoThread).toBe(false);
    expect(parsed.channels?.discord?.allowedUsers).toContain('111111111111111111');
    expect(parsed.channels?.discord?.webhookUrl).toBe(
      'https://discord.com/api/webhooks/123456789012345678/sample_webhook_token_123456'
    );
  });
});
