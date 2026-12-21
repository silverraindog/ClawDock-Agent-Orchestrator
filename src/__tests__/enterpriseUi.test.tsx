import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperatorAuthGate } from '../components/auth/OperatorAuthGate';
import { Navbar } from '../components/Navbar';
import { OperationsTab } from '../components/OperationsTab';
import { PipelineBuilderTab } from '../components/PipelineBuilderTab';
import {
  opsApi,
  rbacApi,
  setOperatorSessionToken,
} from '../utils/api/enterprise';

afterEach(() => {
  setOperatorSessionToken('');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OperatorAuthGate & Navbar session UX', () => {
  const noopBool = async () => true;
  const noop = () => {};

  it('renders Claim Initial Owner Account view on first-run bootstrap', () => {
    const html = renderToStaticMarkup(
      <OperatorAuthGate
        loading={false}
        authBusy={false}
        authError={null}
        onBootstrap={noopBool}
        onLogin={noopBool}
        onRetryStatus={noop}
        status={{
          needsBootstrap: true,
          envPasscodeConfigured: false,
          enforced: false,
          operatorCount: 0,
          tenantCount: 3,
          activeSessionCount: 0,
          session: null,
        }}
      />
    );

    expect(html).toContain('Claim Initial Owner Account');
    expect(html).toContain('Claim Owner &amp; Enter Dashboard');
    expect(html).toContain('Display Name');
  });

  it('renders Sign In lock screen, optional CLAWDOCK_ADMIN_PASSCODE hint, and error alert', () => {
    const html = renderToStaticMarkup(
      <OperatorAuthGate
        loading={false}
        authBusy={false}
        authError="Invalid email or password."
        onBootstrap={noopBool}
        onLogin={noopBool}
        onRetryStatus={noop}
        status={{
          needsBootstrap: false,
          envPasscodeConfigured: true,
          enforced: true,
          operatorCount: 0,
          tenantCount: 3,
          activeSessionCount: 0,
          session: null,
        }}
      />
    );

    expect(html).toContain('Sign in to access fleet dashboards &amp; containers');
    expect(html).toContain('CLAWDOCK_ADMIN_PASSCODE');
    expect(html).toContain('Invalid email or password.');
    expect(html).toContain('role="alert"');
  });

  it('renders operator badge, workspace tenant selector, and logout button in Navbar', () => {
    const html = renderToStaticMarkup(
      <Navbar
        agents={[
          { id: 'hermes-agent', name: 'Hermes Agent', status: 'running', defaultPort: 18790, uptimeSeconds: 120 },
        ]}
        selectedAgentId="hermes-agent"
        onSelectAgent={noop}
        dockerInfo={{ runningContainers: 1, totalContainers: 4, dockerAvailable: true } as any}
        onRefreshDetect={noop}
        onToggleContainer={noop}
        onRestartContainer={noop}
        onOpenExport={noop}
        onOpenDiscovery={noop}
        onOpenUpdates={noop}
        tenants={[
          { id: 'default', name: 'Default Organization' },
          { id: 'production', name: 'Production' },
        ]}
        operatorSession={{
          operatorId: 'op-1',
          email: 'lead@clawdock.local',
          displayName: 'Lead Operator',
          role: 'owner',
          tenantIds: ['default', 'production'],
          activeTenantId: 'production',
          permissions: ['config:write'],
          expiresAt: '2026-12-31T00:00:00.000Z',
        }}
        onSwitchTenant={noop}
        onLogout={noop}
      />
    );

    expect(html).toContain('Lead Operator');
    expect(html).toContain('owner');
    expect(html).toContain('Default Organization');
    expect(html).toContain('Production');
    expect(html).toContain('Sign out and clear in-memory session token');
  });
});

describe('Autonomous Operations & Live Pipeline Builder UI', () => {
  it('renders live execution controls and task input in PipelineBuilderTab', () => {
    const html = renderToStaticMarkup(<PipelineBuilderTab />);
    expect(html).toContain('MCP Agent Pipeline Visualizer');
    expect(html).toContain('Dry-Run');
    expect(html).toContain('Run Live');
    expect(html).toContain('Inspect PR diff and sync telemetry memory');
  });

  it('renders anomaly detection, playbook automation, and telemetry sections in OperationsTab', () => {
    const html = renderToStaticMarkup(<OperationsTab />);
    expect(html).toContain('Anomaly Detection');
    expect(html).toContain('Incident Playbooks');
    expect(html).toContain('Cluster Federation');
    expect(html).toContain('Alert Webhooks');
    expect(html).toContain('Time-Series Trends');
  });
});

