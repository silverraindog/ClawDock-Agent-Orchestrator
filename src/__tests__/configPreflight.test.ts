import { describe, expect, it } from 'vitest';
import { isSupportedAgentId, runConfigPreflight } from '../utils/configPreflight';

describe('runConfigPreflight', () => {
  it('recognizes all four supported agents and rejects unknown ids', () => {
    expect(isSupportedAgentId('hermes-agent')).toBe(true);
    expect(isSupportedAgentId('zeroclaw')).toBe(true);
    expect(isSupportedAgentId('openclaw')).toBe(true);
    expect(isSupportedAgentId('picoclaw')).toBe(true);
    expect(isSupportedAgentId('unknown-agent')).toBe(false);
  });

  it('blocks empty model names and corrupted base URLs for ZeroClaw', () => {
    const report = runConfigPreflight('zeroclaw', {
      model: { provider: 'ollama', model: '', baseUrl: 'http://11434host:11434' },
    });
    expect(report.canProceed).toBe(false);
    const ids = report.blockers.map((b) => b.id);
    expect(ids).toContain('model-name');
    expect(ids).toContain('model-base-url');
  });

  it('blocks OpenClaw dummy applicationId and legacy disallowed channel keys', () => {
    const report = runConfigPreflight(
      'openclaw',
      {
        model: { provider: 'ollama', model: 'qwen3:8b', baseUrl: 'http://192.168.1.49:11434' },
        gateway: { mode: 'local' },
        channels: {
          discord: { enabled: true, botToken: 'env:OPENCLAW_DISCORD_TOKEN', clientId: '1234567890' },
        },
      },
      {
        manualNativeContent: JSON.stringify({
          channels: {
            telegram: { allowedUsers: ['1'] },
            discord: { applicationId: '1234567890' },
          },
        }),
      }
    );

    expect(report.canProceed).toBe(false);
    const ids = report.blockers.map((b) => b.id);
    expect(ids).toContain('openclaw-discord-appid');
    expect(ids).toContain('openclaw-legacy-keys');
  });

  it('warns on invalid PicoClaw version, plaintext secret, and missing Discord token', () => {
    const report = runConfigPreflight('picoclaw', {
      version: 'not-an-int',
      model: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-testsecretvalue123456789' },
      channels: { discord: { enabled: true, botToken: '' } },
    });
    expect(report.canProceed).toBe(true);
    const warningIds = report.warnings.map((w) => w.id);
    expect(warningIds).toContain('plaintext-secrets');
    expect(warningIds).toContain('discord-token');
    expect(warningIds).toContain('picoclaw-version');
  });

  it('validates Hermes MoA configuration and EverOS endpoint URLs', () => {
    const warnReport = runConfigPreflight('hermes-agent', {
      model: { provider: 'ollama', model: 'gemma4', baseUrl: 'http://localhost:11434' },
      moa: { enabled: true, proposerModels: [], aggregatorModel: '' },
      storage: { memoryBackend: 'everos', vectorDbUrl: 'everos:8888' },
    });
    expect(warnReport.canProceed).toBe(false);
    expect(warnReport.warnings.map((w) => w.id)).toContain('hermes-moa-models');
    expect(warnReport.blockers.map((b) => b.id)).toContain('everos-url');

    const okReport = runConfigPreflight('hermes-agent', {
      model: { provider: 'ollama', model: 'gemma4', baseUrl: 'http://localhost:11434' },
      moa: { enabled: true, proposerModels: ['qwen3:8b'], aggregatorModel: 'gemma4' },
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos:8888' },
    });
    expect(okReport.ok).toBe(true);
    expect(okReport.canProceed).toBe(true);
  });

  it('blocks malformed manual native JSON syntax', () => {
    const report = runConfigPreflight(
      'openclaw',
      {
        model: { provider: 'ollama', model: 'qwen3:8b', baseUrl: 'http://localhost:11434' },
        gateway: { mode: 'local' },
      },
      { manualNativeContent: '{ invalid json' }
    );
    expect(report.canProceed).toBe(false);
    expect(report.blockers.map((b) => b.id)).toContain('native-json-syntax');
  });
});
