import type { DockerSystemInfo } from '../../types';
import { apiFetch } from './core';

export interface DockerEndpointProfile {
  id: string;
  name: string;
  kind: 'unix' | 'tcp';
  uri: string;
  description?: string;
  tlsVerify?: boolean;
  builtin: boolean;
  active: boolean;
  reachable?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface DockerProfilesResponse {
  success: boolean;
  activeProfileId: string;
  activeUri: string;
  profiles: DockerEndpointProfile[];
  dockerAvailable: boolean;
  profile?: DockerEndpointProfile;
  deletedId?: string;
  error?: string;
}

export async function fetchDockerSystemStatus(): Promise<DockerSystemInfo | null> {
  try {
    const res = await apiFetch('/api/docker/status', { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    return data as DockerSystemInfo;
  } catch {
    return null;
  }
}

export async function fetchDockerProfiles(): Promise<DockerProfilesResponse | null> {
  try {
    const res = await apiFetch('/api/docker/profiles', { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as DockerProfilesResponse;
  } catch {
    return null;
  }
}

export async function createDockerProfile(payload: {
  name: string;
  uri: string;
  description?: string;
  tlsVerify?: boolean;
  activate?: boolean;
}): Promise<{ ok: boolean; status: number; data: DockerProfilesResponse | { error?: string } }> {
  const res = await apiFetch('/api/docker/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return { ok: res.ok, status: res.status, data };
}

export async function activateDockerProfile(
  profileId: string
): Promise<{ ok: boolean; status: number; data: DockerProfilesResponse | { error?: string } }> {
  const res = await apiFetch(`/api/docker/profiles/${encodeURIComponent(profileId)}/activate`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return { ok: res.ok, status: res.status, data };
}

export async function deleteDockerProfile(
  profileId: string
): Promise<{ ok: boolean; status: number; data: DockerProfilesResponse | { error?: string } }> {
  const res = await apiFetch(`/api/docker/profiles/${encodeURIComponent(profileId)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return { ok: res.ok, status: res.status, data };
}
