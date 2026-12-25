/**
 * Multi-host Docker daemon endpoint profile store.
 * Persists custom unix:// and tcp:// endpoint profiles alongside built-in local sockets
 * in data/clawdock/docker_profiles.json and synchronizes DOCKER_HOST / DOCKER_SOCKET_PATH.
 */

import fs from 'node:fs';
import path from 'node:path';

export type DockerProfileKind = 'unix' | 'tcp';

export interface DockerEndpointProfile {
  id: string;
  name: string;
  kind: DockerProfileKind;
  uri: string;
  description?: string;
  tlsVerify?: boolean;
  builtin: boolean;
  active: boolean;
  reachable?: boolean;
  createdAt: string;
  updatedAt: string;
}

interface PersistedProfilesFile {
  activeProfileId: string;
  customProfiles: Array<Omit<DockerEndpointProfile, 'active' | 'builtin' | 'reachable'>>;
}

const BUILTIN_PROFILES: Array<Omit<DockerEndpointProfile, 'active' | 'reachable'>> = [
  {
    id: 'local-relay',
    name: 'ClawDock Socket Relay',
    kind: 'unix',
    uri: 'unix:///tmp/clawdock.sock',
    description: 'Default shared socat relay socket from docker-socket-proxy',
    tlsVerify: false,
    builtin: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'local-daemon',
    name: 'Host Docker Socket',
    kind: 'unix',
    uri: 'unix:///var/run/docker.sock',
    description: 'Direct host Docker Engine UNIX socket mount',
    tlsVerify: false,
    builtin: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
];

const BUILTIN_IDS = new Set(BUILTIN_PROFILES.map((p) => p.id));

function resolveProfilesFilePath(): string {
  const envDir = (process.env.CLAWDOCK_DATA_DIR || '').trim();
  const dataDir = envDir ? path.resolve(envDir) : path.join(process.cwd(), 'data', 'clawdock');
  return path.join(dataDir, 'docker_profiles.json');
}

export function validateDockerEndpointUri(
  rawUri: unknown
): { valid: true; kind: DockerProfileKind; uri: string } | { valid: false; error: string } {
  if (typeof rawUri !== 'string') {
    return { valid: false, error: 'Endpoint URI must be a string (unix:///... or tcp://host:port).' };
  }
  const uri = rawUri.trim();
  if (!uri || /[\s\r\n\0?#@%]/.test(uri)) {
    return { valid: false, error: 'Endpoint URI contains whitespace or disallowed characters.' };
  }

  if (uri.startsWith('unix://')) {
    const sockPath = uri.slice('unix://'.length);
    if (!sockPath.startsWith('/') || sockPath.includes('..') || sockPath.includes('//')) {
      return { valid: false, error: 'UNIX socket URI must be an absolute path like unix:///var/run/docker.sock.' };
    }
    if (!/^\/[a-zA-Z0-9._/-]{1,200}$/.test(sockPath)) {
      return { valid: false, error: 'UNIX socket path contains unsupported characters.' };
    }
    return { valid: true, kind: 'unix', uri: `unix://${sockPath}` };
  }

  if (uri.startsWith('tcp://')) {
    const hostPort = uri.slice('tcp://'.length);
    if (!hostPort || hostPort.includes('/')) {
      return { valid: false, error: 'TCP endpoint must use format tcp://host:port without a path.' };
    }
    const colonIdx = hostPort.lastIndexOf(':');
    if (colonIdx <= 0 || colonIdx === hostPort.length - 1) {
      return { valid: false, error: 'TCP endpoint must include a valid port (e.g. tcp://10.0.0.15:2375).' };
    }
    const host = hostPort.slice(0, colonIdx);
    const portStr = hostPort.slice(colonIdx + 1);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,126}[a-zA-Z0-9]$/.test(host) && !/^[a-zA-Z0-9]$/.test(host)) {
      return { valid: false, error: 'TCP hostname must be a valid DNS name or IPv4 address.' };
    }
    if (!/^\d{1,5}$/.test(portStr)) {
      return { valid: false, error: 'TCP port must be numeric (1-65535).' };
    }
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) {
      return { valid: false, error: 'TCP port must be between 1 and 65535.' };
    }
    return { valid: true, kind: 'tcp', uri: `tcp://${host}:${portNum}` };
  }

  return { valid: false, error: 'Unsupported scheme. Use unix:///... or tcp://host:port.' };
}

function readPersistedFile(): PersistedProfilesFile {
  const filePath = resolveProfilesFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const customProfiles = Array.isArray(parsed?.customProfiles)
        ? parsed.customProfiles.filter((item: any) => {
            if (!item || typeof item !== 'object') return false;
            if (typeof item.id !== 'string' || !item.id || BUILTIN_IDS.has(item.id)) return false;
            return validateDockerEndpointUri(item.uri).valid;
          })
        : [];
      const activeProfileId =
        typeof parsed?.activeProfileId === 'string' && parsed.activeProfileId.trim()
          ? parsed.activeProfileId.trim()
          : 'local-relay';
      return { activeProfileId, customProfiles };
    }
  } catch {}
  return { activeProfileId: 'local-relay', customProfiles: [] };
}

function writePersistedFile(data: PersistedProfilesFile): void {
  const filePath = resolveProfilesFilePath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.warn('[DockerProfiles] Failed to write profiles file:', err);
  }
}

function isProfileReachable(profile: Omit<DockerEndpointProfile, 'active' | 'reachable'>): boolean {
  if (profile.kind === 'tcp') {
    const activeHost = (process.env.DOCKER_HOST || '').trim();
    return activeHost === profile.uri;
  }
  const sockPath = profile.uri.slice('unix://'.length);
  try {
    return fs.existsSync(sockPath);
  } catch {
    return false;
  }
}

