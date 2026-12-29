export interface ServerDiagnosticBundle {
  schemaVersion: number;
  redacted: boolean;
  generatedAt: string;
  requestId?: string;
  backend?: Record<string, unknown>;
  docker?: {
    connected: boolean;
    simulated: boolean;
    socketPath?: string;
  };
  agents?: Record<string, unknown>;
  configs?: Record<string, unknown>;
  gateway?: Record<string, unknown>;
  everos?: Record<string, unknown>;
  recentApiLogs?: unknown[];
  recentRequests?: unknown[];
}

import { apiFetch } from './core';

export async function fetchServerDiagnosticBundle(timeoutMs = 8000): Promise<ServerDiagnosticBundle | null> {
  try {
    const res = await apiFetch('/api/diagnostics/bundle', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      timeoutMs,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerDiagnosticBundle;
  } catch {
    return null;
  }
}
