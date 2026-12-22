import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { generateAgentPoint } from '../../server/dockerControl';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import { ConfigDiffRollbackBar } from '../components/config/ConfigDiffRollbackBar';
import { ComposePreviewEditor } from '../components/docker/ComposePreviewEditor';
import { ResourceUtilizationWidget } from '../components/ResourceUtilizationWidget';
import { SystemHealthStatusIndicatorWidget } from '../components/dashboard/HealthMonitors';
import { AgentResourceTrendChart, ResourceMonitorWidget } from '../components/dashboard/TelemetryCharts';
import type { AgentFullConfig, AgentInfo } from '../types';

const read = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

function makeAgent(overrides: Partial<AgentInfo> = {}): AgentInfo {
  const base = INITIAL_AGENTS[0];
  return {
    id: base.id,
    name: base.name,
    tagline: base.tagline,
    framework: base.framework,
    language: base.language,
    defaultPort: base.defaultPort,
    dockerImage: base.dockerImage,
    status: 'stopped',
    containerId: '',
    containerName: 'hermes-agent',
    version: '1.0.0',
    memoryUsageMb: 0,
    cpuUsagePct: 0,
    uptimeSeconds: 0,
    uptimeHistory: [],
    latencyHistory: [],
    avgLatencyMs: 0,
    uptimePct: 0,
    description: base.description,
    capabilities: base.capabilities,
    docsUrl: base.docsUrl,
    repoUrl: base.repoUrl,
    ...overrides,
  };
}

