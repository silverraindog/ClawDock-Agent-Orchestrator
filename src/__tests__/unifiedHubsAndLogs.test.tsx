import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConfigPreflightPanel } from '../components/ConfigPreflightPanel';
import { AuthorizeContainerModal } from '../components/AuthorizeContainerModal';
import { DockerLogsInspector } from '../components/DockerLogsInspector';
import { TabLoadingFallback } from '../components/TabLoadingFallback';
import { isNavItemActive, resolvePrimaryNavTab } from '../config/navigation';
import { runConfigPreflight } from '../utils/configPreflight';

describe('navigation hub resolution', () => {
  it('maps sub-tabs to unified Memory and Skills primary nav items', () => {
    expect(resolvePrimaryNavTab('everos')).toBe('memory-backend');
    expect(resolvePrimaryNavTab('memory-backend')).toBe('memory-backend');
    expect(resolvePrimaryNavTab('agent-skills')).toBe('skills');
    expect(resolvePrimaryNavTab('skills')).toBe('skills');
    expect(isNavItemActive('everos', 'memory-backend')).toBe(true);
    expect(isNavItemActive('agent-skills', 'skills')).toBe(true);
    expect(isNavItemActive('dashboard', 'skills')).toBe(false);
  });
});

describe('ConfigPreflightPanel and AuthorizeContainerModal integration', () => {
  it('renders blockers and disables Authorize & Execute when preflight fails', () => {
    const report = runConfigPreflight('openclaw', {
      model: { provider: 'ollama', model: '', baseUrl: 'http://11434host:11434' },
      gateway: { mode: 'local' },
    });

    const html = renderToStaticMarkup(
      <AuthorizeContainerModal
        state={{
          isOpen: true,
          restartContainer: true,
          agentId: 'openclaw',
          agentName: 'OpenClaw',
          model: 'default',
          provider: 'ollama',
          containerId: 'openclaw-gateway',
          webhookNotificationsEnabled: true,
          preflightReport: report,
        }}
        onClose={() => {}}
        onToggleWebhookNotifications={() => {}}
        onSaveFileOnly={() => {}}
        onAuthorizeAndExecute={() => {}}
      />
    );

    expect(html).toContain('data-testid="config-preflight-panel"');
    expect(html).toContain('Pre-flight Blocked');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Resolve Blockers First');
  });

  it('renders pass summary cleanly inside ConfigPreflightPanel', () => {
    const report = runConfigPreflight('zeroclaw', {
      model: { provider: 'ollama', model: 'qwen3:8b', baseUrl: 'http://192.168.1.49:11434' },
    });
    const html = renderToStaticMarkup(<ConfigPreflightPanel report={report} />);
    expect(html).toContain('Pre-flight Checks Passed');
    expect(html).toContain('0 warn · 0 block');
  });

  it('renders TabLoadingFallback with accessible status role', () => {
    const html = renderToStaticMarkup(<TabLoadingFallback label="Loading Memory…" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading Memory…');
  });
});

describe('DockerLogsInspector enhanced filter controls', () => {
  it('renders regex toggle, exclude input, and strip timestamps checkbox', () => {
    const html = renderToStaticMarkup(
      <DockerLogsInspector
        agentId="openclaw"
        agentName="OpenClaw"
        isContainerRunning={false}
      />
    );

    expect(html).toContain('id="docker-logs-regex-toggle"');
    expect(html).toContain('id="docker-logs-exclude-input"');
    expect(html).toContain('Strip timestamps on copy');
  });
});
