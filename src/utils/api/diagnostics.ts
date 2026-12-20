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

export async function fetchServerDiagnosticBundle(timeoutMs = 8000): Promise<ServerDiagnosticBundle | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('/api/diagnostics/bundle', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerDiagnosticBundle;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
