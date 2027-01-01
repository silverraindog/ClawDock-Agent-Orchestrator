import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DiscordGatewayCard, buildSyncedDiscordCustomEnv } from '../components/DiscordGatewayCard';
import { ZeroClawSettings } from '../components/ZeroClawSettings';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';
import { generateZeroClawToml, mergeZeroClawTomlConfig, parseNativeConfigToSchema } from '../utils/configParser';

const SAMPLE_ZEROCLAW_V4_TOML = `schema_version = 4

[agents]
[tools]
optional = ["*"]

[agents.amy]
channels = ["discord.discord"]
model_provider = "ollama.home"
risk_profile = "yolo"
runtime_profile = "unbounded"

[risk_profiles]

[risk_profiles.yolo]
allowed_commands = ["*"]
auto_approve = ["*"]
block_high_risk_commands = false
level = "full"
require_approval_for_medium_risk = false
sandbox_enabled = false
workspace_only = false

[runtime_profiles.unbounded]
agentic = true
agentic_timeout_secs = 1800
compact_context = false
max_context_tokens = 128000
max_history_messages = 200
max_tool_iterations = 100
parallel_tools = true

[risk_profiles.yolo.delegation_policy]
mode = "allow"

# --- Providers Configuration ---
[providers]

[providers.models]

[providers.models.ollama.home]
model = "gemma4-soul:latest"
uri = "http://192.168.1.49:11434/v1"
api_key = "env:ZEROCLAW_PROVIDER_API_KEY"
timeout_secs = 60
context_window = 32768
num_ctx = 32768
fallback = ["openrouter.default"]

[providers.models.openrouter]

[providers.models.openrouter.default]
api_key = "env:OPENROUTER_API_KEY"
model = "openrouter/free"
context_window = 200000

# --- Vector Embedding Models ---
[providers.embeddings]

[providers.embeddings.ollama.nomic]
model = "nomic-embed-text-v2-moe"
uri = "http://192.168.1.49:11434/v1"

[memory]
backend = "mem0"
embedding_provider = "openai"
[memory.plugins.mem0]
enabled = true
api_uri = "http://mem0-service:8888"
user_id = "zeroclaw"

# --- Channels Configuration ---
[channels]

[channels.discord]

[channels.discord.discord]
enabled = true
bot_token = "env:ZEROCLAW_DISCORD_TOKEN"
require_mention = false
listen_to_bots = true

[onboard_state]
quickstart_completed = true

[peer_groups]

[peer_groups.discord_discord_default]
external_peers = ["1281970817852244014"]
channel = "discord.discord"

[runtime_profiles.unbounded.context_compression]
enabled = true
identifier_policy = "strict"
`;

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

  it('renders structured ZeroClaw Risk Profiles and Runtime Profiles subtabs with descriptions and dropdowns', () => {
    const sampleForm = {
      revision: 'abcdef1234567890',
      agent: 'amy',
      provider: 'ollama.home',
      activeRiskProfile: 'yolo',
      activeRuntimeProfile: 'unbounded',
      riskProfiles: [
        { name: 'yolo', description: 'High-autonomy execution with relaxed safety gates for trusted workflows.' },
        { name: 'supervised', description: 'Acts with workspace boundaries and requires approval for risky operations.' },
      ],
      runtimeProfiles: [
        { name: 'unbounded', description: 'Extended timeouts, larger context windows, and high tool-iteration ceilings.' },
      ],
      profiles: {
        'ollama.home': {
          'model.model': { label: 'Model identifier', type: 'string' as const, value: 'gemma4-soul:latest' },
        },
      },
      fields: {
        'agent.risk_profile': {
          label: 'Active Risk Profile',
          type: 'select' as const,
          value: 'yolo',
          options: ['', 'yolo', 'supervised'],
        },
        'risk_profiles.yolo.level': {
          label: 'Autonomy Level',
          type: 'select' as const,
          value: 'full',
          options: ['readonly', 'supervised', 'full'],
          description: 'Controls whether the agent can only observe, requires approval, or runs autonomously.',
        },
        'risk_profiles.yolo.delegation_policy.mode': {
          label: 'Delegation Policy Mode',
          type: 'select' as const,
          value: 'allow',
          options: ['forbidden', 'allow'],
        },
        'risk_profiles.yolo.sandbox_enabled': {
          label: 'Sandbox Enabled',
          type: 'nullable_boolean' as const,
          value: false,
        },
        'risk_profiles.yolo.sandbox_backend': {
          label: 'Sandbox Backend',
          type: 'select' as const,
          value: '',
          options: ['', 'firejail', 'landlock', 'docker'],
        },
        'risk_profiles.supervised.level': {
          label: 'Autonomy Level',
          type: 'select' as const,
          value: 'supervised',
          options: ['readonly', 'supervised', 'full'],
        },
        'runtime_profiles.unbounded.agentic': {
          label: 'Agentic Loop',
          type: 'boolean' as const,
          value: true,
        },
        'runtime_profiles.unbounded.max_tool_iterations': {
          label: 'Max Tool Iterations',
          type: 'integer' as const,
          value: 100,
        },
        'mcp.enabled': {
          label: 'Enable MCP',
          type: 'boolean' as const,
          value: true,
          description: 'Enable external MCP tool loading.',
        },
        'mcp.deferred_loading': {
          label: 'Deferred Tool Loading',
          type: 'boolean' as const,
          value: false,
          description: 'Load MCP tool schemas on demand via tool_search instead of eagerly including them in context.',
        },
      },
      mcpServers: [
        {
          name: 'everos',
          transport: 'http',
          url: 'http://everos-mcp:8765/mcp',
          toolTimeoutSecs: 30,
          source: 'mcp.servers',
        },
      ],
    };

    const riskHtml = renderToStaticMarkup(
      <ZeroClawSettings
        embedded
        initialConfigSubTab="risk_profiles"
        initialForm={sampleForm}
        config={DEFAULT_CONFIGS.zeroclaw}
      />
    );
    expect(riskHtml).toContain('Risk Profiles');
    expect(riskHtml).toContain('[risk_profiles.yolo]');
    expect(riskHtml).toContain('High-autonomy execution with relaxed safety gates');
    expect(riskHtml).toContain('[risk_profiles.supervised]');
    expect(riskHtml).toContain('Active on amy');
    expect(riskHtml).toContain('Full autonomy (full)');
    expect(riskHtml).toContain('Allow delegation (allow)');
    expect(riskHtml).toContain('Inherit global default');
    expect(riskHtml).toContain('Firejail (firejail)');

    const runtimeHtml = renderToStaticMarkup(
      <ZeroClawSettings
        embedded
        initialConfigSubTab="runtime_profiles"
        initialForm={sampleForm}
        config={DEFAULT_CONFIGS.zeroclaw}
      />
    );
    expect(runtimeHtml).toContain('[runtime_profiles.unbounded]');
    expect(runtimeHtml).toContain('Extended timeouts, larger context windows');
    expect(runtimeHtml).toContain('Max Tool Iterations');
    expect(runtimeHtml).toContain('value="100"');

    const mcpHtml = renderToStaticMarkup(
      <ZeroClawSettings
        embedded
        initialConfigSubTab="mcp"
        initialForm={sampleForm}
        config={DEFAULT_CONFIGS.zeroclaw}
      />
    );
    expect(mcpHtml).toContain('[mcp]');
    expect(mcpHtml).toContain('Enable MCP');
    expect(mcpHtml).toContain('Deferred Tool Loading');
    expect(mcpHtml).toContain('Add Server');
    expect(mcpHtml).toContain('Edit');
    expect(mcpHtml).toContain('Remove');
    expect(mcpHtml).toContain('everos');
    expect(mcpHtml).toContain('http://everos-mcp:8765/mcp');
    expect(mcpHtml).toContain('timeout: 30s');
    expect(mcpHtml).not.toContain('Edit server entries, headers, or env maps in Native');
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
    expect(toml).toContain('schema_version = 4');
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

  it('parses ZeroClaw v4 TOML sections and losslessly merges edits without dropping unrelated tables', () => {
    const parsed = parseNativeConfigToSchema('zeroclaw', SAMPLE_ZEROCLAW_V4_TOML, 'toml');

    expect(parsed.model.provider).toBe('ollama');
    expect(parsed.model.model).toBe('gemma4-soul:latest');
    expect(parsed.model.baseUrl).toBe('http://192.168.1.49:11434/v1');
    expect(parsed.model.contextWindow).toBe(32768);
    expect(parsed.fallback.enabled).toBe(true);
    expect(parsed.fallback.provider).toBe('openrouter');
    expect(parsed.fallback.model).toBe('openrouter/free');
    expect(parsed.storage.memoryBackend).toBe('mem0');
    expect(parsed.storage.vectorDbUrl).toBe('http://mem0-service:8888');
    expect(parsed.channels.discord.enabled).toBe(true);
    expect(parsed.channels.discord.requireMention).toBe(false);
    expect(parsed.security.sandboxMode).toBe('unrestricted');

    const merged = generateZeroClawToml(
      {
        ...parsed,
        model: {
          ...parsed.model,
          model: 'qwen3:32b',
          contextWindow: 65536,
        },
        storage: {
          ...parsed.storage,
          memoryBackend: 'mem0',
          vectorDbUrl: 'http://mem0-service:9999',
        },
      },
      SAMPLE_ZEROCLAW_V4_TOML
    );

    expect(merged).toContain('schema_version = 4');
    expect(merged).toContain('[agents.amy]');
    expect(merged).toContain('[risk_profiles.yolo]');
    expect(merged).toContain('[runtime_profiles.unbounded]');
    expect(merged).toContain('[runtime_profiles.unbounded.context_compression]');
    expect(merged).toContain('[providers.embeddings.ollama.nomic]');
    expect(merged).toContain('[peer_groups.discord_discord_default]');
    expect(merged).toContain('[onboard_state]');
    expect(merged).toContain('model = "qwen3:32b"');
    expect(merged).toContain('context_window = 65536');
    expect(merged).toContain('api_uri = "http://mem0-service:9999"');
    expect(merged).toContain('listen_to_bots = true');

    // Guard against clobbering existing runtime plaintext secrets when preserveSecrets=true
    const runtimeSecret = ['sk', 'live', 'runtimeSecretValue987654'].join('_');
    const runtimeTomlWithSecret = SAMPLE_ZEROCLAW_V4_TOML.replace(
      'env:ZEROCLAW_PROVIDER_API_KEY',
      runtimeSecret
    );
    const mergedRuntime = mergeZeroClawTomlConfig(
      runtimeTomlWithSecret,
      {
        ...parsed,
        model: { ...parsed.model, apiKey: 'env:ZEROCLAW_PROVIDER_API_KEY', model: 'qwen3:32b' },
      },
      { preserveSecrets: true }
    );
    expect(mergedRuntime).toContain(`api_key = "${runtimeSecret}"`);
    expect(mergedRuntime).toContain('model = "qwen3:32b"');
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

  it('fixes schema_version, telegram allowed_users array, Ollama num_ctx, and stdio EverOS URL on generateZeroClawToml', () => {
    const toml = generateZeroClawToml({
      ...DEFAULT_CONFIGS.zeroclaw,
      schema_version: 1,
      model: {
        ...DEFAULT_CONFIGS.zeroclaw.model,
        provider: 'ollama',
        model: 'NVIDIA-Nemotron-Labs-Dory2.0-thinking-16k:latest',
        baseUrl: 'http://192.168.1.49:11434',
        contextWindow: 16384,
      },
      channels: {
        ...DEFAULT_CONFIGS.zeroclaw.channels,
        telegram: {
          ...DEFAULT_CONFIGS.zeroclaw.channels.telegram,
          enabled: true,
          allowedUsers: '@developer',
        },
      },
      storage: {
        ...DEFAULT_CONFIGS.zeroclaw.storage,
        memoryBackend: 'everos',
        vectorDbUrl: 'http://everos-mcp:8765/mcp',
      },
      customEnv: {
        ...DEFAULT_CONFIGS.zeroclaw.customEnv,
        EVEROS_BASE_URL: 'http://everos-mcp:8765/mcp',
        EVEROS_MCP_TRANSPORT: 'stdio',
      },
    } as any);

    expect(toml).toContain('schema_version = 4');
    expect(toml).toContain('allowed_users = ["@developer"]');
    expect(toml).toContain('num_ctx = 16384');
    expect(toml).toContain('EVEROS_BASE_URL = "http://everos:8888"');
  });
});
