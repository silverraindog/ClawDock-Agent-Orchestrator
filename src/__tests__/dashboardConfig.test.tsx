import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DashboardTab } from '../components/DashboardTab';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';

describe('Dashboard configuration', () => {
  it('renders an unknown isolation mode when older settings lack sandboxMode', () => {
    const config = {
      ...DEFAULT_CONFIGS.picoclaw,
      security: { ...DEFAULT_CONFIGS.picoclaw.security, sandboxMode: undefined },
    };
    const html = renderToStaticMarkup(<DashboardTab
      agent={INITIAL_AGENTS.find(agent => agent.id === 'picoclaw')!}
      config={config}
      dockerInfo={{
        dockerAvailable: false, daemonVersion: '', operatingSystem: '', totalContainers: 0,
        runningContainers: 0, socketPath: '', environment: 'mock_simulation',
      }}
      skills={[]}
      mcpServers={[]}
      onNavigateTab={vi.fn()}
      onInstallAgent={vi.fn()}
      onDetectAgent={vi.fn()}
      onOpenDiscovery={vi.fn()}
    />);
    expect(html).toContain('Isolation mode unavailable');
    expect(html).toContain('Unknown');
    expect(html).toContain('data-testid="dashboard-memory-backend-card"');
    expect(html).toContain('Memory Backend');
    expect(html).toContain('/data/everos/memories/picoclaw');
  });
});

