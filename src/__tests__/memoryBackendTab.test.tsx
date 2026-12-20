import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  MemoryBackendTab,
  MEMORY_BACKEND_ORDER,
  buildDefaultStorageForBackend,
} from '../components/MemoryBackendTab';
import { EmbeddingCacheSlider } from '../components/EmbeddingCacheSlider';
import { MemoryConnectionStatusIndicator } from '../components/MemoryConnectionStatusIndicator';
import { DiscordGatewayCard, buildSyncedDiscordCustomEnv } from '../components/DiscordGatewayCard';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { generateZeroClawToml, parseNativeConfigToSchema } from '../utils/configParser';

describe('MemoryBackendTab & DiscordGatewayCard', () => {
  it('renders standalone Memory Backend configuration tab with all 5 engines, cache slider, live ping indicator, and fleet matrix', () => {
    const html = renderToStaticMarkup(
      <MemoryBackendTab
        agents={INITIAL_AGENTS}
        selectedAgentId="picoclaw"
        onSelectAgent={vi.fn()}
        configs={DEFAULT_CONFIGS}
        onUpdateAgentStorage={vi.fn()}
        onUpdateFleetStorage={vi.fn()}
        onNavigateEverOS={vi.fn()}
      />
    );

    expect(html).toContain('Memory Backend Architecture');
    expect(html).toContain('EverOS Hybrid mRAG');
    expect(html).toContain('SQLite + FTS5 / BM25');
    expect(html).toContain('ChromaDB Vector Store');
    expect(html).toContain('Redis Memory Store');
    expect(html).toContain('Local Markdown Files');
    expect(html).toContain('Vector Embedding Cache Size (MB)');
    expect(html).toContain('data-testid="memory-connection-status-indicator"');
    expect(html).toContain('data-testid="memory-connection-latency"');
    expect(html).toContain('Fleet Memory Matrix');
    expect(html).toContain('Test Connection');
    expect(html).toContain('Save Backend');
    expect(html).toContain('Apply Engine to All 4 Agents');
    expect(html).toContain('Open EverOS Hub');
  });

  it('renders embedded MemoryBackendTab without duplicate fleet header or matrix table', () => {
    const html = renderToStaticMarkup(
      <MemoryBackendTab
        embedded
        agents={INITIAL_AGENTS}
        selectedAgentId="zeroclaw"
        configs={DEFAULT_CONFIGS}
        onUpdateAgentStorage={vi.fn()}
      />
    );

    expect(html).toContain('Storage Engine');
    expect(html).toContain('Test Connection');
    expect(html).toContain('ZeroClaw + EverOS Vector Cache');
    expect(html).not.toContain('Fleet Memory Matrix');
  });

  it('renders EmbeddingCacheSlider for ZeroClaw even when using sqlite backend and round-trips ZeroClaw TOML', () => {
    const sliderHtml = renderToStaticMarkup(
      <EmbeddingCacheSlider
        value={512}
        onChange={vi.fn()}
        agentId="zeroclaw"
        memoryBackend="sqlite"
      />
    );

    expect(sliderHtml).toContain('data-testid="embedding-cache-range-input"');
    expect(sliderHtml).toContain('512 MB');
    expect(sliderHtml).toContain('ZeroClaw Vector Embedding Cache');

    const toml = generateZeroClawToml({
      ...DEFAULT_CONFIGS.zeroclaw,
      storage: {
        ...DEFAULT_CONFIGS.zeroclaw.storage,
        memoryBackend: 'everos',
        embeddingCacheSizeMb: 512,
      },
    });
    expect(toml).toContain('embedding_cache_size_mb = 512');
    const parsed = parseNativeConfigToSchema('zeroclaw', toml, 'toml');
    expect(parsed.storage?.embeddingCacheSizeMb).toBe(512);
  });

  it('renders MemoryConnectionStatusIndicator with smooth pulsing CSS animations and live ping latency counter', () => {
    const connectedHtml = renderToStaticMarkup(
      <MemoryConnectionStatusIndicator
        status="connected"
        latencyMs={14}
        pingCount={3}
        backendLabel="EverOS Hybrid mRAG"
        lastCheckedAt={new Date().toISOString()}
      />
    );

    expect(connectedHtml).toContain('animate-memory-status-pulse');
    expect(connectedHtml).toContain('animate-memory-status-ring');
    expect(connectedHtml).toContain('animate-memory-latency-tick');
    expect(connectedHtml).toContain('Connected');
    expect(connectedHtml).toContain('14ms');

    const standbyHtml = renderToStaticMarkup(
      <MemoryConnectionStatusIndicator status="standby" latencyMs={null} />
    );
    expect(standbyHtml).toContain('Standby');
    expect(standbyHtml).toContain('--ms');
  });

  it('builds valid storage presets across all supported memory engines', () => {
    for (const backend of MEMORY_BACKEND_ORDER) {
      const built = buildDefaultStorageForBackend(backend, 'picoclaw');
      expect(built.memoryBackend).toBe(backend);
      expect(built.dbPath).toContain('picoclaw');
      expect(built.autoSummarizeInterval).toBeGreaterThan(0);
      expect(built.maxHistoryTurns).toBeGreaterThan(0);
      expect(built.embeddingCacheSizeMb).toBeGreaterThanOrEqual(16);
    }
    expect(buildDefaultStorageForBackend('redis', 'zeroclaw').redisPrefix).toBe('clawdock:zeroclaw:');
    expect(buildDefaultStorageForBackend('chroma', 'hermes-agent').collectionName).toBe('hermes-agent_memory');
    expect(buildDefaultStorageForBackend('everos', 'zeroclaw').embeddingCacheSizeMb).toBe(64);
    expect(buildDefaultStorageForBackend('everos', 'picoclaw').vectorDbUrl).toBe('http://everos:8888');
    expect(DEFAULT_CONFIGS['hermes-agent'].storage.vectorDbUrl).toBe('http://everos:8888');
    expect(DEFAULT_CONFIGS.zeroclaw.storage.vectorDbUrl).toBe('http://everos:8888');
    expect(DEFAULT_CONFIGS.openclaw.storage.vectorDbUrl).toBe('http://everos:8888');
    expect(DEFAULT_CONFIGS.picoclaw.storage.vectorDbUrl).toBe('http://everos:8888');

    const standaloneHtml = renderToStaticMarkup(
      <MemoryBackendTab
        agents={INITIAL_AGENTS}
        selectedAgentId="picoclaw"
        onSelectAgent={vi.fn()}
        configs={DEFAULT_CONFIGS}
        onUpdateAgentStorage={vi.fn()}
      />
    );
    expect(standaloneHtml).toContain('data-testid="auto-configure-everos-btn"');
    expect(standaloneHtml).toContain('data-testid="use-bundled-everos-btn"');
    expect(standaloneHtml).toContain('http://everos:8888');
  });

  it('automatically builds safe PicoClaw Discord env variables and renders synced env strip in DiscordGatewayCard', () => {
    const discordState = {
      ...DEFAULT_CONFIGS.picoclaw.channels.discord,
      enabled: true,
      botToken: 'env:DISCORD_BOT_TOKEN',
      webhookUrl: 'env:DISCORD_WEBHOOK_URL',
      guildIds: '100000000000000001',
      allowedUsers: '@pico_admin',
      requireMention: true,
    };
    const syncedCustomEnv = buildSyncedDiscordCustomEnv('picoclaw', discordState, {
      LOG_LEVEL: 'info',
    });

    expect(syncedCustomEnv.LOG_LEVEL).toBe('info');
    expect(syncedCustomEnv.DISCORD_BOT_TOKEN).toBe('${DISCORD_BOT_TOKEN}');
    expect(syncedCustomEnv.PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN).toBe('${PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN}');
    expect(syncedCustomEnv.PICOCLAW_DISCORD_TOKEN).toBe('${PICOCLAW_DISCORD_TOKEN}');
    expect(syncedCustomEnv.DISCORD_WEBHOOK_URL).toBe('${DISCORD_WEBHOOK_URL}');
    expect(syncedCustomEnv.DISCORD_GUILD_ID).toBe('100000000000000001');
    expect(syncedCustomEnv.DISCORD_ALLOWED_USERS).toBe('@pico_admin');
    expect(syncedCustomEnv.DISCORD_REQUIRE_MENTION).toBe('true');

    const html = renderToStaticMarkup(
      <DiscordGatewayCard
        agentId="picoclaw"
        agentLabel="PicoClaw"
        config={{
          ...DEFAULT_CONFIGS.picoclaw,
          channels: {
            ...DEFAULT_CONFIGS.picoclaw.channels,
            discord: discordState,
          },
          customEnv: syncedCustomEnv,
        }}
        onChangeConfig={vi.fn()}
        onSaveAndApply={vi.fn()}
      />
    );

    expect(html).toContain('Discord Gateway');
    expect(html).toContain('Verify Bot Token');
    expect(html).toContain('Sync .env');
    expect(html).toContain('Auto-synced Env:');
    expect(html).toContain('PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN');
    expect(html).toContain('Channel Webhook &amp; Markdown Test Notification');
    expect(html).toContain('Send Test Message');
  });
});

