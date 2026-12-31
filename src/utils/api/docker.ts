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

export interface ContainerResourceLimits {
  cpuLimitPercent: number;
  memoryLimitMb: number;
  reservationMb: number;
}

export async function fetchContainerResources(containerId: string): Promise<{
  success: boolean;
  limits: ContainerResourceLimits;
  liveDocker?: boolean;
} | null> {
  try {
    const res = await apiFetch(`/api/docker/containers/${encodeURIComponent(containerId)}/resources`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function updateContainerResources(
  containerId: string,
  limits: Partial<ContainerResourceLimits>
): Promise<{ success: boolean; limits?: ContainerResourceLimits; message?: string }> {
  try {
    const res = await apiFetch(`/api/docker/containers/${encodeURIComponent(containerId)}/resources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(limits),
    });
    return await res.json();
  } catch (err: unknown) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Failed to update resource limits',
    };
  }
}

export async function triggerContainerSelfHeal(
  containerId: string,
  force = false
): Promise<{
  success: boolean;
  status: 'healthy' | 'recovered' | 'restarted';
  diagnosis: string;
  actionTaken: string;
}> {
  try {
    const res = await apiFetch(`/api/docker/containers/${encodeURIComponent(containerId)}/self-heal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force }),
    });
    return await res.json();
  } catch (err: unknown) {
    return {
      success: false,
      status: 'healthy',
      diagnosis: 'Watchdog check timed out',
      actionTaken: err instanceof Error ? err.message : 'Error communicating with host engine',
    };
  }
}
