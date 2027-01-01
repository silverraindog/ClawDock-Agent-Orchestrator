import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import * as YAML from 'js-yaml';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentsRouter } from '../../server/routesAgents';
import { createStateRouter } from '../../server/routesState';
import { ConsoleTab } from '../components/ConsoleTab';
import { DashboardTab } from '../components/DashboardTab';
import { VerifiedUpdatesTab } from '../components/VerifiedUpdatesTab';
import { SwarmFleetCommandWidget } from '../components/dashboard/SwarmFleetCommandWidget';
import { HostSetupWizardModal } from '../components/onboarding/HostSetupWizardModal';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  vi.restoreAllMocks();
});

async function listenEphemeral(app: express.Express): Promise<string> {
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  servers.push(srv);
  const addr = srv.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return `http://127.0.0.1:${addr.port}`;
}

function buildAgentsRouter(overrides: Partial<Parameters<typeof createAgentsRouter>[0]> = {}) {
  return createAgentsRouter({
    AGENT_CONTAINER_MAPPING: {
      'hermes-agent': ['hermes-agent'],
      zeroclaw: ['zeroclaw'],
      openclaw: ['openclaw-gateway', 'openclaw'],
      picoclaw: ['picoclaw-launcher'],
    },
    ALLOWED_LOG_AGENT_IDS: new Set(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']),
    SAFE_CONTAINER_REF_RE: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/,
    getAgentStates: () => ({
      'hermes-agent': {
        status: 'running',
        containerName: 'hermes-agent',
        containerId: 'c1',
        dockerImage: 'ghcr.io/silverraindog/clawdock-hermes-agent:0.30.0',
      },
      zeroclaw: { status: 'stopped', containerName: 'zeroclaw' },
      openclaw: { status: 'stopped', containerName: 'openclaw-gateway' },
      picoclaw: { status: 'stopped', containerName: 'picoclaw-launcher' },
    }),
    agentStatsHistory: {},
    cachedContainerTargets: new Map(),
    clampLogTail: (n: unknown) => (typeof n === 'number' ? n : 100),
    clearedLogAgents: new Set(),
    computeAgentUptimeSeconds: () => 120,
    execDockerLogsAsync: async () => ({ stdout: '', stderr: '' }),
    generateAgentPoint: () => ({
      timestamp: '12:00',
      cpu: 0,
      memoryMb: 0,
      latencyMs: null,
      tokensPerSec: 0,
      errorRate: 0,
      uptimePct: 0,
      uptime: 0,
      available: false,
      source: 'unavailable',
    }),
    getAgentConfigData: (id: string) => DEFAULT_CONFIGS[id as keyof typeof DEFAULT_CONFIGS] || {},
    getAgentImageForVersion: (id: string, version: string) =>
      `ghcr.io/silverraindog/clawdock-${id}:${version}`,
    getDockerExecEnv: () => process.env,
    handleSaveAgentConfig: (_req, res) => res.json({ success: true }),
    hasDockerControlChannel: () => true,
    loadClawdockPersistence: () => ({}),
    mergeDockerLogStreams: () => '',
    resolveAgentContainerTarget: () => 'hermes-agent',
    resolveDockerSocketPath: () => '/tmp/clawdock.sock',
    sanitizePicoClawRuntimeFilesBeforeStartServer: () => {},
    savePersistentState: () => {},
    syncOpenClawGatewayConfig: () => {},
    getSystemUpdatesStore: () => [],
    ...overrides,
  });
}

function buildStateRouter() {
  return createStateRouter({
    getAgentStates: () => ({
      'hermes-agent': { status: 'running', containerName: 'hermes-agent', version: '0.30.0' },
      zeroclaw: { status: 'stopped', containerName: 'zeroclaw' },
      openclaw: { status: 'stopped', containerName: 'openclaw-gateway' },
      picoclaw: { status: 'stopped', containerName: 'picoclaw-launcher' },
    }),
    setAgentStates: () => {},
    agentStatsHistory: {},
    getCachedLLMHealth: () => null,
    checkLLMProvidersHealth: async () => ({ status: 'healthy', providers: [] }),
    configMigrator: { migrate: (p: unknown) => ({ data: p, migrated: false }) },
    generateAgentPoint: () => ({
      timestamp: '12:00',
      cpu: 0,
      memoryMb: 0,
      latencyMs: null,
      tokensPerSec: 0,
      errorRate: 0,
      uptimePct: 0,
      uptime: 0,
      available: false,
      source: 'unavailable',
    }),
    getSerializedAgentStates: () => ({
      'hermes-agent': { status: 'running', containerName: 'hermes-agent', version: '0.30.0' },
    }),
    inspectOpenClawConfigFiles: () => ({
      configuredPath: '/home/openclaw/openclaw.json',
      selectedPath: '/home/openclaw/openclaw.json',
      modeExists: true,
    }),
    loadClawdockPersistence: () => ({ gateway: { mode: 'local', port: 18791 } }),
    mergePersistenceSafelyServer: (_next: unknown) => ({}),
    normalizePersistenceVersionsAndSecrets: (p: unknown) => p,
    reconcileWithDocker: async () => ({}),
    saveClawdockPersistence: () => true,
    savePersistentState: () => {},
    syncOpenClawGatewayConfig: () => {},
  });
}

describe('Compose FastAPI sidecar, live stats/rollback, streaming tools, and wizard polish', () => {
  it('defines managed clawdock-python sidecar in docker-compose.yml and PORT-respecting Dockerfile', () => {
    const compose = YAML.load(
      fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8')
    ) as Record<string, any>;

    expect(compose.services['clawdock-python']).toBeDefined();
    expect(compose.services['clawdock-python'].environment).toContain('PORT=8001');
    expect(compose.services['clawdock-python'].depends_on['clawdock-socket-relay'].condition).toBe(
      'service_healthy'
    );
    expect(compose.services['clawdock-orchestrator'].environment).toContain(
      'PYTHON_BACKEND_URL=http://clawdock-python:8001'
    );
    expect(compose.services['clawdock-orchestrator'].depends_on['clawdock-python'].condition).toBe(
      'service_started'
    );

    const pyDockerfile = fs.readFileSync(
      path.resolve(process.cwd(), 'python_backend/Dockerfile'),
      'utf8'
    );
    expect(pyDockerfile).toContain('--port ${PORT:-3000}');
  });

  it('returns live container metrics from queryDockerContainerStats and handles rollback dry-run & offline gating', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      buildAgentsRouter({
        queryDockerContainerStats: async (target: string) => ({
          time: '12:00:00',
          timestamp: '12:00:00',
          cpu: 14.5,
          memoryMb: 256,
          memoryPct: 32.0,
          latencyMs: 18,
          tokensPerSec: 0,
          errorRate: 0,
          uptimePct: 100,
          uptime: 1,
          available: true,
          source: `docker-stats:${target}`,
        }),
      })
    );
    const baseUrl = await listenEphemeral(app);

    const statsRes = await fetch(`${baseUrl}/api/agents/hermes-agent/stats`);
    const statsJson = await statsRes.json();
    expect(statsRes.status).toBe(200);
    expect(statsJson.available).toBe(true);
    expect(statsJson.memoryUsageMb).toBe(256);
    expect(statsJson.cpuUsagePct).toBe(14.5);

    const missingVerRes = await fetch(`${baseUrl}/api/agents/hermes-agent/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingVerRes.status).toBe(400);

    const dryRunRes = await fetch(`${baseUrl}/api/agents/hermes-agent/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '0.29.0', dryRun: true }),
    });
    const dryRunJson = await dryRunRes.json();
    expect(dryRunRes.status).toBe(200);
    expect(dryRunJson.dryRun).toBe(true);
    expect(dryRunJson.targetImage).toContain('0.29.0');

    const offlineApp = express();
    offlineApp.use(express.json());
    offlineApp.use(buildAgentsRouter({ hasDockerControlChannel: () => false }));
    const offlineUrl = await listenEphemeral(offlineApp);

    const offlineRollback = await fetch(`${offlineUrl}/api/agents/hermes-agent/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '0.29.0' }),
    });
    expect(offlineRollback.status).toBe(503);
  });

  it('streams SSE tool_call, tool_result, delta, and done events on POST /api/chat/stream', async () => {
    const app = express();
    app.use(express.json());
    app.use(buildStateRouter());
    const baseUrl = await listenEphemeral(app);

    const res = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'hermes-agent', message: 'Inspect health' }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const sseText = await res.text();
    expect(sseText).toContain('event: tool_call');
    expect(sseText).toContain('event: tool_result');
    expect(sseText).toContain('inspect_agent_runtime');
    expect(sseText).toContain('event: delta');
    expect(sseText).toContain('event: done');
  });

  it('renders HostSetupWizardModal, streamlined Dashboard/Console live tools, and VerifiedUpdates rollback action', () => {
    const wizardHtml = renderToStaticMarkup(
      <HostSetupWizardModal
        isOpen
        onClose={vi.fn()}
        onNavigateTab={vi.fn()}
        onRefreshDetect={vi.fn()}
        onAddToast={vi.fn()}
      />
    );
    expect(wizardHtml).toContain('role="dialog"');
    expect(wizardHtml).toContain('Host Setup &amp; Failure Remediation Wizard');
    expect(wizardHtml).toContain('Repair Bot .env Files');
    expect(wizardHtml).toContain('data-testid="wizard-onboard-gateway-btn"');

    const consoleHtml = renderToStaticMarkup(
      <ConsoleTab
        agent={INITIAL_AGENTS[0]}
        messages={[
          {
            id: 'm1',
            sender: 'agent',
            agentId: 'hermes-agent',
            content: 'Runtime container inspected cleanly.',
            timestamp: '12:01',
            toolCalls: [
              {
                id: 'tc-1',
                tool: 'inspect_agent_runtime',
                args: { agentId: 'hermes-agent' },
                status: 'completed',
                durationMs: 24,
                result: '{"status":"running","memoryUsageMb":256}',
              },
            ],
          },
        ]}
        execHistory={[]}
        bulkOperationLogs={[]}
        onSendMessage={vi.fn()}
        onClearHistory={vi.fn()}
        isThinking={false}
      />
    );
    expect(consoleHtml).toContain('data-testid="chat-tool-calls"');
    expect(consoleHtml).toContain('inspect_agent_runtime');
    expect(consoleHtml).toContain('24ms');
    expect(consoleHtml).toContain('Live Tool Execution (1)');

    const dashboardHtml = renderToStaticMarkup(
      <DashboardTab
        agent={INITIAL_AGENTS[0]}
        config={DEFAULT_CONFIGS['hermes-agent']}
        dockerInfo={{
          dockerAvailable: false,
          daemonVersion: '',
          operatingSystem: '',
          totalContainers: 0,
          runningContainers: 0,
          socketPath: '',
          environment: 'mock_simulation',
        }}
        skills={[]}
        mcpServers={[]}
        onNavigateTab={vi.fn()}
        onInstallAgent={vi.fn()}
        onDetectAgent={vi.fn()}
        onOpenDiscovery={vi.fn()}
      />
    );
    expect(dashboardHtml).toContain('Overview &amp; Control');
    expect(dashboardHtml).toContain('Live Telemetry &amp; Logs');
    expect(dashboardHtml).not.toContain('Cluster v0.29.0');

    const swarmHtml = renderToStaticMarkup(
      <SwarmFleetCommandWidget
        agents={INITIAL_AGENTS}
        configs={DEFAULT_CONFIGS}
        onNavigateTab={vi.fn()}
      />
    );
    expect(swarmHtml).not.toContain('Cluster v0.29.0');

    const updatesHtml = renderToStaticMarkup(
      <VerifiedUpdatesTab selectedAgentId="hermes-agent" />
    );
    expect(updatesHtml).toContain('data-testid="rollback-agent-btn-hermes-agent"');
  });
});
