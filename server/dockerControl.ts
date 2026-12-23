/**
 * Docker control-channel discovery, socket/CLI container querying,
 * container target resolution, log streaming helpers, and stats point simulation.
 */

import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { isSafeContainerRef, runDockerFileSync } from './dockerExec';

export const ALLOWED_LOG_AGENT_IDS = new Set(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']);
export const SAFE_CONTAINER_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const SYNTHETIC_LOG_CONTAINER_IDS = new Set([
  'c108a94fd32b',
  'c2049b1a59ef',
  'c3098e72ba1c',
  'c4021d98bc43',
]);

export const AGENT_CONTAINER_MAPPING: Record<string, string[]> = {
  'hermes-agent': ['hermes-agent', 'hermes-agent-core'],
  zeroclaw: ['zeroclaw', 'zeroclaw-daemon'],
  openclaw: ['openclaw-gateway', 'openclaw-hub', 'openclaw'],
  picoclaw: ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw'],
};

export interface DockerContainerRaw {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Created?: number | string;
  Ports?: any;
}

export function getAgentImageForVersion(agentId: string, version: string): string {
  const baseImages: Record<string, string> = {
    'hermes-agent': 'ghcr.io/nousresearch/hermes-agent',
    zeroclaw: 'zeroclaw/zeroclaw',
    openclaw: 'openclaw/openclaw',
    picoclaw: 'sipeed/picoclaw',
  };
  const base = baseImages[agentId] || `clawdock/${agentId}`;
  return `${base}:${version}`;
}

export function computeAgentUptimeSeconds(state?: { status?: string; startedAt?: string; uptimeSeconds?: number }): number {
  if (!state || state.status !== 'running') return 0;
  if (state.startedAt) {
    const parsed = Date.parse(state.startedAt);
    if (!Number.isNaN(parsed)) {
      return Math.max(0, Math.floor((Date.now() - parsed) / 1000));
    }
  }
  return Math.max(0, Math.floor(state.uptimeSeconds || 0));
}

export function ensureClawdockSocketLink(): void {
  const relaySock = process.env.CLAWDOCK_SOCKET_SOURCE || '/var/run/clawdock/clawdock.sock';
  const targetSock = '/tmp/clawdock.sock';
  try {
    if (fs.existsSync(relaySock) && !fs.existsSync(targetSock)) {
      fs.symlinkSync(relaySock, targetSock);
    }
  } catch {}
}

export function resolveDockerSocketPath(): string {
  ensureClawdockSocketLink();
  const envSock = (process.env.DOCKER_SOCKET_PATH || '').trim();
  if (envSock) return envSock;

  const dockerHost = (process.env.DOCKER_HOST || '').trim();
  if (dockerHost.startsWith('unix://')) {
    return dockerHost.slice('unix://'.length);
  }

  for (const candidate of ['/tmp/clawdock.sock', '/var/run/clawdock/clawdock.sock', '/var/run/docker.sock']) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return '/tmp/clawdock.sock';
}

export function hasDockerControlChannel(): boolean {
  const socketPath = resolveDockerSocketPath();
  return fs.existsSync(socketPath) || (process.env.DOCKER_HOST || '').trim().startsWith('tcp://');
}

export function getDockerExecEnv(): NodeJS.ProcessEnv {
  const socketPath = resolveDockerSocketPath();
  const currentHost = (process.env.DOCKER_HOST || '').trim();
  const effectiveHost = currentHost.startsWith('tcp://')
    ? currentHost
    : currentHost.startsWith('unix://') && fs.existsSync(currentHost.slice('unix://'.length))
      ? currentHost
      : `unix://${socketPath}`;
  if (!process.env.DOCKER_HOST && fs.existsSync(socketPath)) {
    process.env.DOCKER_HOST = effectiveHost;
  }
  return {
    ...process.env,
    DOCKER_HOST: effectiveHost,
  };
}

export function isSyntheticContainerRef(value?: string): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (
    trimmed.startsWith('c_') ||
    trimmed.startsWith('dock_') ||
    trimmed.startsWith('emul_') ||
    trimmed.startsWith('emulated-')
  ) {
    return true;
  }
  return SYNTHETIC_LOG_CONTAINER_IDS.has(trimmed);
}

export function clampLogTail(raw: unknown, defaultVal = 200, maxVal = 1000): number {
  const parsed = Number.parseInt(String(raw ?? defaultVal), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return defaultVal;
  return Math.min(maxVal, parsed);
}

export function inferAgentIdFromContainer(name: string, image: string): string | null {
  const hay = `${name} ${image}`.toLowerCase();
  if (hay.includes('clawdock') || hay.includes('socket-proxy') || hay.includes('socket-relay')) {
    return null;
  }
  if (hay.includes('hermes')) return 'hermes-agent';
  if (hay.includes('zeroclaw')) return 'zeroclaw';
  if (hay.includes('openclaw')) return 'openclaw';
  if (hay.includes('picoclaw')) return 'picoclaw';
  return null;
}

export function mergeDockerLogStreams(stdoutText: string, stderrText: string, tail: number): string[] {
  const combined = [
    ...stdoutText.split(/\r?\n/).filter((l) => l.length > 0),
    ...stderrText.split(/\r?\n/).filter((l) => l.length > 0),
  ];
  const rfc3339Prefix = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+/;
  const allTimestamped = combined.length > 1 && combined.every((line) => rfc3339Prefix.test(line));
  if (allTimestamped) {
    combined.sort((a, b) => {
      const ma = a.match(rfc3339Prefix)?.[1] || '';
      const mb = b.match(rfc3339Prefix)?.[1] || '';
      return ma.localeCompare(mb);
    });
  }
  return combined.slice(-tail);
}

export function execDockerLogsAsync(
  target: string,
  tail: number,
  timeoutMs: number
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'docker',
      ['logs', '-t', '--tail', String(tail), target],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: getDockerExecEnv(),
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err || Boolean(stdout) || Boolean(stderr),
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
        });
      }
    );
  });
}

