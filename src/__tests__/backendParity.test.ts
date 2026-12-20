import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

function normalizeRoutePath(routePath: string): string {
  return (
    routePath
      .replace(/\{([^}]+)\}/g, ':param')
      .replace(/:([A-Za-z0-9_]+)(?:\(\*\))?/g, ':param')
      .replace(/\/+$/, '') || '/'
  );
}

function collectExpressRoutes(sources: string[]): {
  routes: Set<string>;
  methodsByPath: Map<string, Set<string>>;
  duplicates: string[];
} {
  const routes = new Set<string>();
  const methodsByPath = new Map<string, Set<string>>();
  const counts = new Map<string, number>();

  const record = (method: string, routePath: string) => {
    const upper = method.toUpperCase();
    const normPath = normalizeRoutePath(routePath);
    const key = `${upper} ${normPath}`;
    routes.add(key);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!methodsByPath.has(normPath)) {
      methodsByPath.set(normPath, new Set());
    }
    methodsByPath.get(normPath)!.add(upper);
  };

  for (const source of sources) {
    const singleRe = /(?:app|router)\.(get|post|put|delete|patch|all)\(\s*['"`](\/api\/[^'"`]+)['"`]/g;
    let match: RegExpExecArray | null;
    while ((match = singleRe.exec(source)) !== null) {
      record(match[1], match[2]);
    }

    const arrayRe = /(?:app|router)\.(get|post|put|delete|patch|all)\(\s*\[([^\]]+)\]/g;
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

  // Detect specific HTTP verbs shadowed by an app.all/router.all registration on the same path
  for (const [normPath, methods] of methodsByPath.entries()) {
    if (!methods.has('ALL')) continue;
    for (const verb of HTTP_METHODS) {
      if (methods.has(verb)) {
        duplicates.push(`${verb} ${normPath} shadowed by ALL`);
      }
    }
  }

  return { routes, methodsByPath, duplicates: duplicates.sort() };
}

function collectFastApiRoutes(sources: string[]): {
  routes: Set<string>;
  methodsByPath: Map<string, Set<string>>;
} {
  const routes = new Set<string>();
  const methodsByPath = new Map<string, Set<string>>();

  const record = (method: string, routePath: string) => {
    const upper = method.toUpperCase();
    if (upper === 'HEAD' || upper === 'OPTIONS') return;
    const normPath = normalizeRoutePath(routePath);
    routes.add(`${upper} ${normPath}`);
    if (!methodsByPath.has(normPath)) {
      methodsByPath.set(normPath, new Set());
    }
    methodsByPath.get(normPath)!.add(upper);
  };

  const directRe = /@(?:app|router)\.(get|post|put|delete|patch)\(\s*['"](\/api\/[^'"]*)['"]/g;
  const apiRouteRe = /@(?:app|router)\.api_route\(\s*['"](\/api\/[^'"]+)['"][^)]*methods\s*=\s*\[([^\]]+)\]/g;
  const prefixRe = /^PREFIX\s*=\s*['"](\/api\/[^'"]+)['"]/m;
  const routerEmptyRe = /@router\.(get|post|put|delete|patch)\(\s*(?:f?['"]([^'"]*)['"]|PREFIX)\s*[,)]/g;
  const routerPrefixConcatRe = /@router\.(get|post|put|delete|patch)\(\s*PREFIX\s*\+\s*['"]([^'"]+)['"]/g;
  const routerPrefixApiRouteRe =
    /@router\.api_route\(\s*PREFIX(?:\s*\+\s*['"]([^'"]+)['"])?[^)]*methods\s*=\s*\[([^\]]+)\]/g;

  for (const src of sources) {
    let match: RegExpExecArray | null;
    while ((match = directRe.exec(src)) !== null) {
      record(match[1], match[2]);
    }
    while ((match = apiRouteRe.exec(src)) !== null) {
      const methodRe = /['"]([A-Za-z]+)['"]/g;
      let mMatch: RegExpExecArray | null;
      while ((mMatch = methodRe.exec(match[2])) !== null) {
        record(mMatch[1], match[1]);
      }
    }
    const prefixMatch = prefixRe.exec(src);
    if (prefixMatch) {
      const prefix = prefixMatch[1];
      while ((match = routerEmptyRe.exec(src)) !== null) {
        const suffix = match[2] || '';
        const full = suffix.startsWith('/api/') ? suffix : `${prefix}${suffix}`;
        record(match[1], full);
      }
      while ((match = routerPrefixConcatRe.exec(src)) !== null) {
        record(match[1], `${prefix}${match[2]}`);
      }
      while ((match = routerPrefixApiRouteRe.exec(src)) !== null) {
        const suffix = match[1] || '';
        const methodRe = /['"]([A-Za-z]+)['"]/g;
        let mMatch: RegExpExecArray | null;
        while ((mMatch = methodRe.exec(match[2])) !== null) {
          record(mMatch[1], `${prefix}${suffix}`);
        }
      }
    }
  }
  return { routes, methodsByPath };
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

  const {
    routes: expressRoutes,
    methodsByPath: expressMethodsByPath,
    duplicates: expressDuplicates,
  } = collectExpressRoutes([serverSource, ...extraServerSources]);
  const { routes: fastApiRoutes, methodsByPath: fastApiMethodsByPath } =
    collectFastApiRoutes(pythonSources);

  const criticalSharedRoutes = [
    'GET /api/agents',
    'GET /api/agents/:param/config',
    'PUT /api/agents/:param/config',
    'POST /api/agents/:param/config',
    'POST /api/agents/:param/config/preflight',
    'POST /api/fleet/preflight',
    'GET /api/agents/:param/logs',
    'DELETE /api/agents/:param/logs',
    'GET /api/agents/:param/detect',
    'GET /api/system/parity',
    'GET /api/everos/status',
    'GET /api/presets',
    'POST /api/mcp/run',
    'GET /api/env-files',
    'GET /api/diagnostics/bundle',
  ];

  it('registers all critical shared endpoints in both Express and FastAPI', () => {
    for (const route of criticalSharedRoutes) {
      expect(expressRoutes.has(route), `Missing in Express: ${route}`).toBe(true);
      expect(fastApiRoutes.has(route), `Missing in python_backend/*.py: ${route}`).toBe(true);
    }
  });

  it('has zero non-wildcard API path drift between Express and FastAPI', () => {
    const expressPaths = Array.from(expressMethodsByPath.keys())
      .filter((p) => !p.includes('*'))
      .sort();
    const pythonPaths = Array.from(fastApiMethodsByPath.keys())
      .filter((p) => !p.includes('*'))
      .sort();

    const onlyInExpress = expressPaths.filter((p) => !fastApiMethodsByPath.has(p));
    const onlyInPython = pythonPaths.filter((p) => !expressMethodsByPath.has(p));

    expect(onlyInExpress).toEqual([]);
    expect(onlyInPython).toEqual([]);
  });

  it('has no HTTP method mismatch on explicit shared routes', () => {
    const mismatches: string[] = [];
    for (const [normPath, eMethods] of expressMethodsByPath.entries()) {
      if (normPath.includes('*') || eMethods.has('ALL')) continue;
      const pMethods = fastApiMethodsByPath.get(normPath);
      if (!pMethods) continue;
      const eSorted = Array.from(eMethods).sort().join(',');
      const pSorted = Array.from(pMethods).sort().join(',');
      if (eSorted !== pSorted) {
        mismatches.push(`${normPath}: Express=[${eSorted}] vs FastAPI=[${pSorted}]`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('has no duplicate or shadowed Express route registrations across server.ts and server/*', () => {
    expect(expressDuplicates).toEqual([]);
  });

  it('wires modular routers in both Express and FastAPI entrypoints', () => {
    const mainPy = fs.readFileSync(path.join(pythonDir, 'main.py'), 'utf8');
    for (const pyRouter of [
      'routes_preflight',
      'routes_presets',
      'routes_everos',
      'routes_mcp',
      'routes_parity',
    ]) {
      expect(mainPy).toContain(`import ${pyRouter}`);
      expect(mainPy).toContain(`app.include_router(${pyRouter}.router)`);
    }

    expect(serverSource).toContain("import { createSystemRouter } from './server/routesSystem'");
    expect(serverSource).toContain("import { createPresetsRouter } from './server/routesPresets'");
    expect(serverSource).toContain("import { createMcpRouter } from './server/routesMcp'");
    expect(serverSource).toContain("import { createEverOSRouter } from './server/routesEverOS'");
    expect(serverSource).toContain("import { createDockerRouter } from './server/routesDocker'");
    expect(serverSource).toContain("import { createUpdatesRouter } from './server/routesUpdates'");
    expect(serverSource).toContain("import { createParityRouter } from './server/routesParity'");
    expect(serverSource).toContain('app.use(createSystemRouter(app))');
    expect(serverSource).toContain('app.use(createPresetsRouter(');
    expect(serverSource).toContain('app.use(createMcpRouter(');
    expect(serverSource).toContain('app.use(everosRouter)');
    expect(serverSource).toContain('app.use(createDockerRouter(');
    expect(serverSource).toContain('app.use(createUpdatesRouter(');
    expect(serverSource).toContain('app.use(createParityRouter())');

    const extractedExpressRouters = [
      { symbol: 'createDiagnosticsRouter', modulePath: './server/routesDiagnostics' },
      { symbol: 'createExportRouter', modulePath: './server/routesExport' },
      { symbol: 'createProxyRouter', modulePath: './server/routesProxy' },
      { symbol: 'createEnvFilesRouter', modulePath: './server/routesEnvFiles' },
      { symbol: 'createAgentGatewayRouter', modulePath: './server/routesAgentGateway' },
      { symbol: 'createInstalledSkillsRouter', modulePath: './server/routesInstalledSkills' },
      { symbol: 'createMemoryBackendRouter', modulePath: './server/routesMemoryBackend' },
      { symbol: 'createDiscordRouter', modulePath: './server/routesDiscord' },
      { symbol: 'createStateRouter', modulePath: './server/routesState' },
      { symbol: 'createAgentsRouter', modulePath: './server/routesAgents' },
    ];
    for (const { symbol, modulePath } of extractedExpressRouters) {
      expect(serverSource, `Missing import symbol ${symbol}`).toContain(symbol);
      expect(serverSource, `Missing import module ${modulePath}`).toContain(modulePath);
      expect(serverSource, `Missing mount app.use(${symbol}(`).toContain(`app.use(${symbol}(`);
    }
  });

  it('keeps zero inline API business routes in server.ts outside wildcard fallbacks', () => {
    const inlineRouteRe = /\bapp\.(get|post|put|delete|patch|all)\(\s*['"`]([^'"`]+)['"`]/g;
    const leftover: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = inlineRouteRe.exec(serverSource)) !== null) {
      const routePath = match[2];
      if (routePath === '/api/*' || routePath === '*') continue;
      leftover.push(`${match[1].toUpperCase()} ${routePath}`);
    }
    expect(leftover).toEqual([]);
  });

  it('uses shell-free subprocess wrappers across server.ts and server/*', () => {
    const serverDir = path.join(rootDir, 'server');
    const files = [
      path.join(rootDir, 'server.ts'),
      ...fs.readdirSync(serverDir)
        .filter((name) => name.endsWith('.ts'))
        .map((name) => path.join(serverDir, name)),
    ];
    const shellCallRe = /(?<![.\w])(execSync|exec)\s*\(/;
    const offenders: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (shellCallRe.test(content)) {
        offenders.push(path.relative(rootDir, file).replace(/\\/g, '/'));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('avoids innerHTML and shell=True in non-test Python backend files', () => {
    const offenders: string[] = [];
    for (const name of fs.readdirSync(pythonDir)) {
      if (!name.endsWith('.py') || name.startsWith('test_')) continue;
      const content = fs.readFileSync(path.join(pythonDir, name), 'utf8');
      if (/innerHTML|shell\s*=\s*True/.test(content)) {
        offenders.push(`python_backend/${name}`);
      }
    }
    expect(offenders).toEqual([]);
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
