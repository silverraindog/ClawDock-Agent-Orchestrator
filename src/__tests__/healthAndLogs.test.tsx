import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ContainerHealthBadge,
  ContainerHealthDot,
  formatCompactUptime,
  formatContainerUptime,
  getHealthBadgeClasses
} from '../components/ContainerHealthDot';
import { Navbar } from '../components/Navbar';
import { AgentLogsTab, formatNormalizedLogEntries } from '../components/AgentLogsTab';
import { formatDockerLogsCommand, parseDockerTimestampedLine } from '../utils/dockerLogLine';
import { INITIAL_AGENTS } from '../data/defaults';
import { AgentInfo, DockerSystemInfo } from '../types';

const SAMPLE_AGENTS: AgentInfo[] = [
  {
    ...INITIAL_AGENTS[0],
    id: 'hermes-agent',
    name: 'Hermes Agent',
    status: 'running',
    containerId: 'a1b2c3d4e5f6',
    containerName: 'hermes-agent',
    uptimeSeconds: 14230,
  },
  {
    ...INITIAL_AGENTS[1],
    id: 'zeroclaw',
    name: 'ZeroClaw',
    status: 'restarting',
    containerId: 'b2c3d4e5f6a1',
    containerName: 'zeroclaw',
  },
  {
    ...INITIAL_AGENTS[2],
    id: 'openclaw',
    name: 'OpenClaw',
    status: 'stopped',
    containerId: 'c3d4e5f6a1b2',
    containerName: 'openclaw-gateway',
  },
];

const SAMPLE_DOCKER_INFO: DockerSystemInfo = {
  dockerAvailable: true,
  daemonVersion: '26.1.4',
  operatingSystem: 'Linux',
  totalContainers: 4,
  runningContainers: 2,
  socketPath: '/var/run/docker.sock',
  environment: 'linux_native',
};

describe('ContainerHealthDot and header status badge transitions', () => {
  it('renders smooth pulse ring for running, restarting, and error states', () => {
    const runningHtml = renderToStaticMarkup(<ContainerHealthDot status="running" size="sm" />);
    expect(runningHtml).toContain('animate-health-ring');
    expect(runningHtml).toContain('bg-emerald-400');
    expect(runningHtml).toContain('transition-all duration-300 ease-out');

    const restartingHtml = renderToStaticMarkup(<ContainerHealthDot status="restarting" size="sm" />);
    expect(restartingHtml).toContain('animate-health-ring');
    expect(restartingHtml).toContain('animate-health-beat');
    expect(restartingHtml).toContain('bg-amber-400');

    const stoppedHtml = renderToStaticMarkup(<ContainerHealthDot status="stopped" size="sm" />);
    expect(stoppedHtml).not.toContain('animate-health-ring opacity-75');
    expect(stoppedHtml).toContain('bg-slate-500');
  });

  it('returns distinct transition classes and formats full and compact live uptime accurately', () => {
    expect(getHealthBadgeClasses('running')).toContain('emerald');
    expect(getHealthBadgeClasses('running', true)).toContain('animate-health-badge-pulse');
    expect(getHealthBadgeClasses('restarting')).toContain('amber');
    expect(getHealthBadgeClasses('restarting')).toContain('animate-health-badge-pulse');
    expect(getHealthBadgeClasses('error')).toContain('rose');
    expect(getHealthBadgeClasses('stopped')).toContain('slate');

    expect(formatContainerUptime(0)).toBe('0s');
    expect(formatContainerUptime(45)).toBe('45s');
    expect(formatContainerUptime(125)).toBe('2m 5s');
    expect(formatContainerUptime(14230)).toBe('3h 57m 10s');
    expect(formatContainerUptime(90000)).toBe('1d 1h 0m');

    expect(formatCompactUptime(0)).toBe('0s');
    expect(formatCompactUptime(45)).toBe('45s');
    expect(formatCompactUptime(125)).toBe('2m');
    expect(formatCompactUptime(14230)).toBe('3h57m');
    expect(formatCompactUptime(90000)).toBe('1d1h');
  });

  it('renders ContainerHealthBadge with pulsing transition halo and live uptime counter', () => {
    const pulsingHtml = renderToStaticMarkup(
      <ContainerHealthBadge
        status="running"
        uptimeSeconds={14230}
        transitioning={true}
        statusTestId="badge-status"
        uptimeTestId="badge-uptime"
      />
    );
    expect(pulsingHtml).toContain('data-testid="badge-status"');
    expect(pulsingHtml).toContain('data-transitioning="true"');
    expect(pulsingHtml).toContain('animate-health-badge-halo');
    expect(pulsingHtml).toContain('animate-health-badge-pulse');
    expect(pulsingHtml).toContain('tabular-nums');
    expect(pulsingHtml).toContain('3h 57m 10s');

    const restartingHtml = renderToStaticMarkup(
      <ContainerHealthBadge status="restarting" uptimeSeconds={0} />
    );
    expect(restartingHtml).toContain('Restarting');
    expect(restartingHtml).toContain('0s');
    expect(restartingHtml).toContain('data-transitioning="true"');

    const stoppedHtml = renderToStaticMarkup(
      <ContainerHealthBadge status="stopped" uptimeSeconds={0} />
    );
    expect(stoppedHtml).toContain('Stopped');
    expect(stoppedHtml).toContain('—');
    expect(stoppedHtml).toContain('data-transitioning="false"');
  });

  it('renders animated health dots, smooth status badge, and live uptime in Navbar header', () => {
    const html = renderToStaticMarkup(
      <Navbar
        agents={SAMPLE_AGENTS}
        selectedAgentId="hermes-agent"
        onSelectAgent={vi.fn()}
        dockerInfo={SAMPLE_DOCKER_INFO}
        onRefreshDetect={vi.fn()}
        onToggleContainer={vi.fn()}
        onRestartContainer={vi.fn()}
        onOpenExport={vi.fn()}
        onOpenDiscovery={vi.fn()}
        onOpenUpdates={vi.fn()}
      />
    );

    expect(html).toContain('data-testid="header-agent-pill-hermes-agent"');
    expect(html).toContain('data-testid="header-container-status-badge"');
    expect(html).toContain('data-testid="header-container-uptime"');
    expect(html).toContain('3h 57m 10s');
    expect(html).toContain('animate-health-ring');
    expect(html).toContain('transition-all duration-300 ease-out');
    expect(html).toContain('animate-health-badge-transition');

    const detectingHtml = renderToStaticMarkup(
      <Navbar
        agents={SAMPLE_AGENTS}
        selectedAgentId="hermes-agent"
        onSelectAgent={vi.fn()}
        dockerInfo={SAMPLE_DOCKER_INFO}
        onRefreshDetect={vi.fn()}
        onToggleContainer={vi.fn()}
        onRestartContainer={vi.fn()}
        isDetecting={true}
        onOpenExport={vi.fn()}
        onOpenDiscovery={vi.fn()}
        onOpenUpdates={vi.fn()}
      />
    );
    expect(detectingHtml).toContain('data-transitioning="true"');
    expect(detectingHtml).toContain('animate-health-badge-pulse');
    expect(detectingHtml).toContain('animate-health-badge-halo');
  });
});

