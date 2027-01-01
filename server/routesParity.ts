import express, { Request, Response, Router } from 'express';

const SAFE_SERVICE_HOST_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function resolvePythonBackendBaseUrl(rawUrl = process.env.PYTHON_BACKEND_URL): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host) && !SAFE_SERVICE_HOST_RE.test(host)) {
    return null;
  }
  return parsed.origin;
}

function forwardOrRequirePython(featureLabel: string) {
  return async (req: Request, res: Response) => {
    const baseUrl = resolvePythonBackendBaseUrl();
    if (!baseUrl) {
      return res.status(503).json({
        success: false,
        detail: `${featureLabel} requires the Python backend.`,
        backend: 'node-express',
      });
    }

    const originalUrl = req.originalUrl || req.url || '';
    if (!originalUrl.startsWith('/api/') || originalUrl.includes('\\') || originalUrl.includes('..') || originalUrl.includes('@')) {
      return res.status(400).json({ success: false, detail: 'Invalid request path.' });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const target = new URL(originalUrl, baseUrl);
      if (target.origin !== baseUrl) {
        return res.status(400).json({ success: false, detail: 'Invalid target path.' });
      }
      const headers: Record<string, string> = {};
      const contentType = req.headers['content-type'];
      if (typeof contentType === 'string') headers['Content-Type'] = contentType;
      const accept = req.headers.accept;
      if (typeof accept === 'string') headers['Accept'] = accept;

      const init: RequestInit = {
        method: req.method,
        headers,
        signal: controller.signal,
      };
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
        init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      }

      const upstream = await fetch(target.toString(), init);
      const upstreamType = upstream.headers.get('content-type') || 'application/json';
      const bodyBuffer = Buffer.from(await upstream.arrayBuffer());
      res.status(upstream.status).setHeader('Content-Type', upstreamType);
      return res.send(bodyBuffer);
    } catch (err: any) {
      return res.status(503).json({
        success: false,
        detail: `${featureLabel} could not reach the Python backend: ${err?.message || 'unavailable'}`,
        backend: 'node-express',
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

export const CANONICAL_SHARED_ROUTES: readonly string[] = [
  '/api/health',
  '/api/agents',
  '/api/agents/resources',
  '/api/agents/logs',
  '/api/agents/fleet/stream',
  '/api/setup/host-status',
  '/api/docker/status',
  '/api/docker/socket-diagnostic',
  '/api/docker/connection-logs',
  '/api/docker/save-paths',
  '/api/docker/sync-paths',
  '/api/env-files',
  '/api/env-files/drift',
  '/api/env-files/drift/repair',
  '/api/updates',
  '/api/updates/check',
  '/api/chat',
  '/api/chat/stream',
  '/api/parity/status',
  '/api/ci/status',
  '/api/releases',
  '/api/export/archive.tar.gz',
  '/api/mcp/sync-everos',
];

export function createParityRouter(): Router {
  const router = express.Router();

  router.get('/api/parity/status', async (_req: Request, res: Response) => {
    const started = Date.now();
    const fastApiBase = resolvePythonBackendBaseUrl();
    let fastApiStatus: 'online' | 'offline' | 'unconfigured' = fastApiBase ? 'offline' : 'unconfigured';
    let latencyMs: number | null = null;
    let fastApiRouteCount: number | null = null;
    let fastApiRoutes: string[] = [];
    let fastApiError: string | null = null;

    if (fastApiBase) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        const upstream = await fetch(`${fastApiBase}/api/parity/status`, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        latencyMs = Date.now() - started;
        if (upstream.ok) {
          const payload = (await upstream.json()) as Record<string, unknown>;
          fastApiStatus = 'online';
          fastApiRoutes = Array.isArray(payload.apiRoutes)
            ? payload.apiRoutes.filter((r): r is string => typeof r === 'string')
            : [];
          fastApiRouteCount =
            typeof payload.routeCount === 'number' ? payload.routeCount : fastApiRoutes.length;
        } else {
          fastApiError = `HTTP ${upstream.status}`;
        }
      } catch (err: any) {
        latencyMs = Date.now() - started;
        fastApiError = err?.name === 'AbortError' ? 'Timed out after 2.5s' : err?.message || 'unreachable';
      } finally {
        clearTimeout(timer);
      }
    }

    const fastApiSet = new Set(fastApiRoutes);
    const missingInFastApi =
      fastApiStatus === 'online'
        ? CANONICAL_SHARED_ROUTES.filter((r) => !fastApiSet.has(r))
        : [];
    const matchedCount =
      fastApiStatus === 'online'
        ? CANONICAL_SHARED_ROUTES.length - missingInFastApi.length
        : CANONICAL_SHARED_ROUTES.length;

    return res.setHeader('Cache-Control', 'no-store').json({
      success: true,
      backend: 'node-express',
      fastApiStatus,
      fastApiConfigured: Boolean(fastApiBase),
      latencyMs,
      canonicalRouteCount: CANONICAL_SHARED_ROUTES.length,
      canonicalRoutes: CANONICAL_SHARED_ROUTES,
      fastApiRouteCount,
      matchedCount,
      missingInFastApi,
      inParity: fastApiStatus !== 'online' || missingInFastApi.length === 0,
      fastApiError,
      checkedAt: new Date().toISOString(),
    });
  });

  const hermesHandler = forwardOrRequirePython('Hermes configuration driver');
  router.get('/api/hermes/config', hermesHandler);
  router.post('/api/hermes/config', hermesHandler);

  const picoLauncherHandler = forwardOrRequirePython('PicoClaw launcher proxy');
  router.get('/api/picoclaw/launcher/:path(*)', picoLauncherHandler);
  router.post('/api/picoclaw/launcher/:path(*)', picoLauncherHandler);
  router.put('/api/picoclaw/launcher/:path(*)', picoLauncherHandler);
  router.patch('/api/picoclaw/launcher/:path(*)', picoLauncherHandler);
  router.delete('/api/picoclaw/launcher/:path(*)', picoLauncherHandler);

  const zeroclawRepairHandler = forwardOrRequirePython('ZeroClaw repair');
  router.get('/api/zeroclaw/repair/sources', zeroclawRepairHandler);
  router.get('/api/zeroclaw/repair/source', zeroclawRepairHandler);
  router.post('/api/zeroclaw/repair/preview', zeroclawRepairHandler);
  router.post('/api/zeroclaw/repair/apply', zeroclawRepairHandler);
  router.get('/api/zeroclaw/repair/form', zeroclawRepairHandler);
  router.post('/api/zeroclaw/repair/form', zeroclawRepairHandler);

  const openclawRepairHandler = forwardOrRequirePython('OpenClaw repair');
  router.get('/api/openclaw/repair/sources', openclawRepairHandler);
  router.get('/api/openclaw/repair/source', openclawRepairHandler);
  router.post('/api/openclaw/repair/preview', openclawRepairHandler);
  router.post('/api/openclaw/repair/apply', openclawRepairHandler);

  const openclawDoctorHandler = forwardOrRequirePython('OpenClaw doctor');
  router.post('/api/openclaw/repair/doctor/preview', openclawDoctorHandler);
  router.get('/api/openclaw/repair/doctor/current', openclawDoctorHandler);
  router.post('/api/openclaw/repair/doctor/apply', openclawDoctorHandler);
  router.post('/api/openclaw/repair/doctor/cancel', openclawDoctorHandler);

  return router;
}
