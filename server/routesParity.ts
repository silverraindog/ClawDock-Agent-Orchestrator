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

export function createParityRouter(): Router {
  const router = express.Router();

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
