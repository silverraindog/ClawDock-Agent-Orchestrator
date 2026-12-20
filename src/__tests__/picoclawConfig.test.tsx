import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { PicoClawSettings, configPatch } from '../components/PicoClawSettings';
import { generatePicoClawJson, parseNativeConfigToSchema } from '../utils/configParser';

describe('PicoClaw unified configuration interface', () => {
  it('renders the same unified configuration interface and action toolbar as other agents', () => {
    const html = renderToStaticMarkup(
      <ConfigTab
        agentId="picoclaw"
        config={DEFAULT_CONFIGS.picoclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
        onInjectConfig={vi.fn()}
        onSaveLastKnownGoodCheckpoint={vi.fn()}
        onExecuteCommand={vi.fn()}
      />
    );

    expect(html).toContain('PicoClaw Configuration');
    expect(html).toContain('picoclaw.json');
    expect(html).toContain('Save File');
    expect(html).toContain('Save &amp; Apply to Agent');
    expect(html).toContain('Inject from Container');
    expect(html).toContain('Pin Checkpoint');
    expect(html).toContain('Launcher Settings');
    expect(html).toContain('Environment Files');
    expect(html).toContain('Model &amp; Providers');
    expect(html).toContain('MoA &amp; Failover');
    expect(html).toContain('Channels');
    expect(html).toContain('Memory Backend');
    expect(html).toContain('System &amp; Security');
    expect(html).toContain('Native (picoclaw.json)');
    expect(html).toContain('Checkpoints');
    expect(html).toContain('Primary Model &amp; Provider Endpoint');
    expect(html).toContain('e.g. picoclaw status');
    expect(html).not.toContain('PicoClaw saves are disabled');
  });

  it('opens the picoclaw.json native editor view with integer version when initialNative is true', () => {
    const html = renderToStaticMarkup(
      <ConfigTab
        agentId="picoclaw"
        initialNative
        config={DEFAULT_CONFIGS.picoclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onSaveConfig={vi.fn()}
        onResetDefaults={vi.fn()}
      />
    );

    expect(html).toContain('Live editing');
    expect(html).toContain('picoclaw.json');
    expect(html).toContain('Regenerate from UI');
    expect(html).not.toContain('&quot;version&quot;: &quot;1.0.0&quot;');
  });

  it('generates PicoClaw JSON with integer version, strict native fields, and preserves custom native versions/sections', () => {
    const generated = JSON.parse(generatePicoClawJson(DEFAULT_CONFIGS.picoclaw));
    expect(generated.version).toBe(2);
    expect(typeof generated.version).toBe('number');
    expect(generated.agents?.defaults?.model_name).toBe('qwen2.5-coder:7b');
    expect(Array.isArray(generated.model_list)).toBe(true);
    for (const disallowed of ['agentId', 'customEnv', 'fallback', 'moa', 'model', 'providerMapping', 'security', 'storage', 'system']) {
      expect(generated).not.toHaveProperty(disallowed);
    }

    const upstreamExisting = JSON.stringify({
      version: 3,
      events: { logging: { enabled: true } },
      evolution: { enabled: false, mode: 'observe' },
      agents: { defaults: { model_name: 'old-model', temperature: 0.7 } },
      model_list: [{ model_name: 'qwen2.5-coder:7b', provider: 'ollama', model: 'qwen2.5-coder:7b' }],
      channel_list: { telegram: { enabled: false } },
    });
    const merged = JSON.parse(generatePicoClawJson(DEFAULT_CONFIGS.picoclaw, upstreamExisting));
    expect(merged.version).toBe(3);
    expect(merged.agents.defaults.model_name).toBe('qwen2.5-coder:7b');
    expect(merged.channel_list).toEqual({ telegram: { enabled: false } });
    expect(merged).not.toHaveProperty('events');
    expect(merged).not.toHaveProperty('evolution');
  });

  it('syncs channel_list.discord independently when telegram already exists and custom Discord config is present', () => {
    const upstreamTelegramOnly = JSON.stringify({
      version: 2,
      agents: { defaults: { model_name: 'qwen2.5-coder:7b' } },
      model_list: [{ model_name: 'qwen2.5-coder:7b', provider: 'ollama', model: 'qwen2.5-coder:7b' }],
      channel_list: {
        telegram: { enabled: true, type: 'telegram', allow_from: ['@alice'] },
      },
    });
    const customConfig = {
      ...DEFAULT_CONFIGS.picoclaw,
      channels: {
        ...DEFAULT_CONFIGS.picoclaw.channels,
        discord: {
          enabled: true,
          botToken: 'env:CUSTOM_PICOCLAW_DISCORD',
          guildIds: '123456789012345678',
          allowedUsers: '@discord_admin',
          requireMention: true,
        },
      },
    };
    const merged = JSON.parse(generatePicoClawJson(customConfig, upstreamTelegramOnly));
    expect(merged.channel_list.telegram.enabled).toBe(true);
    expect(merged.channel_list.discord).toBeDefined();
    expect(merged.channel_list.discord.enabled).toBe(true);
    expect(merged.channel_list.discord.allow_from).toEqual(['@discord_admin']);
    expect(merged.channel_list.discord.settings.token).toBe('env:CUSTOM_PICOCLAW_DISCORD');
    expect(merged.channel_list.discord.settings.mention_only).toBe(true);

    const parsed = parseNativeConfigToSchema('picoclaw', JSON.stringify(merged), 'json');
    expect(parsed.channels.discord.enabled).toBe(true);
    expect(parsed.channels.discord.allowedUsers).toBe('@discord_admin');
    expect(parsed.channels.discord.requireMention).toBe(true);

    const guildOnly = JSON.parse(
      generatePicoClawJson(
        {
          ...customConfig,
          channels: {
            ...customConfig.channels,
            discord: {
              ...customConfig.channels.discord,
              allowedUsers: '',
              guildIds: '987654321098765432',
            },
          },
        },
        upstreamTelegramOnly
      )
    );
    expect(guildOnly.channel_list.discord.allow_from).toEqual([]);
  });

  it('supports embedded PicoClawSettings rendering with Memory Backend quick access and without duplicate outer header', () => {
    const embeddedHtml = renderToStaticMarkup(
      <PicoClawSettings
        embedded
        config={DEFAULT_CONFIGS.picoclaw}
        allAgents={INITIAL_AGENTS}
        onChangeConfig={vi.fn()}
        onOpenMemoryBackendTab={vi.fn()}
      />
    );
    expect(embeddedHtml).toContain('Sign in to the PicoClaw launcher');
    expect(embeddedHtml).toContain('PicoClaw Launcher Sections &amp; Controls');
    expect(embeddedHtml).toContain('data-testid="picoclaw-settings-memory-backend-btn"');
    expect(embeddedHtml).toContain('Memory Backend (everos)');
    expect(embeddedHtml).toContain('Full Memory Tab');
    expect(embeddedHtml).not.toContain('PicoClaw Configuration');

    const standaloneHtml = renderToStaticMarkup(<PicoClawSettings config={DEFAULT_CONFIGS.picoclaw} />);
    expect(standaloneHtml).toContain('Memory Backend');
    expect(standaloneHtml).toContain('Environment Files');
  });

  it('sends only changed fields, preserving unchanged masked secrets', () => {
    const before = { telegram: { enabled: false, token: '[NOT_HERE]', nested: { a: 1, b: 2 } } };
    const after = { telegram: { enabled: true, token: '[NOT_HERE]', nested: { a: 1 } } };
    expect(configPatch(before, after)).toEqual({ telegram: { enabled: true, nested: { b: null } } });
    expect(configPatch({ allowed: ['old'] }, { allowed: ['new'] })).toEqual({ allowed: ['new'] });
    expect(configPatch(undefined, { enabled: true, interval: 30 })).toEqual({ enabled: true, interval: 30 });
    expect(() => configPatch({ accounts: [{ token: '[NOT_HERE]' }] }, { accounts: [] })).toThrow('masked secrets');
  });
});

