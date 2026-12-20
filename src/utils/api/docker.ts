import type { DockerSystemInfo } from '../../types';

export async function fetchDockerSystemStatus(): Promise<DockerSystemInfo | null> {
  try {
    const res = await fetch('/api/docker/status', { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    return data as DockerSystemInfo;
  } catch {
    return null;
  }
}

