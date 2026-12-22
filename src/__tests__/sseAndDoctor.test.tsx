import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OpenClawDoctorDrawer } from '../components/diagnostics/OpenClawDoctorDrawer';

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
  });

  it('wires RequestLogsTable and OpenClawDoctorDrawer into DiagnosticsTab and DockerHubTab', () => {
    const diagnosticsSrc = read('src/components/DiagnosticsTab.tsx');
    const dockerHubSrc = read('src/components/DockerHubTab.tsx');
    const appSrc = read('src/App.tsx');

    expect(diagnosticsSrc).toContain('useServerRequestLogsStream');
    expect(diagnosticsSrc).toContain('<RequestLogsTable');
    expect(diagnosticsSrc).toContain('<OpenClawDoctorDrawer');
    expect(diagnosticsSrc).not.toMatch(/setInterval\(\s*fetchLogs/);
    expect(dockerHubSrc).toContain('<OpenClawDoctorDrawer');
    expect(appSrc).not.toContain('OpenClaw Restored');
  });

  it('removes synthetic Math.random setInterval timers from dashboard charts and health monitors', () => {
    const telemetrySrc = read('src/components/dashboard/TelemetryCharts.tsx');
    const agentHealthSrc = read('src/components/dashboard/AgentHealthAndControl.tsx');
    const healthMonitorsSrc = read('src/components/dashboard/HealthMonitors.tsx');
    const consoleTabSrc = read('src/components/ConsoleTab.tsx');

    expect(telemetrySrc).not.toContain('setInterval');
    expect(telemetrySrc).not.toContain('Math.random()');
    expect(agentHealthSrc).not.toContain('setInterval');
    expect(agentHealthSrc).not.toContain('Math.random()');
    expect(healthMonitorsSrc).toContain('useLLMHealthStream');
    expect(healthMonitorsSrc).not.toContain('setInterval');
    expect(consoleTabSrc).toContain('useAgentLogStream');
    expect(consoleTabSrc).not.toMatch(/setInterval\(\s*fetchLogs/);
  });

  it('renders OpenClawDoctorDrawer in inline and accessible modal modes', () => {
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
  });
});