function inferActiveIdFromEnv(
  profiles: Array<Omit<DockerEndpointProfile, 'active' | 'reachable'>>,
  persistedActiveId: string
): string {
  const envHost = (process.env.DOCKER_HOST || '').trim();
  const envSock = (process.env.DOCKER_SOCKET_PATH || '').trim();
  if (envHost.startsWith('tcp://')) {
    const matchedTcp = profiles.find((p) => p.uri === envHost);
    if (matchedTcp) return matchedTcp.id;
  }
  if (envSock) {
    const matchedSock = profiles.find((p) => p.kind === 'unix' && p.uri === `unix://${envSock}`);
    if (matchedSock) return matchedSock.id;
  }
  if (profiles.some((p) => p.id === persistedActiveId)) {
    return persistedActiveId;
  }
  return 'local-relay';
}

export function applyDockerProfileToEnv(profile: { kind: DockerProfileKind; uri: string }): void {
  if (profile.kind === 'tcp') {
    process.env.DOCKER_HOST = profile.uri;
    delete process.env.DOCKER_SOCKET_PATH;
    return;
  }
  const sockPath = profile.uri.slice('unix://'.length);
  process.env.DOCKER_SOCKET_PATH = sockPath;
  process.env.DOCKER_HOST = profile.uri;
}

export function listDockerProfiles(): {
  activeProfileId: string;
  activeUri: string;
  profiles: DockerEndpointProfile[];
} {
  const persisted = readPersistedFile();
  const combined: Array<Omit<DockerEndpointProfile, 'active' | 'reachable'>> = [
    ...BUILTIN_PROFILES,
    ...persisted.customProfiles.map((p) => ({
      ...p,
      builtin: false,
    })),
  ];
  const activeProfileId = inferActiveIdFromEnv(combined, persisted.activeProfileId);
  const profiles: DockerEndpointProfile[] = combined.map((p) => ({
    ...p,
    active: p.id === activeProfileId,
    reachable: isProfileReachable(p),
  }));
  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];
  return {
    activeProfileId: activeProfile.id,
    activeUri: activeProfile.uri,
    profiles,
  };
}

export function createDockerProfile(input: {
  name: unknown;
  uri: unknown;
  description?: unknown;
  tlsVerify?: unknown;
  activate?: boolean;
}): { success: true; profile: DockerEndpointProfile; state: ReturnType<typeof listDockerProfiles> } | { success: false; error: string; status: number } {
  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  if (!rawName || rawName.length > 64) {
    return { success: false, error: 'Profile name must be 1 to 64 characters.', status: 400 };
  }
  const uriCheck = validateDockerEndpointUri(input.uri);
  if ('error' in uriCheck) {
    return { success: false, error: uriCheck.error, status: 400 };
  }

  const persisted = readPersistedFile();
  const existingWithUri = [...BUILTIN_PROFILES, ...persisted.customProfiles].find((p) => p.uri === uriCheck.uri);
  if (existingWithUri) {
    return {
      success: false,
      error: `Endpoint "${uriCheck.uri}" already exists as profile "${existingWithUri.name}".`,
      status: 409,
    };
  }

  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'host';
  const id = `prof_${slug}_${Date.now().toString(36)}`;
  const now = new Date().toISOString();
  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 160) : '';

  const entry = {
    id,
    name: rawName,
    kind: uriCheck.kind,
    uri: uriCheck.uri,
    description,
    tlsVerify: Boolean(input.tlsVerify),
    createdAt: now,
    updatedAt: now,
  };

  persisted.customProfiles.push(entry);
  if (input.activate) {
    persisted.activeProfileId = id;
    applyDockerProfileToEnv(entry);
  }
  writePersistedFile(persisted);

  const state = listDockerProfiles();
  const profile = state.profiles.find((p) => p.id === id)!;
  return { success: true, profile, state };
}

export function activateDockerProfile(
  profileId: string
): { success: true; profile: DockerEndpointProfile; state: ReturnType<typeof listDockerProfiles> } | { success: false; error: string; status: number } {
  const cleanId = typeof profileId === 'string' ? profileId.trim() : '';
  const persisted = readPersistedFile();
  const all = [...BUILTIN_PROFILES, ...persisted.customProfiles];
  const target = all.find((p) => p.id === cleanId);
  if (!target) {
    return { success: false, error: `Docker profile "${cleanId}" was not found.`, status: 404 };
  }

  persisted.activeProfileId = target.id;
  writePersistedFile(persisted);
  applyDockerProfileToEnv(target);

  const state = listDockerProfiles();
  const active = state.profiles.find((p) => p.id === target.id)!;
  return { success: true, profile: active, state };
}

export function deleteDockerProfile(
  profileId: string
): { success: true; deletedId: string; state: ReturnType<typeof listDockerProfiles> } | { success: false; error: string; status: number } {
  const cleanId = typeof profileId === 'string' ? profileId.trim() : '';
  if (BUILTIN_IDS.has(cleanId)) {
    return { success: false, error: 'Built-in local socket profiles cannot be deleted.', status: 400 };
  }
  const persisted = readPersistedFile();
  const idx = persisted.customProfiles.findIndex((p) => p.id === cleanId);
  if (idx === -1) {
    return { success: false, error: `Docker profile "${cleanId}" was not found.`, status: 404 };
  }
  persisted.customProfiles.splice(idx, 1);
  if (persisted.activeProfileId === cleanId) {
    persisted.activeProfileId = 'local-relay';
    applyDockerProfileToEnv(BUILTIN_PROFILES[0]);
  }
  writePersistedFile(persisted);
  return { success: true, deletedId: cleanId, state: listDockerProfiles() };
}
