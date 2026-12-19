import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function normalizeRoutePath(routePath: string): string {
  return (
    routePath
      .replace(/\{([^}]+)\}/g, ':param')
      .replace(/:([A-Za-z0-9_]+)/g, ':param')
      .replace(/\/+$/, '') || '/'
  );
}

function collectExpressRoutes(source: string): Set<string> {
  const routes = new Set<string>();
  const singleRe = /app\.(get|post|put|delete|patch)\(\s*['"`](\/api\/[^'"`]+)['"`]/g;
  let match: RegExpExecArray | null;
  while ((match = singleRe.exec(source)) !== null) {
    routes.add(`${match[1].toUpperCase()} ${normalizeRoutePath(match[2])}`);
  }

  const arrayRe = /app\.(get|post|put|delete|patch)\(\s*\[([^\]]+)\]/g;
  while ((match = arrayRe.exec(source)) !== null) {
    const method = match[1].toUpperCase();
    const pathLiteralRe = /['"`](\/api\/[^'"`]+)['"`]/g;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = pathLiteralRe.exec(match[2])) !== null) {
      routes.add(`${method} ${normalizeRoutePath(pMatch[1])}`);
    }
  }
  return routes;
}

function collectFastApiRoutes(sources: string[]): Set<string> {
  const routes = new Set<string>();
  const directRe = /@(?:app|router)\.(get|post|put|delete|patch)\(\s*['"](\/api\/[^'"]*)['"]/g;
  const apiRouteRe = /@(?:app|router)\.api_route\(\s*['"](\/api\/[^'"]+)['"][^)]*methods\s*=\s*\[([^\]]+)\]/g;
  const prefixRe = /^PREFIX\s*=\s*['"](\/api\/[^'"]+)['"]/m;
  const routerEmptyRe = /@router\.(get|post|put|delete|patch)\(\s*(?:f?['"]([^'"]*)['"]|PREFIX)\s*[,)]/g;

  for (const src of sources) {
    let match: RegExpExecArray | null;
    while ((match = directRe.exec(src)) !== null) {
      routes.add(`${match[1].toUpperCase()} ${normalizeRoutePath(match[2])}`);
    }
    while ((match = apiRouteRe.exec(src)) !== null) {
      const routePath = normalizeRoutePath(match[1]);
      const methodRe = /['"]([A-Za-z]+)['"]/g;
      let mMatch: RegExpExecArray | null;
      while ((mMatch = methodRe.exec(match[2])) !== null) {
        routes.add(`${mMatch[1].toUpperCase()} ${routePath}`);
      }
    }
    const prefixMatch = prefixRe.exec(src);
    if (prefixMatch) {
      const prefix = prefixMatch[1];
      while ((match = routerEmptyRe.exec(src)) !== null) {
        const suffix = match[2] || '';
        const full = suffix.startsWith('/api/') ? suffix : `${prefix}${suffix}`;
        routes.add(`${match[1].toUpperCase()} ${normalizeRoutePath(full)}`);
      }
    }
  }
  return routes;
}

describe('Express and FastAPI route parity', () => {
  const rootDir = process.cwd();
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  const pythonDir = path.join(rootDir, 'python_backend');
  const pythonSources = fs
    .readdirSync(pythonDir)
    .filter((f) => f.endsWith('.py') && !f.startsWith('test_'))
    .map((f) => fs.readFileSync(path.join(pythonDir, f), 'utf8'));

  const expressRoutes = collectExpressRoutes(serverSource);
  const fastApiRoutes = collectFastApiRoutes(pythonSources);

  const criticalSharedRoutes = [
    'GET /api/agents',
    'GET /api/agents/:param/config',
    'PUT /api/agents/:param/config',
    'POST /api/agents/:param/config/preflight',
    'GET /api/agents/:param/logs',
    'GET /api/agents/:param/detect',
    'GET /api/system/parity',
    'GET /api/everos/status',
    'GET /api/env-files',
  ];

  it('registers all critical shared endpoints in both Express and FastAPI', () => {
    for (const route of criticalSharedRoutes) {
      expect(expressRoutes.has(route), `Missing in server.ts: ${route}`).toBe(true);
      expect(fastApiRoutes.has(route), `Missing in python_backend/*.py: ${route}`).toBe(true);
    }
  });

  it('wires routes_preflight router into python_backend/main.py', () => {
    const mainPy = fs.readFileSync(path.join(pythonDir, 'main.py'), 'utf8');
    expect(mainPy).toContain('import routes_preflight');
    expect(mainPy).toContain('app.include_router(routes_preflight.router)');
  });
});
