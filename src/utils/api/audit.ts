import { getApiAuthHeaders } from './core';

export type AuditCategory = 'config' | 'container' | 'gateway' | 'env' | 'skills' | 'security' | 'system';
export type AuditOutcome = 'success' | 'rejected' | 'error';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  category: AuditCategory;
  target: string;
  outcome: AuditOutcome;
  status: number;
  requestId?: string;
  actor: string;
  tenantId?: string;
  summary: string;
  changedPaths?: string[];
}

export interface AuditLogsResponse {
  success: boolean;
  logs: AuditLogEntry[];
  total: number;
  filePath?: string;
  tokenGuardEnabled?: boolean;
}

export async function fetchAuditLogs(options?: {
  category?: string;
  target?: string;
  tenantId?: string;
  limit?: number;
}): Promise<AuditLogsResponse> {
  const params = new URLSearchParams();
  if (options?.category && options.category !== 'all') {
    params.set('category', options.category);
  }
  if (options?.target?.trim()) {
    params.set('target', options.target.trim());
  }
  if (options?.tenantId && options.tenantId !== 'all') {
    params.set('tenantId', options.tenantId);
  }
  if (options?.limit) {
    params.set('limit', String(options.limit));
  }
  const qs = params.toString();
  try {
    const res = await fetch(`/api/audit-logs${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) {
      return { success: false, logs: [], total: 0 };
    }
    const data = await res.json();
    return {
      success: Boolean(data?.success ?? true),
      logs: Array.isArray(data?.logs) ? data.logs : [],
      total: Number(data?.total ?? 0),
      filePath: typeof data?.filePath === 'string' ? data.filePath : undefined,
      tokenGuardEnabled: Boolean(data?.tokenGuardEnabled),
    };
  } catch {
    return { success: false, logs: [], total: 0 };
  }
}

export async function clearAuditLogs(): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch('/api/audit-logs', {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        ...getApiAuthHeaders(),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, error: data?.error || `HTTP ${res.status}` };
    }
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}