describe('In-Memory Bearer Session & Enterprise API Client', () => {
  it('sends Authorization Bearer token when set in memory and clears cleanly on logout/reset', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; method: string; body?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers as Record<string, string>) || {};
        calls.push({
          url,
          headers,
          method: init?.method || 'GET',
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        return new Response(JSON.stringify({ success: true, activeTenantId: 'production' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    setOperatorSessionToken('cd_in_memory_secret_token');
    await rbacApi.status();
    await rbacApi.switchTenant('production');
    await opsApi.setPlaybookScheduler(true);
    await opsApi.runPipeline('pipe_default_research', 'Run smoke test');

    expect(calls[0].headers.Authorization).toBe('Bearer cd_in_memory_secret_token');
    expect(calls[1].url).toBe('/api/rbac/tenant');
    expect(calls[2].url).toBe('/api/playbooks/scheduler');
    expect(calls[3].url).toBe('/api/pipelines/pipe_default_research/run');
    expect(calls[3].body).toContain('Run smoke test');

    setOperatorSessionToken('');
    await rbacApi.status();
    expect(calls[4].headers.Authorization).toBeUndefined();
  });
});

import { OperatorProfileModal } from '../components/auth/OperatorProfileModal';
import { GlobalAlertsPopover } from '../components/navigation/GlobalAlertsPopover';
import {
  ComposePreviewEditor,
  buildComposePreviewYaml,
  validateComposeYaml,
} from '../components/docker/ComposePreviewEditor';

describe('Operator Profile, Alerts Feed, and Compose Preview UI', () => {
  it('renders OperatorProfileModal with workspace, password form, and active sessions list', () => {
    const html = renderToStaticMarkup(
      <OperatorProfileModal
        isOpen={true}
        onClose={() => {}}
        onLogout={() => {}}
        session={{
          operatorId: 'op-1',
          email: 'lead@clawdock.local',
          displayName: 'Lead Operator',
          role: 'owner',
          tenantIds: ['default', 'staging'],
          activeTenantId: 'staging',
          permissions: ['config:write', 'vault:write'],
          expiresAt: '2026-12-31T00:00:00.000Z',
        }}
        tenants={[
          { id: 'default', name: 'Default Org' },
          { id: 'staging', name: 'Staging Cluster' },
        ]}
        initialSessions={[
          {
            id: 'abcd1234ef56',
            operatorId: 'op-1',
            email: 'lead@clawdock.local',
            displayName: 'Lead Operator',
            role: 'owner',
            activeTenantId: 'staging',
            createdAt: '2026-12-01T00:00:00.000Z',
            expiresAt: '2026-12-31T00:00:00.000Z',
            isCurrent: true,
          },
        ]}
      />
    );

    expect(html).toContain('Change Operator Password');
    expect(html).toContain('Active Sessions (1)');
    expect(html).toContain('Staging Cluster');
    expect(html).toContain('Revoke &amp; Sign Out');
  });

  it('renders GlobalAlertsPopover combining fleet alerts, anomalies, and playbook executions', () => {
    const html = renderToStaticMarkup(
      <GlobalAlertsPopover
        defaultOpen={true}
        onNavigate={() => {}}
        fleetAlerts={[
          {
            id: 'a1',
            signature: 'sig1',
            severity: 'critical',
            category: 'runtime',
            title: 'Hermes container error',
            description: 'Container stopped unexpectedly',
            agentId: 'hermes-agent',
            targetTab: 'agent-logs',
            actionLabel: 'Inspect Logs',
          },
        ]}
        initialAnomalies={[
          { id: 'an1', title: 'EWMA latency spike', summary: 'Latency +3.2σ', severity: 'warning' },
        ]}
        initialExecutions={[
          { id: 'ex1', playbookName: 'Auto Snapshot', reason: 'error spike', status: 'succeeded', dryRun: true },
        ]}
      />
    );

    expect(html).toContain('Hermes container error');
    expect(html).toContain('EWMA latency spike');
    expect(html).toContain('Auto Snapshot');
  });

  it('generates and validates Compose preview YAML and renders diagnostics matrix', () => {
    const agents = [
      { id: 'hermes-agent', name: 'Hermes Agent', status: 'running', defaultPort: 18790, dockerImage: 'hermes:latest', cpuUsagePct: 4, memoryUsageMb: 256 },
      { id: 'zeroclaw', name: 'ZeroClaw', status: 'stopped', defaultPort: 18791, dockerImage: 'zeroclaw:latest', cpuUsagePct: 0, memoryUsageMb: 0 },
    ] as any[];

    const yaml = buildComposePreviewYaml(agents);
    expect(yaml).toContain('hermes-agent:');
    expect(yaml).toContain('127.0.0.1:18790:18790');

    const conflictIssues = validateComposeYaml('services:\n  a:\n    ports:\n      - "8080:8080"\n  b:\n    ports:\n      - "8080:8080"\n    privileged: true\n');
    expect(conflictIssues.some((i) => i.severity === 'error' && i.message.includes('Duplicate host port'))).toBe(true);
    expect(conflictIssues.some((i) => i.severity === 'warning' && i.message.includes('Privileged'))).toBe(true);

    const html = renderToStaticMarkup(
      <ComposePreviewEditor
        agents={agents}
        dockerInfo={{ dockerAvailable: true, runningContainers: 1, totalContainers: 2 } as any}
      />
    );
    expect(html).toContain('Live Container Diagnostics Matrix');
    expect(html).toContain('Interactive Compose Preview &amp; Validator');
    expect(html).toContain('docker inspect');
  });
});
