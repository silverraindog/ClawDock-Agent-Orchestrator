import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { computeConfigDiff, formatConfigDiffSummary } from '../utils/configDiff';
import { ConfigDiffViewer } from '../components/ConfigDiffViewer';
import { FleetPreflightMatrix } from '../components/FleetPreflightMatrix';
import { CommandPaletteModal } from '../components/CommandPaletteModal';
import { BackendParityPanel } from '../components/BackendParityPanel';
import { AuthorizeContainerModal } from '../components/AuthorizeContainerModal';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';

describe('computeConfigDiff and ConfigDiffViewer', () => {
  it('computes added, changed, and removed fields while masking plaintext secrets', () => {
    const prev = {
      model: { provider: 'ollama', model: 'llama3', apiKey: 'sk-oldsecret12345' },
      channels: { discord: { enabled: true, botToken: 'env:OPENCLAW_DISCORD_TOKEN' } },
      extraFlag: true,
    };
    const next = {
      model: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-newsecret98765' },
      channels: { discord: { enabled: true, botToken: 'env:OPENCLAW_DISCORD_TOKEN' } },
      newSetting: 'enabled',
    };

    const entries = computeConfigDiff(prev, next);
    const byPath = new Map(entries.map((e) => [e.path, e]));

    expect(byPath.get('model.provider')?.kind).toBe('changed');
    expect(byPath.get('model.model')?.after).toBe('gpt-4o');
    expect(byPath.get('extraFlag')?.kind).toBe('removed');
    expect(byPath.get('newSetting')?.kind).toBe('added');

    // Secret values masked, env references untouched
    const apiKeyDiff = byPath.get('model.apiKey');
    expect(apiKeyDiff?.sensitive).toBe(true);
    expect(apiKeyDiff?.before).not.toContain('oldsecret');
    expect(apiKeyDiff?.after).not.toContain('newsecret');
    expect(byPath.has('channels.discord.botToken')).toBe(false);

    expect(formatConfigDiffSummary(entries)).toContain('changed');

    const html = renderToStaticMarkup(
      <ConfigDiffViewer entries={entries} onRollback={() => {}} />
    );
    expect(html).toContain('data-testid="config-diff-viewer"');
    expect(html).toContain('data-testid="config-diff-rollback-btn"');
    expect(html).toContain('Rollback to Last Snapshot');
  });

  it('renders ConfigDiffViewer inside AuthorizeContainerModal when configDiff is supplied', () => {
    const diff = computeConfigDiff(
      { model: { model: 'llama3' } },
      { model: { model: 'qwen3:8b' } }
    );
    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{
          isOpen: true,
          restartContainer: true,
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          model: 'qwen3:8b',
          provider: 'ollama',
          containerId: 'openclaw-gateway',
          webhookNotificationsEnabled: true,
          configDiff: diff,
        }}
        onClose={() => {}}
        onToggleWebhookNotifications={() => {}}
        onSaveFileOnly={() => {}}
        onAuthorizeAndExecute={() => {}}
        onRollbackConfig={() => {}}
      />
    );
    expect(html).toContain('data-testid="config-diff-viewer"');
    expect(html).toContain('qwen3:8b');
  });
});

describe('FleetPreflightMatrix', () => {
  it('renders all four agents side by side', () => {
    const html = renderToStaticMarkup(
      <FleetPreflightMatrix
        agents={INITIAL_AGENTS}
        configs={DEFAULT_CONFIGS}
        onSelectAgentTab={() => {}}
      />
    );
    expect(html).toContain('data-testid="fleet-preflight-matrix"');
    expect(html).toContain('data-testid="fleet-card-hermes-agent"');
    expect(html).toContain('data-testid="fleet-card-zeroclaw"');
    expect(html).toContain('data-testid="fleet-card-openclaw"');
    expect(html).toContain('data-testid="fleet-card-picoclaw"');
  });
});

describe('CommandPaletteModal and BackendParityPanel', () => {
  it('renders searchable command palette with agent switching and navigation items', () => {
    const html = renderToStaticMarkup(
      <CommandPaletteModal
        isOpen={true}
        onClose={() => {}}
        agents={INITIAL_AGENTS}
        selectedAgentId="openclaw"
        onSelectAgent={() => {}}
        onNavigateTab={() => {}}
      />
    );
    expect(html).toContain('data-testid="command-palette-modal"');
    expect(html).toContain('data-testid="command-palette-input"');
    expect(html).toContain('Switch to OpenClaw');
    expect(html).toContain('API Diagnostics');
  });

  it('renders BackendParityPanel shell cleanly', () => {
    const html = renderToStaticMarkup(<BackendParityPanel />);
    expect(html).toContain('data-testid="backend-parity-panel"');
    expect(html).toContain('Backend Parity');
  });
});