export function getAgentBaseStats(agentId: string) {
  switch (agentId) {
    case 'zeroclaw':
      return { baseCpu: 5.2, baseMemMb: 14.8, maxMemMb: 200 };
    case 'picoclaw':
      return { baseCpu: 2.1, baseMemMb: 42.0, maxMemMb: 200 };
    case 'openclaw':
      return { baseCpu: 18.5, baseMemMb: 235.0, maxMemMb: 512 };
    case 'hermes-agent':
    default:
      return { baseCpu: 14.0, baseMemMb: 182.5, maxMemMb: 512 };
  }
}

export interface AgentTelemetryPoint {
  time: string;
  cpu: number | null;
  memoryMb: number | null;
  memoryPct: number | null;
  available: boolean;
  reason?: string;
}

export function generateAgentPoint(agentId: string, status: string, customTime?: string): AgentTelemetryPoint {
  const timeStr =
    customTime || new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (status !== 'running') {
    return { time: timeStr, cpu: null, memoryMb: null, memoryPct: null, available: false, reason: 'Agent offline' };
  }
  const maxMemMb = getAgentBaseStats(agentId).maxMemMb;
  void maxMemMb;
  return {
    time: timeStr,
    cpu: null,
    memoryMb: null,
    memoryPct: null,
    available: false,
    reason: 'Docker stats unavailable',
  };
}

/**
 * Fetches a single non-streaming stats snapshot from the local Docker socket if available.
 * Returns null when the Docker control channel is unreachable or container stats fail.
 */
export function queryDockerContainerStats(target: string): Promise<AgentTelemetryPoint | null> {
  return new Promise((resolve) => {
    if (!target || !isSafeContainerRef(target)) return resolve(null);
    const socketPath = resolveDockerSocketPath();
    if (!fs.existsSync(socketPath)) return resolve(null);

    const req = http.request(
      {
        socketPath,
        path: `/v1.45/containers/${encodeURIComponent(target)}/stats?stream=false`,
        method: 'GET',
        headers: { Host: 'localhost' },
        timeout: 1800,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
              return resolve(null);
            }
            const parsed = JSON.parse(data);
            const cpuDelta =
              (parsed?.cpu_stats?.cpu_usage?.total_usage ?? 0) -
              (parsed?.precpu_stats?.cpu_usage?.total_usage ?? 0);
            const systemDelta =
              (parsed?.cpu_stats?.system_cpu_usage ?? 0) -
              (parsed?.precpu_stats?.system_cpu_usage ?? 0);
            const onlineCpus =
              parsed?.cpu_stats?.online_cpus ||
              (Array.isArray(parsed?.cpu_stats?.cpu_usage?.percpu_usage)
                ? parsed.cpu_stats.cpu_usage.percpu_usage.length
                : 1);
            const cpuPct =
              systemDelta > 0 && cpuDelta >= 0
                ? Number(((cpuDelta / systemDelta) * onlineCpus * 100).toFixed(1))
                : null;
            const memUsage = typeof parsed?.memory_stats?.usage === 'number' ? parsed.memory_stats.usage : null;
            const memLimit = typeof parsed?.memory_stats?.limit === 'number' && parsed.memory_stats.limit > 0
              ? parsed.memory_stats.limit
              : null;
            const memoryMb = memUsage !== null ? Number((memUsage / (1024 * 1024)).toFixed(1)) : null;
            const memoryPct =
              memUsage !== null && memLimit !== null
                ? Number(((memUsage / memLimit) * 100).toFixed(1))
                : null;
            if (cpuPct === null && memoryMb === null) return resolve(null);
            resolve({
              time: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
              cpu: cpuPct,
              memoryMb,
              memoryPct,
              available: true,
            });
          } catch {
            resolve(null);
          }
        });
      }
    );

    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

export function queryDockerSocket(): Promise<DockerContainerRaw[]> {
  return new Promise((resolve) => {
    const socketPath = resolveDockerSocketPath();
    if (!fs.existsSync(socketPath)) {
      return resolve([]);
    }

    const req = http.request(
      {
        socketPath,
        path: '/v1.45/containers/json?all=1',
        method: 'GET',
        headers: { Host: 'localhost' },
        timeout: 2000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              const parsed = JSON.parse(data);
              if (Array.isArray(parsed)) {
                return resolve(parsed);
              }
            }
            resolve([]);
          } catch {
            resolve([]);
          }
        });
      }
    );

    req.on('error', () => resolve([]));
    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
    req.end();
  });
}

