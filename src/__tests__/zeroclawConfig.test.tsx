import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { ZeroClawSettings } from '../components/ZeroClawSettings';
import { INITIAL_AGENTS, DEFAULT_CONFIGS } from '../data/defaults';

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

  it('supports embedded ZeroClawSettings rendering without duplicate outer header', () => {
    const embeddedHtml = renderToStaticMarkup(<ZeroClawSettings embedded />);
    expect(embeddedHtml).toContain('ZeroClaw Runtime Profile Fields');
    expect(embeddedHtml).toContain('Reload Live Form');
    expect(embeddedHtml).not.toContain('ZeroClaw Configuration');
  });
});
