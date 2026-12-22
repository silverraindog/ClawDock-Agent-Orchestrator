import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OpenClawDoctorDrawer } from '../components/diagnostics/OpenClawDoctorDrawer';
import { AgentRepairDrawer } from '../components/diagnostics/AgentRepairDrawer';

const read = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

describe('Shared SSE streams, RequestLogsTable wiring, and OpenClaw Doctor', () => {
  it('exposes matching SSE endpoints across Express and FastAPI', () => {
    const expressDiag = read('server/routesDiagnostics.ts');
    const expressDocker = read('server/routesDocker.ts');
    const expressState = read('server/routesState.ts');
    const pyState = read('python_backend/routes_state_export.py');
    const pyParity = read('python_backend/routes_parity.py');

    expect(expressDiag).toContain('/api/diagnostics/request-logs/stream');
    expect(pyState).toContain('/api/diagnostics/request-logs/stream');
    expect(expressDocker).toContain('/api/docker/socket-logs/stream');
    expect(pyParity).toContain('/api/docker/socket-logs/stream');
    expect(expressState).toContain('/api/health/llm/stream');
    expect(pyParity).toContain('/api/health/llm/stream');
    expect(expressState).toContain('/api/health/stream');
    expect(pyParity).toContain('/api/health/stream');
    expect(expressState).toContain('/api/agents/fleet/stream');
    expect(pyParity).toContain('/api/agents/fleet/stream');
  });

  it('wires RequestLogsTable, OpenClawDoctorDrawer, and AgentRepairDrawer into DiagnosticsTab and DockerHubTab', () => {
    const diagnosticsSrc = read('src/components/DiagnosticsTab.tsx');
    const dockerHubSrc = read('src/components/DockerHubTab.tsx');
    const appSrc = read('src/App.tsx');

    expect(diagnosticsSrc).toContain('useServerRequestLogsStream');
    expect(diagnosticsSrc).toContain('<RequestLogsTable');
    expect(diagnosticsSrc).toContain('<OpenClawDoctorDrawer');
    expect(diagnosticsSrc).toContain('<AgentRepairDrawer');
    expect(diagnosticsSrc).not.toMatch(/setInterval\(\s*fetchLogs/);
    expect(dockerHubSrc).toContain('<OpenClawDoctorDrawer');
    expect(appSrc).not.toContain('OpenClaw Restored');
  });

  it('removes synthetic Math.random data and redundant polling loops across widgets and hooks', () => {
    const telemetrySrc = read('src/components/dashboard/TelemetryCharts.tsx');
    const agentHealthSrc = read('src/components/dashboard/AgentHealthAndControl.tsx');
    const healthMonitorsSrc = read('src/components/dashboard/HealthMonitors.tsx');
    const consoleTabSrc = read('src/components/ConsoleTab.tsx');
    const moaSrc = read('src/components/MoAConsensusMonitor.tsx');
    const updatesMgrSrc = read('src/hooks/useUpdatesManager.ts');
    const resourceSrc = read('src/components/ResourceUtilizationWidget.tsx');
    const dockerTabSrc = read('src/components/DockerTab.tsx');
    const memoryTabSrc = read('src/components/MemoryBackendTab.tsx');
    const apiHealthSrc = read('src/components/ApiHealthIndicator.tsx');
    const fleetSrc = read('src/hooks/useAgentFleetBootstrap.ts');

    expect(telemetrySrc).not.toContain('setInterval');
    expect(telemetrySrc).not.toContain('Math.random()');
    expect(agentHealthSrc).not.toContain('setInterval');
    expect(agentHealthSrc).not.toContain('Math.random()');
    expect(healthMonitorsSrc).toContain('useLLMHealthStream');
    expect(healthMonitorsSrc).not.toContain('setInterval');
    expect(consoleTabSrc).toContain('useAgentLogStream');
    expect(consoleTabSrc).not.toMatch(/setInterval\(\s*fetchLogs/);
    expect(moaSrc).not.toContain('Math.random()');
    expect(updatesMgrSrc).not.toContain("dck_' + Math.random");
    expect(resourceSrc).not.toContain('setInterval');
    expect(dockerTabSrc).not.toContain('runDiscoveryScan();');
    expect(memoryTabSrc).not.toContain('window.setInterval');
    expect(apiHealthSrc).toContain('useApiHealthStream');
    expect(apiHealthSrc).not.toContain('30000); // 30s background polling interval');
    expect(fleetSrc).toContain('useFleetStatusStream');
    expect(fleetSrc).not.toContain('pollInterval');
    expect(fleetSrc).not.toContain('versionInterval');
  });

  it('keeps EverOSRelationshipViz and APIRequestInterceptor free of as any casts', () => {
    const everosSrc = read('src/components/EverOSRelationshipViz.tsx');
    const interceptorSrc = read('src/components/diagnostics/APIRequestInterceptor.tsx');

    expect(everosSrc).toContain('EverOSNodeDetailsDrawer');
    expect(everosSrc).not.toContain('as any');
    expect(interceptorSrc).not.toContain('as any');
  });

  it('renders OpenClawDoctorDrawer and AgentRepairDrawer in inline and accessible modal modes', () => {
    const inlineHtml = renderToStaticMarkup(
      <OpenClawDoctorDrawer isOpen onClose={() => {}} variant="inline" />
    );
    expect(inlineHtml).toContain('OpenClaw Doctor Diagnostics');
    expect(inlineHtml).toContain('Run Doctor Preview');

    const modalHtml = renderToStaticMarkup(
      <OpenClawDoctorDrawer isOpen onClose={() => {}} variant="modal" isReadOnly />
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');
    expect(modalHtml).toContain('Viewer operators can inspect pending doctor reports');

    const repairInlineHtml = renderToStaticMarkup(
      <AgentRepairDrawer isOpen onClose={() => {}} initialAgentId="zeroclaw" variant="inline" />
    );
    expect(repairInlineHtml).toContain('Multi-Agent Guided Repair Studio');
    expect(repairInlineHtml).toContain('ZeroClaw');
    expect(repairInlineHtml).toContain('Hermes');
    expect(repairInlineHtml).toContain('PicoClaw');

    const repairModalHtml = renderToStaticMarkup(
      <AgentRepairDrawer isOpen onClose={() => {}} initialAgentId="openclaw" variant="modal" isReadOnly />
    );
    expect(repairModalHtml).toContain('role="dialog"');
    expect(repairModalHtml).toContain('aria-modal="true"');
    expect(repairModalHtml).toContain('Viewer operators can inspect configuration diagnostics');
  });
});
