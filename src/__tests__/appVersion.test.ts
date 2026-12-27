import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStateRouter } from '../../server/routesState';

function createTestServer() {
  const app = express();
  app.use(
    createStateRouter({
      getAgentStates: () => ({}),
      setAgentStates: () => {},
      agentStatsHistory: {},
      getCachedLLMHealth: () => null,
      checkLLMProvidersHealth: async () => ({}),
      configMigrator: {},
      generateAgentPoint: () => ({}),
      getSerializedAgentStates: () => ({}),
      inspectOpenClawConfigFiles: () => ({}),
      loadClawdockPersistence: () => ({}),
      mergePersistenceSafelyServer: () => ({}),
      normalizePersistenceVersionsAndSecrets: (v: any) => v,
      reconcileWithDocker: async () => ({}),
      saveClawdockPersistence: () => {},
      savePersistentState: () => {},
      syncOpenClawGatewayConfig: () => {},
    })
  );
  return http.createServer(app);
}

async function fetchVersion(server: http.Server): Promise<any> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/app/version`);
    return await res.json();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('APP_VERSION propagation', () => {
  const originalEnv = process.env.APP_VERSION;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.APP_VERSION;
    } else {
      process.env.APP_VERSION = originalEnv;
    }
  });

  it('prefers explicit APP_VERSION env var over package.json and git tags', async () => {
    process.env.APP_VERSION = '2.4.1';
    const data = await fetchVersion(createTestServer());
    expect(data.success).toBe(true);
    expect(data.source).toBe('env');
    expect(data.appVersion).toBe('2.4.1');
    expect(data.version).toBe('v2.4.1');
    expect(data.semver.version).toBe('2.4.1');
  });

  it('falls back to package.json when APP_VERSION is unset or dev', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    process.env.APP_VERSION = 'dev';
    const data = await fetchVersion(createTestServer());
    expect(data.success).toBe(true);
    expect(data.packageVersion).toBe(pkg.version);
    expect(data.version).toBe(`v${pkg.version}`);
  });

  it('ignores non-SemVer git commit hashes when package.json is present', async () => {
    const dockerExec = await import('../../server/dockerExec');
    const spy = (await import('vitest')).vi
      .spyOn(dockerExec, 'runGitFileSync')
      .mockImplementation((args: string[]) => {
        if (args.includes('--abbrev=0')) throw new Error('No names found');
        if (args.includes('--always')) return '84e9c3e\n';
        return '';
      });
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
      delete process.env.APP_VERSION;
      const data = await fetchVersion(createTestServer());
      expect(data.source).toBe('package');
      expect(data.version).toBe(`v${pkg.version}`);
    } finally {
      spy.mockRestore();
    }
  });

  it('wires APP_VERSION in Dockerfile and GitHub Actions workflow', () => {
    const dockerfile = fs.readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('ARG APP_VERSION=dev');
    expect(dockerfile).toContain('APP_VERSION=$APP_VERSION');
    expect(dockerfile).toContain('COPY package.json ./');

    const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain("node -p \"require('./package.json').version\"");
    expect(workflow).toContain('APP_VERSION=${{ steps.get-version.outputs.version }}');
    expect(workflow).toContain('APP_VERSION=${{ env.NEW_VERSION }}');
  });
});
