import { describe, it, expect } from 'vitest';
import { isLocalDeployment, parseNativeConfigToSchema, detectOpenClawConfigFormat, enhanceConfigWithNative, sanitizeConfigString, sanitizeOpenClawNativeObject, generateOpenClawJson } from './configParser';
import { AgentFullConfig } from '../types';

describe('Config Parser Utilities', () => {
  it('does not generate unsupported agents.defaults.tools', () => {
    const config = sanitizeOpenClawNativeObject({ model: { provider: 'openai', model: 'gpt-4o' } });
    expect(config.agents.defaults).not.toHaveProperty('tools');
    expect(JSON.parse(generateOpenClawJson({})).agents.defaults).not.toHaveProperty('tools');
  });
  it('refuses to regenerate native configs containing legacy channel fields', () => {
    const native = JSON.stringify({ channels: { discord: { enabled: true, guildIds: '123' } } });
    expect(() => generateOpenClawJson({}, native)).toThrow(/OpenClaw repair preview/);
    expect(() => sanitizeOpenClawNativeObject(JSON.parse(native))).toThrow(/channels\.discord\.guildIds/);
    expect(JSON.parse(generateOpenClawJson({})).channels.discord).not.toHaveProperty('guildIds');
  });
  it('generates a Discord guild allowlist without losing existing restrictions', () => {
    const config = { channels: { discord: { enabled: true, guildIds: '123, 456' } } };
    const result = JSON.parse(generateOpenClawJson(config));
    expect(result.channels.discord.groupPolicy).toBe('allowlist');
    expect(result.channels.discord.guilds).toEqual({ '123': {}, '456': {} });
    expect(result.channels.discord).not.toHaveProperty('guildIds');
    const existing = JSON.stringify({ channels: { discord: {
      groupPolicy: 'allowlist', guilds: { '123': { users: ['789'] }, '456': {} }
    } } });
    expect(JSON.parse(generateOpenClawJson(config, existing)).channels.discord.guilds['123'].users).toEqual(['789']);
    expect(() => generateOpenClawJson({ channels: { discord: { guildIds: '123' } } }, existing))
      .toThrow(/conflict/);
    expect(() => generateOpenClawJson({ channels: { discord: { guildIds: 'env:DISCORD_GUILD_ID' } } }))
      .toThrow(/numeric IDs/);
  });
  it('strips/converts UI-only channel properties across telegram, discord, slack, whatsapp, and matrix for OpenClaw v2', () => {
    const uiCfg = {
      model: { provider: 'ollama', model: 'bonsai-2:9b-65k', baseUrl: 'http://192.168.1.49:11434' },
      channels: {
        telegram: { enabled: true, botToken: 'env:OPENCLAW_TELEGRAM_TOKEN', allowedUsers: '@admin, @dev', mode: 'polling' },
        discord: { enabled: true, botToken: 'env:OPENCLAW_DISCORD_TOKEN', clientId: '1474386411699306537', guildIds: '9876543210', allowedUsers: '111, 222' },
        slack: { enabled: false, botToken: '', appToken: '', signingSecret: '', socketMode: true },
        whatsapp: { enabled: false, sessionId: 'wa_sess', webhookUrl: 'http://example.com' },
        matrix: { enabled: false, homeserver: '', accessToken: '', roomIds: '!room:matrix.org' },
        webhook: { enabled: true, port: 18789, authToken: 'secret' }
      }
    };
    const parsed = JSON.parse(generateOpenClawJson(uiCfg));
    expect(parsed.agents.defaults.sandbox.mode).toBe('off');
    expect(parsed.models.providers.ollama.baseUrl).toBe('http://192.168.1.49:11434/v1');
    expect(parsed.channels.telegram).not.toHaveProperty('allowedUsers');
    expect(parsed.channels.telegram).not.toHaveProperty('mode');
    expect(parsed.channels.telegram.allowFrom).toEqual(['@admin', '@dev']);
    expect(parsed.channels.discord).not.toHaveProperty('botToken');
    expect(parsed.channels.discord).not.toHaveProperty('clientId');
    expect(parsed.channels.discord).not.toHaveProperty('guildIds');
    expect(parsed.channels.discord).not.toHaveProperty('allowedUsers');
    expect(parsed.channels.discord.token).toBe('env:OPENCLAW_DISCORD_TOKEN');
    expect(parsed.channels.discord.applicationId).toBe('1474386411699306537');
    expect(parsed.channels.discord.allowFrom).toEqual(['111', '222']);
    expect(parsed.channels.discord.guilds).toEqual({ '9876543210': {} });
    expect(parsed.channels.slack).not.toHaveProperty('socketMode');
    expect(parsed.channels.slack.mode).toBe('socket');
    expect(parsed.channels.whatsapp).toBeUndefined();
    expect(parsed.channels.matrix).toBeUndefined();
    expect(parsed.channels.webhook).toBeUndefined();
  });
  it('correctly identifies local deployments based on provider', () => {
    expect(isLocalDeployment('ollama', '', '')).toBe(true);
    expect(isLocalDeployment('custom', '', '')).toBe(true);
    expect(isLocalDeployment('anthropic', 'https://api.anthropic.com', 'claude-3')).toBe(false);
  });

  it('correctly identifies local deployments based on baseUrl', () => {
    expect(isLocalDeployment('anthropic', 'http://localhost:11434', '')).toBe(true);
    expect(isLocalDeployment('openai', 'http://192.168.1.50:8000', '')).toBe(true);
  });

  it('correctly identifies local deployments based on model name', () => {
    expect(isLocalDeployment('anthropic', '', 'qwen2.5-coder:7b')).toBe(true);
    expect(isLocalDeployment('openai', '', 'gpt-4o')).toBe(false);
  });

  it('parses JSON config correctly into schema', () => {
    const jsonContent = JSON.stringify({
      model: {
        model: 'deepseek-r1',
        provider: 'deepseek',
        temperature: 0.3,
        base_url: 'https://api.deepseek.com'
      }
    });

    const parsed = parseNativeConfigToSchema('zeroclaw', jsonContent, 'json');
    expect(parsed.model?.model).toBe('deepseek-r1');
    expect(parsed.model?.provider).toBe('deepseek');
    expect(parsed.model?.temperature).toBe(0.3);
    expect(parsed.model?.baseUrl).toBe('https://api.deepseek.com');
  });

  it('parses YAML config correctly into schema', () => {
    const yamlContent = `
model:
  model: "claude-3-7-sonnet"
  provider: "anthropic"
  temperature: 0.2
  context_length: 8192
    `.trim();

    const parsed = parseNativeConfigToSchema('hermes-agent', yamlContent, 'yaml');
    expect(parsed.model?.model).toBe('claude-3-7-sonnet');
    expect(parsed.model?.provider).toBe('anthropic');
    expect(parsed.model?.temperature).toBe(0.2);
    expect(parsed.model?.contextWindow).toBe(8192);
  });

  describe('detectOpenClawConfigFormat', () => {
    it('detects v1 format by default', () => {
      expect(detectOpenClawConfigFormat('{}')).toBe('v1');
    });
    it('detects v2 format based on gateway key', () => {
      expect(detectOpenClawConfigFormat('{"gateway": {}}')).toBe('v2');
    });
    it('detects v2 format based on agent version', () => {
      expect(detectOpenClawConfigFormat('{}', '2.0.0')).toBe('v2');
    });
  });

  describe('parseNativeConfigToSchema (TOML)', () => {
    it('parses TOML config correctly into schema', () => {
      const tomlContent = `
agent_name = "Hermes"
provider = "ollama"
model = "gemma4-soul:latest"
temperature = 0.5
      `.trim();
      const parsed = parseNativeConfigToSchema('hermes-agent', tomlContent, 'toml');
      expect(parsed.system?.agentName).toBe('Hermes');
      expect(parsed.model?.provider).toBe('ollama');
      expect(parsed.model?.model).toBe('gemma4-soul:latest');
    });
  });

  describe('enhanceConfigWithNative', () => {
    it('enhances base config with native settings', () => {
      const baseConfig: Partial<AgentFullConfig> = {
        model: { provider: 'openai', model: 'gpt-4o', temperature: 0.7, reasoningEffort: 'low', maxTokens: 100, contextWindow: 1000, topP: 1, apiKey: 'abc' }
      } as any;
      const nativeContent = `model: gemma4-soul:latest\nprovider: ollama`;
      const enhanced = enhanceConfigWithNative(baseConfig, nativeContent, 'yaml', 'hermes-agent');
      expect(enhanced.model.model).toBe('gemma4-soul:latest');
      expect(enhanced.model.provider).toBe('ollama');
      expect(enhanced.model.temperature).toBe(0.7); // Should retain from base
    });
  });

  describe('sanitizeConfigString', () => {
    it('normalizes corrupted port strings like 11434host:11434 to 11434 without altering valid configuration structures', () => {
      const corruptedConfig = {
        system: {
          agentName: 'Hermes Agent',
          description: 'Autonomous worker',
          port: '11434host:11434',
        },
        model: {
          provider: 'ollama',
          model: 'gemma4-soul:latest',
          baseUrl: 'http://localhost:11434host:11434',
          portString: '11434host:11434',
          temperature: 0.7,
          maxTokens: 4096,
        },
        fallback: {
          enabled: true,
          provider: 'custom',
          baseUrl: 'http://192.168.1.49:11434host:11434',
          maxRetries: 3,
        },
        channels: {
          discord: {
            enabled: true,
            webhookUrl: 'https://discord.com/api/webhooks/123/abc',
          },
        },
        tags: ['edge', 'local', '11434host:11434'],
      };

      const sanitizedConfig = sanitizeConfigString(corruptedConfig);

      // Verify corrupted strings are normalized to '11434'
      expect(sanitizedConfig.system.port).toBe('11434');
      expect(sanitizedConfig.model.baseUrl).toBe('http://localhost:11434');
      expect(sanitizedConfig.model.portString).toBe('11434');
      expect(sanitizedConfig.fallback.baseUrl).toBe('http://192.168.1.49:11434');
      expect(sanitizedConfig.tags).toEqual(['edge', 'local', '11434']);

      // Verify valid configuration structures are preserved
      expect(sanitizedConfig.system.agentName).toBe('Hermes Agent');
      expect(sanitizedConfig.system.description).toBe('Autonomous worker');
      expect(sanitizedConfig.model.provider).toBe('ollama');
      expect(sanitizedConfig.model.model).toBe('gemma4-soul:latest');
      expect(sanitizedConfig.model.temperature).toBe(0.7);
      expect(sanitizedConfig.model.maxTokens).toBe(4096);
      expect(sanitizedConfig.fallback.enabled).toBe(true);
      expect(sanitizedConfig.fallback.provider).toBe('custom');
      expect(sanitizedConfig.fallback.maxRetries).toBe(3);
      expect(sanitizedConfig.channels.discord.enabled).toBe(true);
      expect(sanitizedConfig.channels.discord.webhookUrl).toBe('https://discord.com/api/webhooks/123/abc');
    });

    it('normalizes standalone corrupted string to 11434', () => {
      expect(sanitizeConfigString('11434host:11434')).toBe('11434');
      expect(sanitizeConfigString('host:11434')).toBe('11434');
      expect(sanitizeConfigString('http://localhost:11434host:11434')).toBe('http://localhost:11434');
      expect(sanitizeConfigString('http://localhost:11434')).toBe('http://localhost:11434');
    });

    it('normalizes serialized config JSON string containing 11434host:11434', () => {
      const rawJson = JSON.stringify({
        endpoint: 'http://localhost:11434host:11434',
        port: '11434host:11434',
        provider: 'ollama',
      });
      const sanitizedJson = sanitizeConfigString(rawJson);
      expect(sanitizedJson).not.toContain('11434host:11434');
      const parsed = JSON.parse(sanitizedJson);
      expect(parsed.endpoint).toBe('http://localhost:11434');
      expect(parsed.port).toBe('11434');
      expect(parsed.provider).toBe('ollama');
    });
  });

  describe('OpenClaw Discord applicationId sanitization', () => {
    it('strips placeholder applicationId 1234567890 and env: refs while preserving real Discord IDs', () => {
      const withDummy = sanitizeOpenClawNativeObject({
        channels: {
          discord: {
            enabled: true,
            token: 'env:OPENCLAW_DISCORD_TOKEN',
            applicationId: '1234567890',
          },
        },
      });
      expect(withDummy.channels.discord).not.toHaveProperty('applicationId');

      const generatedDummy = JSON.parse(
        generateOpenClawJson({
          channels: {
            discord: {
              enabled: true,
              botToken: 'env:OPENCLAW_DISCORD_TOKEN',
              clientId: '1234567890',
            },
          },
        })
      );
      expect(generatedDummy.channels.discord).not.toHaveProperty('applicationId');

      const generatedReal = JSON.parse(
        generateOpenClawJson({
          channels: {
            discord: {
              enabled: true,
              botToken: 'env:OPENCLAW_DISCORD_TOKEN',
              clientId: '1474386411699306537',
            },
          },
        })
      );
      expect(generatedReal.channels.discord.applicationId).toBe('1474386411699306537');
    });
  });
});