export function queryDockerCli(): DockerContainerRaw[] {
  try {
    const output = runDockerFileSync(['ps', '-a', '--format', '{{json .}}'], {
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: getDockerExecEnv(),
    });
    if (!output || !output.trim()) return [];
    const lines = output.trim().split('\n').filter(Boolean);
    return lines
      .map((line) => {
        try {
          const item = JSON.parse(line);
          return {
            Id: item.ID || '',
            Names: [item.Names ? '/' + item.Names : ''],
            Image: item.Image || '',
            State: (item.State || '').toLowerCase(),
            Status: item.Status || '',
            Created: item.CreatedAt || Date.now(),
            Ports: item.Ports || '',
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as DockerContainerRaw[];
  } catch {
    return [];
  }
}

export function resolveAgentContainerTargetForState(
  agentStates: Record<string, any>,
  agentId: string
): {
  containerId: string;
  containerName: string;
  target: string;
  isRealDocker: boolean;
} {
  const current = agentStates[agentId];
  const rawCandidates = [
    current?.containerName,
    !isSyntheticContainerRef(current?.containerId) ? current?.containerId : undefined,
    ...(AGENT_CONTAINER_MAPPING[agentId] || [agentId]),
  ];

  const candidates: string[] = [];
  for (const cand of rawCandidates) {
    if (typeof cand !== 'string') continue;
    const trimmed = cand.trim().replace(/^\//, '');
    if (trimmed && SAFE_CONTAINER_REF_RE.test(trimmed) && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  }

  const defaultName =
    (current?.containerName && SAFE_CONTAINER_REF_RE.test(current.containerName) ? current.containerName : '') ||
    AGENT_CONTAINER_MAPPING[agentId]?.[0] ||
    agentId;
  const fallbackId = current?.containerId || '';

  if (!hasDockerControlChannel()) {
    return {
      containerId: fallbackId,
      containerName: defaultName,
      target: '',
      isRealDocker: false,
    };
  }

  const dockerEnv = getDockerExecEnv();
  for (const cand of candidates) {
    const inspect = spawnSync('docker', ['inspect', '-f', '{{.Id}}|{{.Name}}', cand], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: dockerEnv,
    });
    if (inspect.status === 0 && inspect.stdout) {
      const [fullIdRaw, rawName] = inspect.stdout.trim().split('|');
      const shortId = (fullIdRaw || '').trim().slice(0, 12);
      const cleanName = (rawName || cand).trim().replace(/^\//, '');
      const resolvedRef = SAFE_CONTAINER_REF_RE.test(shortId)
        ? shortId
        : SAFE_CONTAINER_REF_RE.test(cleanName)
          ? cleanName
          : '';
      if (resolvedRef) {
        if (agentStates[agentId]) {
          if (shortId) agentStates[agentId].containerId = shortId;
          if (cleanName) agentStates[agentId].containerName = cleanName;
        }
        return {
          containerId: shortId || fallbackId,
          containerName: cleanName || defaultName,
          target: resolvedRef,
          isRealDocker: true,
        };
      }
    }
  }

  const psRes = spawnSync('docker', ['ps', '-a', '--format', '{{.ID}}||{{.Names}}||{{.Image}}'], {
    encoding: 'utf8',
    timeout: 2500,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: dockerEnv,
  });
  if (psRes.status === 0 && psRes.stdout) {
    for (const row of psRes.stdout.split(/\r?\n/)) {
      if (!row.trim()) continue;
      const [rawId = '', rawName = '', rawImage = ''] = row.split('||');
      const shortId = rawId.trim().slice(0, 12);
      const cleanName = rawName.trim().replace(/^\//, '');
      if (inferAgentIdFromContainer(cleanName, rawImage.trim()) === agentId) {
        const resolvedRef = SAFE_CONTAINER_REF_RE.test(shortId)
          ? shortId
          : SAFE_CONTAINER_REF_RE.test(cleanName)
            ? cleanName
            : '';
        if (resolvedRef) {
          if (agentStates[agentId]) {
            if (shortId) agentStates[agentId].containerId = shortId;
            if (cleanName) agentStates[agentId].containerName = cleanName;
          }
          return {
            containerId: shortId || fallbackId,
            containerName: cleanName || defaultName,
            target: resolvedRef,
            isRealDocker: true,
          };
        }
      }
    }
  }

  return {
    containerId: fallbackId,
    containerName: defaultName,
    target: '',
    isRealDocker: false,
  };
}

export function buildDockerUnavailableRemediation(socketPath = resolveDockerSocketPath()): string[] {
  return [
    'Verify Docker Desktop or the dockerd service is running on the host.',
    `Mount the Docker socket into the ClawDock container (-v /var/run/docker.sock:${socketPath}) or set DOCKER_HOST=tcp://...`,
    'Pass { "dryRun": true } to preview simulated CLI output or lifecycle transitions without a live Docker daemon.',
  ];
}