describe('Honest telemetry, Offline/N/A states, ConfigDiffRollbackBar, and TypeScript cleanup', () => {
  it('generateAgentPoint returns deterministic unavailable points instead of synthetic Math.random data', () => {
    const runningPt = generateAgentPoint('hermes-agent', 'running', '12:00:00');
    expect(runningPt).toEqual({
      time: '12:00:00',
      cpu: null,
      memoryMb: null,
      memoryPct: null,
      available: false,
      reason: 'Docker stats unavailable',
    });

    const stoppedPt = generateAgentPoint('hermes-agent', 'stopped', '12:00:05');
    expect(stoppedPt).toEqual({
      time: '12:00:05',
      cpu: null,
      memoryMb: null,
      memoryPct: null,
      available: false,
      reason: 'Agent offline',
    });
  });

  it('eliminates synthetic telemetry and fake container IDs across Express and FastAPI backends', () => {
    const dockerControlSrc = read('server/dockerControl.ts');
    const routesAgentsSrc = read('server/routesAgents.ts');
    const serverSrc = read('server.ts');
    const pyDockerSrc = read('python_backend/routes_docker.py');

    expect(dockerControlSrc).not.toContain('Math.random()');
    expect(dockerControlSrc).toContain('queryDockerContainerStats');

    expect(routesAgentsSrc).not.toContain("dck_' + Math.random");
    expect(routesAgentsSrc).not.toContain("c_' + Math.random");
    expect(routesAgentsSrc).not.toContain('Math.random()');

    // Background 30s loop in server.ts should not synthesize random CPU/memory/latency
    const intervalSection = serverSrc.slice(serverSrc.indexOf('Record observed telemetry every 30 seconds'));
    expect(intervalSection).not.toContain('Math.random()');

    // FastAPI /api/resources should not import random or call random.uniform
    expect(pyDockerSrc).not.toContain('import random');
    expect(pyDockerSrc).not.toContain('random.uniform');
    expect(pyDockerSrc).toContain('"available":');
  });

  it('displays explicit Offline or N/A badges in telemetry widgets when Docker or agents are unavailable', () => {
    const offlineAgent = makeAgent({ status: 'stopped', cpuUsagePct: 0, memoryUsageMb: 0 });
    const runningNoStatsAgent = makeAgent({ status: 'running', cpuUsagePct: 0, memoryUsageMb: 0 });

    const healthOfflineHtml = renderToStaticMarkup(
      <SystemHealthStatusIndicatorWidget agent={offlineAgent} />
    );
    expect(healthOfflineHtml).toContain('OFFLINE');
    expect(healthOfflineHtml).not.toContain('120 MB');

    const healthRunningNaHtml = renderToStaticMarkup(
      <SystemHealthStatusIndicatorWidget agent={runningNoStatsAgent} />
    );
    expect(healthRunningNaHtml).toContain('METRICS N/A');

    const monitorOfflineHtml = renderToStaticMarkup(
      <ResourceMonitorWidget runningAgents={[offlineAgent]} />
    );
    expect(monitorOfflineHtml).toContain('Offline');
    expect(monitorOfflineHtml).toContain('Stats unavailable');

    const trendOfflineHtml = renderToStaticMarkup(
      <AgentResourceTrendChart
        agentId={offlineAgent.id}
        agentName={offlineAgent.name}
        status="stopped"
      />
    );
    expect(trendOfflineHtml).toContain('Offline');

    const utilizationEmptyHtml = renderToStaticMarkup(
      <ResourceUtilizationWidget runningAgents={[]} />
    );
    expect(utilizationEmptyHtml).toContain('Offline');
    expect(utilizationEmptyHtml).toContain('All agents are offline');

    const utilizationNaHtml = renderToStaticMarkup(
      <ResourceUtilizationWidget runningAgents={[runningNoStatsAgent]} />
    );
    expect(utilizationNaHtml).toContain('N/A');
    expect(utilizationNaHtml).toContain('Docker resource telemetry unavailable');

    const composeUnavailableHtml = renderToStaticMarkup(
      <ComposePreviewEditor
        agents={[runningNoStatsAgent]}
        dockerInfo={{
          dockerAvailable: false,
          daemonVersion: 'N/A',
          operatingSystem: 'linux',
          totalContainers: 0,
          runningContainers: 0,
          socketPath: '/var/run/docker.sock',
          environment: 'linux_native',
        }}
      />
    );
    expect(composeUnavailableHtml).toContain('N/A');
  });

  it('renders ConfigDiffRollbackBar with secret masking and wires refactored ConfigTab & MemoryBackendTab sub-modules', () => {
    const baseCfg: AgentFullConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIGS['hermes-agent']));
    const draftCfg: AgentFullConfig = {
      ...baseCfg,
      model: {
        ...baseCfg.model,
        model: 'gpt-4o-mini',
        apiKey: 'sk-super-secret-value-1234',
      },
    };

    const html = renderToStaticMarkup(
      <ConfigDiffRollbackBar
        agentId="hermes-agent"
        currentConfig={draftCfg}
        lastKnownGoodSnapshot={{
          agentId: 'hermes-agent',
          config: baseCfg,
          timestamp: '2026-01-01T00:00:00.000Z',
          note: 'Baseline checkpoint',
        }}
        isDirty
        onRestoreConfig={() => {}}
        onResetToSaved={() => {}}
      />
    );
    expect(html).toContain('config-diff-rollback-bar');
    expect(html).toContain('secret masked');
    expect(html).toContain('Rollback');
    expect(html).not.toContain('sk-super-secret-value-1234');

    const readOnlyHtml = renderToStaticMarkup(
      <ConfigDiffRollbackBar
        agentId="hermes-agent"
        currentConfig={draftCfg}
        lastKnownGoodSnapshot={{
          agentId: 'hermes-agent',
          config: baseCfg,
          timestamp: '2026-01-01T00:00:00.000Z',
          note: 'Baseline checkpoint',
        }}
        isDirty
        isReadOnly
      />
    );
    expect(readOnlyHtml).not.toContain('config-quick-rollback-btn');

    const configTabSrc = read('src/components/ConfigTab.tsx');
    expect(configTabSrc).toContain('ConfigDiffRollbackBar');
    expect(configTabSrc).toContain('ConfigModelProvidersSubTab');
    expect(configTabSrc).toContain('ConfigSystemStorageSubTab');

    const memoryTabSrc = read('src/components/MemoryBackendTab.tsx');
    expect(memoryTabSrc).toContain('MemoryEngineSelector');
    expect(memoryTabSrc).toContain('FleetMemoryOverviewTable');

    const persistenceHookSrc = read('src/hooks/useConfigPersistence.ts');
    expect(persistenceHookSrc).toContain('fetchAndInjectConfigHelper');
  });

  it('keeps cleaned hooks and components free of as any casts', () => {
    const cleanedFiles = [
      'src/hooks/useAgentFleetBootstrap.ts',
      'src/hooks/useConfigPersistence.ts',
      'src/hooks/useContainerLifecycle.ts',
      'src/hooks/useAgentTelemetryStream.ts',
      'src/hooks/configPersistence/injectConfigHelper.ts',
      'src/components/diagnostics/AgentModelDiscovery.tsx',
      'src/components/PresetsTab.tsx',
      'src/components/OperationsTab.tsx',
      'src/components/SecurityVaultTab.tsx',
      'src/components/dashboard/CustomDashboardBuilder.tsx',
      'src/components/dashboard/TelemetryCharts.tsx',
      'src/components/memory/MemoryStoragePathSection.tsx',
      'src/components/AgentFallbackSettings.tsx',
      'src/components/MCPTab.tsx',
      'src/components/SkillsTab.tsx',
      'src/components/DiagnosticsTab.tsx',
      'src/App.tsx',
      'src/utils/requestInterceptorStore.ts',
      'src/utils/api/configs.ts',
    ];

    for (const relPath of cleanedFiles) {
      expect(read(relPath), `Unexpected "as any" found in ${relPath}`).not.toMatch(/\bas any\b/);
    }
  });
});
