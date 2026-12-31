import type { SystemUpdateItem } from '../../types';
import { apiFetch, getLocalUpdates, logApiFailure, saveLocalUpdates } from './core';

export async function fetchSystemUpdates(): Promise<SystemUpdateItem[]> {
  try {
    const res = await apiFetch('/api/updates', { headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.updates)) return data.updates;
    return [];
  } catch {
    return [];
  }
}

