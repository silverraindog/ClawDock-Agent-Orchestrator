import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { createEnvFilesRouter } from '../../server/routesEnvFiles';
import { CANONICAL_SHARED_ROUTES, createParityRouter } from '../../server/routesParity';
import { BackendParityPanel } from '../components/BackendParityPanel';
import { BotEnvDriftCard } from '../components/diagnostics/BotEnvDriftCard';
import { MemoryStoragePathSection } from '../components/memory/MemoryStoragePathSection';

function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Live route parity, bot .env drift repair, and EverOS UI defaults', () => {
  const servers: http.Server[] = [];
  const origEnv = { ...process.env };

  afterEach(async () => {
    process.env = { ...origEnv };
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
  });

  it('reports Express parity status and detects missing routes when FastAPI responds', async () => {
    const mockFastApi = express();
    mockFastApi.get('/api/parity/status', (_req, res) => {
      res.json({
        success: true,
        backend: 'python-fastapi',
        routeCount: CANONICAL_SHARED_ROUTES.length - 1,
        apiRoutes: CANONICAL_SHARED_ROUTES.filter((r) => r !== '/api/releases'),
      });
    });
    const fake = await listen(mockFastApi);
    servers.push(fake.server);
    process.env.PYTHON_BACKEND_URL = fake.baseUrl;

    const app = express();
    app.use(createParityRouter());
    const main = await listen(app);
    servers.push(main.server);

    const res = await fetch(`${main.baseUrl}/api/parity/status`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fastApiStatus).toBe('online');
    expect(body.inParity).toBe(false);
    expect(body.missingInFastApi).toEqual(['/api/releases']);
    expect(body.matchedCount).toBe(CANONICAL_SHARED_ROUTES.length - 1);
  });

  it('detects and repairs missing and legacy :8080 bot .env files while preserving custom secrets', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-drift-'));
    try {
      process.env.CLAWDOCK_HOME_ROOT = tmpRoot;
      const hermesDir = path.join(tmpRoot, 'hermes-agent');
      fs.mkdirSync(hermesDir, { recursive: true });
      fs.writeFileSync(
        path.join(hermesDir, '.env'),
        'DISCORD_TOKEN=keep-secret-token\nEVEROS_BASE_URL=http://everos:8080\nEVEROS_USER_ID=wrong\n',
        'utf8'
      );

      const app = express();
      app.use(express.json());
      app.use(
        createEnvFilesRouter({
          getAgentStates: () => ({}),
          savePersistentState: () => {},
          hasDockerControlChannel: () => false,
          getDockerExecEnv: () => process.env,
        })
      );
      const { server, baseUrl } = await listen(app);
      servers.push(server);

      const beforeRes = await fetch(`${baseUrl}/api/env-files/drift`);
      expect(beforeRes.status).toBe(200);
      const before = await beforeRes.json();
      expect(before.summary.total).toBe(4);
      expect(before.summary.missing).toBe(3);
      expect(before.summary.drifted).toBe(1);
      const hermesBefore = before.agents.find((a: any) => a.agentId === 'hermes-agent');
      expect(hermesBefore.legacyKeys).toContain('EVEROS_BASE_URL');
      expect(hermesBefore.wrongUserId).toBe(true);

      const repairRes = await fetch(`${baseUrl}/api/env-files/drift/repair`, { method: 'POST' });
      expect(repairRes.status).toBe(200);
      const after = await repairRes.json();
      expect(after.summary.healthy).toBe(4);
      expect(after.summary.missing).toBe(0);
      expect(after.summary.drifted).toBe(0);
      expect(after.repairedCount).toBe(4);

      const repairedHermes = fs.readFileSync(path.join(hermesDir, '.env'), 'utf8');
      expect(repairedHermes).toContain('DISCORD_TOKEN=keep-secret-token');
      expect(repairedHermes).toContain('EVEROS_BASE_URL=http://everos:8888');
      expect(repairedHermes).toContain('EVEROS_USER_ID=hermes');
      expect(repairedHermes).not.toContain('http://everos:8080');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps Python CANONICAL_SHARED_ROUTES in sync with Express and defaults MemoryStoragePathSection to port 8888', () => {
    const pyParity = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/routes_parity.py'), 'utf8');
    for (const route of CANONICAL_SHARED_ROUTES) {
      expect(pyParity, `python_backend/routes_parity.py should include ${route}`).toContain(`"${route}"`);
    }

    const storageHtml = renderToStaticMarkup(
      <MemoryStoragePathSection
        agentId="hermes-agent"
        config={{} as any}
        onUpdateStorage={() => {}}
      />
    );
    expect(storageHtml).toContain('http://everos:8888');
    expect(storageHtml).not.toContain('http://everos:8080');

    const parityHtml = renderToStaticMarkup(
      <BackendParityPanel
        initialStatus={{
          success: true,
          backend: 'node-express',
          fastApiStatus: 'online',
          latencyMs: 12,
          canonicalRouteCount: 18,
          fastApiRouteCount: 112,
          matchedCount: 18,
          missingInFastApi: [],
          inParity: true,
          checkedAt: new Date().toISOString(),
        }}
      />
    );
    expect(parityHtml).toContain('In parity (18/18)');
    expect(parityHtml).toContain('12ms');

    const driftHtml = renderToStaticMarkup(
      <BotEnvDriftCard
        initialReport={{
          success: true,
          homeRoot: '/app/data/bots-home',
          canonicalUrl: 'http://everos:8888',
          agents: [
            {
              agentId: 'hermes-agent',
              expectedUserId: 'hermes',
              filePath: '/app/data/bots-home/hermes-agent/.env',
              exists: true,
              mode: '0600',
              missingKeys: [],
              legacyKeys: ['EVEROS_BASE_URL'],
              wrongUserId: false,
              actualUserId: 'hermes',
              actualBaseUrl: 'http://everos:8080',
              drifted: true,
            },
          ],
          summary: { total: 1, healthy: 0, drifted: 1, missing: 0 },
          checkedAt: new Date().toISOString(),
        }}
      />
    );
    expect(driftHtml).toContain('0/1 synced');
    expect(driftHtml).toContain('legacy :8080 URL');
  });
});
