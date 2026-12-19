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

function collectExpressRoutes(sources: string[]): { routes: Set<string>; duplicates: string[] } {
  const routes = new Set<string>();
  const counts = new Map<string, number>();

  const record = (method: string, routePath: string) => {
    const key = `${method.toUpperCase()} ${normalizeRoutePath(routePath)}`;
    routes.add(key);
    counts.set(key, (counts.get(key) || 0) + 1);
  };

  for (const source of sources) {
    const singleRe = /(?:app|router)\.(get|post|put|delete|patch)\(\s*['"`](\/api\/[^'"`]+)['"`]/g;
    let match: RegExpExecArray | null;
    while ((match = singleRe.exec(source)) !== null) {
      record(match[1], match[2]);
    }

    const arrayRe = /(?:app|router)\.(get|post|put|delete|patch)\(\s*\[([^\]]+)\]/g;
    while ((match = arrayRe.exec(source)) !== null) {
      const method = match[1];
      const pathLiteralRe = /['"`](\/api\/[^'"`]+)['"`]/g;
      const seenInDecl = new Set<string>();
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pathLiteralRe.exec(match[2])) !== null) {
        const normalized = `${method.toUpperCase()} ${normalizeRoutePath(pMatch[1])}`;
        if (!seenInDecl.has(normalized)) {
          seenInDecl.add(normalized);
          record(method, pMatch[1]);
        }
      }
    }
  }

  const duplicates = Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([key, count]) => `${key} (${count}x)`);

  return { routes, duplicates };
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
  const serverDir = path.join(rootDir, 'server');
  const extraServerSources = fs.existsSync(serverDir)
    ? fs
        .readdirSync(serverDir)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => fs.readFileSync(path.join(serverDir, f), 'utf8'))
    : [];

  const pythonDir = path.join(rootDir, 'python_backend');
  const pythonSources = fs
    .readdirSync(pythonDir)
    .filter((f) => f.endsWith('.py') && !f.startsWith('test_'))
    .map((f) => fs.readFileSync(path.join(pythonDir, f), 'utf8'));

  const { routes: expressRoutes, duplicates: expressDuplicates } = collectExpressRoutes([
    serverSource,
    ...extraServerSources,
  ]);
  const fastApiRoutes = collectFastApiRoutes(pythonSources);

  const criticalSharedRoutes = [
    'GET /api/agents',
    'GET /api/agents/:param/config',
    'PUT /api/agents/:param/config',
    'POST /api/agents/:param/config/preflight',
    'POST /api/fleet/preflight',
    'GET /api/agents/:param/logs',
    'GET /api/agents/:param/detect',
    'GET /api/system/parity',
    'GET /api/everos/status',
    'GET /api/env-files',
  ];

  it('registers all critical shared endpoints in both Express and FastAPI', () => {
    for (const route of criticalSharedRoutes) {
      expect(expressRoutes.has(route), `Missing in Express: ${route}`).toBe(true);
      expect(fastApiRoutes.has(route), `Missing in python_backend/*.py: ${route}`).toBe(true);
    }
  });

  it('has no duplicate Express route registrations across server.ts and server/*', () => {
    expect(expressDuplicates).toEqual([]);
  });

  it('wires modular routers in both Express and FastAPI entrypoints', () => {
    const mainPy = fs.readFileSync(path.join(pythonDir, 'main.py'), 'utf8');
    expect(mainPy).toContain('import routes_preflight');
    expect(mainPy).toContain('app.include_router(routes_preflight.router)');
    expect(serverSource).toContain("import { createSystemRouter } from './server/routesSystem'");
    expect(serverSource).toContain('app.use(createSystemRouter(app))');
  });

  it('avoids raw navigator.clipboard.writeText outside src/utils/clipboard.ts', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          const rel = path.relative(rootDir, full).replace(/\\/g, '/');
          if (rel === 'src/utils/clipboard.ts') continue;
          const content = fs.readFileSync(full, 'utf8');
          if (content.includes('navigator.clipboard.writeText')) {
            offenders.push(rel);
          }
        }
      }
    };
    walk(path.join(rootDir, 'src'));
    expect(offenders).toEqual([]);
  });

  it('avoids native browser confirm/alert/prompt dialogs in src/ runtime files', () => {
    const offenders: string[] = [];
    const dialogRe = /\bwindow\.(confirm|alert|prompt)\s*\(/;
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          if (dialogRe.test(content)) {
            offenders.push(path.relative(rootDir, full).replace(/\\/g, '/'));
          }
        }
      }
    };
    walk(path.join(rootDir, 'src'));
    expect(offenders).toEqual([]);
  });
});