describe('Docker logs -f -t formatting & AgentLogsTab', () => {
  it('parses RFC3339 timestamps produced by docker logs -t', () => {
    const parsed = parseDockerTimestampedLine(
      '2026-12-08T19:50:12.456789012Z [Hermes Core] Listening on port 8080'
    );
    expect(parsed.hasTimestamp).toBe(true);
    expect(parsed.timestamp).toBe('2026-12-08 19:50:12.456Z');
    expect(parsed.message).toBe('[Hermes Core] Listening on port 8080');

    const unprefixed = parseDockerTimestampedLine('[ZeroClaw Daemon] Ready');
    expect(unprefixed.hasTimestamp).toBe(false);
    expect(unprefixed.message).toBe('[ZeroClaw Daemon] Ready');
  });

  it('formats docker logs -f -t command with container target', () => {
    expect(formatDockerLogsCommand('a1b2c3d4e5f6', 'hermes-agent', 'hermes-agent')).toBe(
      'docker logs -f -t a1b2c3d4e5f6'
    );
    expect(formatDockerLogsCommand('', 'hermes-agent', 'hermes-agent')).toBe(
      'docker logs -f -t hermes-agent'
    );
  });

  it('renders docker logs -f -t command badge and container health indicators in AgentLogsTab', () => {
    const html = renderToStaticMarkup(
      <AgentLogsTab
        agents={SAMPLE_AGENTS}
        selectedAgentId="hermes-agent"
        onSelectAgent={vi.fn()}
      />
    );

    expect(html).toContain('data-testid="agent-logs-docker-cmd"');
    expect(html).toContain('docker logs -f -t a1b2c3d4e5f6');
    expect(html).toContain('data-testid="agent-logs-source-badge"');
    expect(html).toContain('data-testid="copy-all-logs-btn"');
    expect(html).toContain('Plain Text');
    expect(html).toContain('Export');
    expect(html).toContain('animate-health-ring');
  });

  it('formats normalized log entries cleanly as one line per event for plain-text copying', () => {
    const formatted = formatNormalizedLogEntries([
      {
        id: 'docker-0',
        source: 'DOCKER',
        timestamp: '2026-12-13 10:53:56.006Z',
        type: 'STDOUT/STDERR',
        level: 'ERROR',
        message: 'OpenClaw config is invalid',
        rawLine: '2026-12-13T10:53:56.006Z OpenClaw config is invalid'
      }
    ]);
    expect(formatted).toBe('2026-12-13 10:53:56.006Z [DOCKER] [ERROR] OpenClaw config is invalid');
  });
});

describe('probeApiHealth resilience', () => {
  it('pings /api/health?ping=1, tolerates a single background abort, and replaces raw abort reason text', async () => {
    const { probeApiHealth } = await import('../utils/apiBridge');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ status: 'ok', uptime: 42.5, timestamp: '2026-12-12T00:00:00.000Z' }),
      });
      const healthy = await probeApiHealth({ manual: false });
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/health?ping=1',
        expect.objectContaining({ method: 'GET', cache: 'no-store' })
      );
      expect(healthy.status).toBe('healthy');
      expect(healthy.uptime).toBe(42.5);

      const rawAbortErr = Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' });
      fetchMock.mockRejectedValueOnce(rawAbortErr);
      const transient = await probeApiHealth({ manual: false });
      expect(transient.status).toBe('healthy');

      fetchMock.mockRejectedValueOnce(rawAbortErr);
      const persistent = await probeApiHealth({ manual: false });
      expect(persistent.status).toBe('unhealthy');
      expect(persistent.errorMessage).toContain('timed out');
      expect(persistent.errorMessage?.toLowerCase()).not.toContain('without reason');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
