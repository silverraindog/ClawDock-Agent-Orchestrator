import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDefaultEverosUrl, resolveEverosUserId } from '../../server/everosHelpers';
import { createMcpRouter } from '../../server/routesMcp';
import { DEFAULT_NATIVE_FILES as backendDefaults } from '../../server/defaultNativeFiles';
import { DEFAULT_NATIVE_FILES as frontendDefaults } from '../data/defaults';
import { OPENCLAW_V2_CONFIG_DEFAULT } from '../data/openclawSchema';
import { inspectHostReadiness } from '../../server/hostReadiness';
import { createConfigGenerators } from '../../server/configGenerators';
import { createOpenClawSyncHelpers } from '../../server/openclawSync';
import {
  generateHermesYaml,
  generateOpenClawJson,
  generateZeroClawToml,
  mergeZeroClawTomlConfig,
  sanitizeOpenClawNativeObject,
} from '../utils/configParser';
import * as YAML from 'js-yaml';
import * as TOML from 'smol-toml';

function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

const EXPECTED_USER_IDS: Record<string, string> = {
  'hermes-agent': 'hermes',
  zeroclaw: 'zeroclaw',
  openclaw: 'openclaw',
  picoclaw: 'picoclaw',
};

describe('EVEROS_BASE_URL and EVEROS_USER_ID injection validation', () => {
  const servers: http.Server[] = [];
  const origEnv = { ...process.env };

  afterEach(async () => {
    process.env = { ...origEnv };
    await Promise.all(
      servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
    );
  });

  it('resolves canonical EVEROS_USER_ID for all supported agents', () => {
    expect(resolveEverosUserId('hermes-agent')).toBe('hermes');
    expect(resolveEverosUserId('hermes')).toBe('hermes');
    expect(resolveEverosUserId('zeroclaw')).toBe('zeroclaw');
    expect(resolveEverosUserId('openclaw')).toBe('openclaw');
    expect(resolveEverosUserId('picoclaw')).toBe('picoclaw');
  });

  it('prioritizes EVEROS_BASE_URL over legacy URL env vars', () => {
    process.env.EVEROS_BASE_URL = 'http://everos-primary:8888/';
    process.env.EVEROS_URL = 'http://everos-secondary:8888';
    process.env.EVEROS_ENDPOINT = 'http://everos-tertiary:8888';
    expect(resolveDefaultEverosUrl()).toBe('http://everos-primary:8888');
  });

  it('tracks both EVEROS_BASE_URL and EVEROS_USER_ID in host readiness checks', () => {
    const report = inspectHostReadiness({ envMap: { EVEROS_BASE_URL: 'http://everos:8888', EVEROS_USER_ID: 'hermes' } });
    const trackedKeys = report.envSecrets.map((check) => check.key);
    expect(trackedKeys).toContain('EVEROS_BASE_URL');
    expect(trackedKeys).toContain('EVEROS_USER_ID');
    expect(report.envSecrets.find((c) => c.key === 'EVEROS_BASE_URL')?.present).toBe(true);
    expect(report.envSecrets.find((c) => c.key === 'EVEROS_USER_ID')?.present).toBe(true);
  });

  it('injects matching per-agent EVEROS_USER_ID and EVEROS_BASE_URL in POST /api/mcp/sync-everos', async () => {
    let persisted: Record<string, any> = { configs: {} };
    const app = express();
    app.use(express.json());
    app.use(
      createMcpRouter({
        loadPersistence: () => persisted,
        savePersistence: (next) => {
          persisted = next;
        },
        log: () => {},
      })
    );
    const { server, baseUrl } = await listen(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/api/mcp/sync-everos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.updatedAgents).toEqual(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']);

    for (const [agentId, expectedUserId] of Object.entries(EXPECTED_USER_IDS)) {
      const entry = persisted.configs[agentId].mcpServers.find((s: any) => s.id === 'mcp-everos');
      expect(entry.env.EVEROS_BASE_URL).toBe('http://everos:8888');
      expect(entry.env.EVEROS_USER_ID).toBe(expectedUserId);
      expect(entry.env.EVEROS_MCP_TRANSPORT).toBe('stdio');
    }
  });

  it('includes EVEROS_BASE_URL and EVEROS_USER_ID across backend & frontend native templates and openclaw schema', () => {
    const checks: Array<{ source: Record<string, { content: string }>; key: string; expectedUser: string }> = [
      { source: backendDefaults, key: 'hermes-agent', expectedUser: 'hermes' },
      { source: backendDefaults, key: 'openclaw', expectedUser: 'openclaw' },
      { source: backendDefaults, key: 'openclaw-v1', expectedUser: 'openclaw' },
      { source: backendDefaults, key: 'openclaw-v2', expectedUser: 'openclaw' },
      { source: backendDefaults, key: 'zeroclaw', expectedUser: 'zeroclaw' },
      { source: backendDefaults, key: 'picoclaw', expectedUser: 'picoclaw' },
      { source: frontendDefaults, key: 'hermes-agent', expectedUser: 'hermes' },
      { source: frontendDefaults, key: 'openclaw-v1', expectedUser: 'openclaw' },
      { source: frontendDefaults, key: 'zeroclaw', expectedUser: 'zeroclaw' },
      { source: frontendDefaults, key: 'picoclaw', expectedUser: 'picoclaw' },
    ];

    for (const { source, key, expectedUser } of checks) {
      const content = source[key]?.content || '';
      expect(content, `${key} should include EVEROS_BASE_URL`).toContain('EVEROS_BASE_URL');
      expect(content, `${key} should include http://everos:8888`).toContain('http://everos:8888');
      expect(content, `${key} should include EVEROS_USER_ID`).toContain('EVEROS_USER_ID');
      expect(content, `${key} should include ${expectedUser}`).toContain(expectedUser);
    }

    const openclawMcpEnv = (OPENCLAW_V2_CONFIG_DEFAULT as any).mcp?.servers?.everos?.env;
    expect(openclawMcpEnv).toMatchObject({
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'openclaw',
      EVEROS_MCP_TRANSPORT: 'stdio',
    });
  });

  it('keeps local bot .env files and root .env.* templates synced with EVEROS_BASE_URL and EVEROS_USER_ID', () => {
    const resolveRoot = (relPath: string) => path.resolve(process.cwd(), relPath);
    const botDirs: Array<[string, string]> = [
      ['hermes-agent', 'hermes'],
      ['zeroclaw', 'zeroclaw'],
      ['openclaw', 'openclaw'],
      ['picoclaw', 'picoclaw'],
    ];
    for (const [dir, expectedUserId] of botDirs) {
      const botEnvPath = resolveRoot(`data/bots-home/${dir}/.env`);
      expect(fs.existsSync(botEnvPath), `expected ${botEnvPath} to be initialized before tests`).toBe(true);
      const botEnv = fs.readFileSync(botEnvPath, 'utf8');
      expect(botEnv, `data/bots-home/${dir}/.env`).toContain('EVEROS_BASE_URL=http://everos:8888');
      expect(botEnv, `data/bots-home/${dir}/.env`).toContain(`EVEROS_USER_ID=${expectedUserId}`);

      const rootEnvPath = resolveRoot(`.env.${expectedUserId}`);
      if (fs.existsSync(rootEnvPath)) {
        const rootEnv = fs.readFileSync(rootEnvPath, 'utf8');
        expect(rootEnv, `.env.${expectedUserId}`).toContain('EVEROS_BASE_URL=http://everos:8888');
        expect(rootEnv, `.env.${expectedUserId}`).toContain(`EVEROS_USER_ID=${expectedUserId}`);
      }
    }

    const expectedConfigSnippets: Array<[string, string[]]> = [
      ['data/clawdock/config.yaml', ['EVEROS_USER_ID: "hermes"']],
      ['data/clawdock/openclaw.json', ['"EVEROS_USER_ID": "openclaw"']],
      ['data/clawdock/openclaw.v1.json', ['"EVEROS_USER_ID": "openclaw"']],
      ['data/clawdock/picoclaw.json', ['"EVEROS_USER_ID": "picoclaw"']],
      [
        'data/clawdock/zeroclaw.toml',
        ['EVEROS_BASE_URL = "http://everos:8888"', 'EVEROS_USER_ID = "zeroclaw"', 'transport = "stdio"'],
      ],
    ];
    for (const [relPath, snippets] of expectedConfigSnippets) {
      const fullPath = resolveRoot(relPath);
      if (!fs.existsSync(fullPath)) continue;
      const content = fs.readFileSync(fullPath, 'utf8');
      for (const snippet of snippets) {
        expect(content, relPath).toContain(snippet);
      }
    }
  });

  it('auto-initializes missing agent .env files (including hermes-agent/.env) with default EverOS vars without overwriting existing files', async () => {
    const os = await import('node:os');
    const { ensureDefaultAgentEnvFilesServer } = await import('../../server/agentRuntimeDefaults');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-env-init-'));
    try {
      const customOpenClawDir = path.join(tmpRoot, 'openclaw');
      fs.mkdirSync(customOpenClawDir, { recursive: true });
      const customOpenClawEnv = path.join(customOpenClawDir, '.env');
      fs.writeFileSync(customOpenClawEnv, 'EVEROS_BASE_URL=http://custom-everos:9999\nEVEROS_USER_ID=custom-oc\n', 'utf8');

      const created = ensureDefaultAgentEnvFilesServer({ homeRoot: tmpRoot, defaultUrl: 'http://everos:8888' });
      expect(created).toHaveLength(3);

      const hermesEnv = fs.readFileSync(path.join(tmpRoot, 'hermes-agent', '.env'), 'utf8');
      expect(hermesEnv).toContain('EVEROS_BASE_URL=http://everos:8888');
      expect(hermesEnv).toContain('EVEROS_USER_ID=hermes');

      const preservedOpenClaw = fs.readFileSync(customOpenClawEnv, 'utf8');
      expect(preservedOpenClaw).toContain('EVEROS_BASE_URL=http://custom-everos:9999');
      expect(preservedOpenClaw).toContain('EVEROS_USER_ID=custom-oc');

      const secondRun = ensureDefaultAgentEnvFilesServer({ homeRoot: tmpRoot, defaultUrl: 'http://everos:8888' });
      expect(secondRun).toHaveLength(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('runs scripts/init-bot-env.mjs idempotently to populate missing bot .env files without overwriting existing ones', async () => {
    const os = await import('node:os');
    const { ensureBotEnvFiles } = await import('../../scripts/init-bot-env.mjs');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-bot-env-script-'));
    try {
      const existingDir = path.join(tmpRoot, 'picoclaw');
      fs.mkdirSync(existingDir, { recursive: true });
      const existingEnv = path.join(existingDir, '.env');
      fs.writeFileSync(existingEnv, 'EVEROS_BASE_URL=http://custom-pico:9000\nEVEROS_USER_ID=custom-pico\n', 'utf8');

      const created = ensureBotEnvFiles({ homeRoot: tmpRoot, defaultUrl: 'http://everos:8888' });
      expect(created).toHaveLength(3);

      for (const [dir, userId] of [
        ['hermes-agent', 'hermes'],
        ['zeroclaw', 'zeroclaw'],
        ['openclaw', 'openclaw'],
      ]) {
        const content = fs.readFileSync(path.join(tmpRoot, dir, '.env'), 'utf8');
        expect(content).toContain('EVEROS_BASE_URL=http://everos:8888');
        expect(content).toContain(`EVEROS_USER_ID=${userId}`);
      }

      const preserved = fs.readFileSync(existingEnv, 'utf8');
      expect(preserved).toContain('EVEROS_BASE_URL=http://custom-pico:9000');
      expect(preserved).toContain('EVEROS_USER_ID=custom-pico');

      expect(ensureBotEnvFiles({ homeRoot: tmpRoot, defaultUrl: 'http://everos:8888' })).toHaveLength(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('wires Python bot .env initialization into Dockerfiles, CI, and defines _resolve_everos_user_id_py in routes_agents.py', () => {
    const pyInitPath = path.resolve(process.cwd(), 'python_backend/init_bot_env.py');
    expect(fs.existsSync(pyInitPath)).toBe(true);
    const pyInit = fs.readFileSync(pyInitPath, 'utf8');
    expect(pyInit).toContain('ensure_bot_env_files');
    expect(pyInit).toContain('O_EXCL');

    const rootDockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
    expect(rootDockerfile).toContain('python init_bot_env.py --best-effort');

    const pyDockerfile = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/Dockerfile'), 'utf8');
    expect(pyDockerfile).toContain('python init_bot_env.py --best-effort');

    const ciYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(ciYml).toContain('python python_backend/init_bot_env.py');

    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    expect(pkg.scripts.predev).toBe('node scripts/init-bot-env.mjs');
    expect(pkg.scripts.prestart).toBe('node scripts/init-bot-env.mjs');
    expect(pkg.scripts.pretest).toBe('node scripts/init-bot-env.mjs');

    const routesAgentsPy = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/routes_agents.py'), 'utf8');
    expect(routesAgentsPy).toContain('def _resolve_everos_user_id_py(');
  });

  it('injects and preserves EVEROS_BASE_URL, EVEROS_USER_ID, and MCP servers in Hermes YAML generators', () => {
    const generated = generateHermesYaml({
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos-custom:8888' },
      customEnv: { HERMES_LOG_LEVEL: 'DEBUG' },
    });
    const parsed = YAML.load(generated) as Record<string, any>;
    expect(parsed.env.EVEROS_BASE_URL).toBe('http://everos-custom:8888');
    expect(parsed.env.EVEROS_USER_ID).toBe('hermes');
    expect(parsed.env.EVEROS_MCP_TRANSPORT).toBe('stdio');
    expect(parsed.mcp_servers.everos).toMatchObject({
      enabled: true,
      transport: 'stdio',
      command: 'everos-mcp',
      env: {
        EVEROS_BASE_URL: 'http://everos-custom:8888',
        EVEROS_USER_ID: 'hermes',
        EVEROS_MCP_TRANSPORT: 'stdio',
      },
    });

    const existingWithHttpAndCustom = `mcp_servers:
  custom_tools:
    enabled: true
    transport: stdio
    command: npx
    args: ["-y", "custom-mcp"]
  everos:
    enabled: true
    transport: http
    url: http://everos-mcp:8765/mcp
    headers:
      Authorization: "Bearer keep-token"
`;
    const regenerated = generateHermesYaml(
      { storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos-next:8888' } },
      existingWithHttpAndCustom
    );
    const reparsed = YAML.load(regenerated) as Record<string, any>;
    expect(reparsed.mcp_servers.custom_tools.command).toBe('npx');
    expect(reparsed.mcp_servers.everos.transport).toBe('http');
    expect(reparsed.mcp_servers.everos.url).toBe('http://everos-mcp:8765/mcp');
    expect(reparsed.mcp_servers.everos.headers.Authorization).toBe('Bearer keep-token');
    expect(reparsed.mcp_servers.everos.env.EVEROS_BASE_URL).toBe('http://everos-next:8888');
    expect(reparsed.mcp_servers.everos.env.EVEROS_USER_ID).toBe('hermes');

    const { generateHermesYaml: generateHermesServerYaml } = createConfigGenerators({
      resolveDefaultEverosUrl: () => 'http://everos:8888',
      generateZeroClawV4Toml: generateZeroClawToml,
      sanitizePicoClawNativeObjectServer: (cfg) => ({ sanitized: cfg }),
      resolveAgentDiscordBotToken: () => ({ token: 'env:HERMES_DISCORD_TOKEN' }),
    });
    const serverYaml = generateHermesServerYaml(
      { storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos:8888' } },
      ''
    );
    const serverParsed = YAML.load(serverYaml) as Record<string, any>;
    expect(serverParsed.env.EVEROS_BASE_URL).toBe('http://everos:8888');
    expect(serverParsed.env.EVEROS_USER_ID).toBe('hermes');
    expect(serverParsed.mcp_servers.everos.env.EVEROS_USER_ID).toBe('hermes');
  });

  it('injects and updates ZeroClaw v4 [[mcp.servers]] everos env without disturbing sibling MCP entries', () => {
    const freshToml = generateZeroClawToml({
      model: { provider: 'deepseek', model: 'deepseek-r1' },
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos:8888' },
    });
    const parsedFresh = TOML.parse(freshToml) as any;
    const freshEveros = parsedFresh.mcp.servers.find((s: any) => s.name === 'everos');
    expect(freshEveros).toBeDefined();
    expect(freshEveros.transport).toBe('stdio');
    expect(freshEveros.command).toBe('everos-mcp');
    expect(freshEveros.env).toEqual({
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'zeroclaw',
      EVEROS_MCP_TRANSPORT: 'stdio',
    });

    const withSibling = `${freshToml}
[[mcp.servers]]
name = "filesystem"
transport = "stdio"
command = "fs-mcp"
args = ["/workspace"]
`;
    const mergedToml = mergeZeroClawTomlConfig(withSibling, {
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos-edge:8888' },
    });
    const parsedMerged = TOML.parse(mergedToml) as any;
    const mergedEveros = parsedMerged.mcp.servers.find((s: any) => s.name === 'everos');
    const mergedSibling = parsedMerged.mcp.servers.find((s: any) => s.name === 'filesystem');
    expect(mergedEveros.env.EVEROS_BASE_URL).toBe('http://everos-edge:8888');
    expect(mergedEveros.env.EVEROS_USER_ID).toBe('zeroclaw');
    expect(mergedSibling.command).toBe('fs-mcp');
  });

  it('injects EVEROS_BASE_URL, EVEROS_USER_ID, and mcp.servers.everos in OpenClaw frontend & server sanitizers', () => {
    const sanitizedClient = sanitizeOpenClawNativeObject({
      model: { provider: 'ollama', model: 'bonsai-2:9b-65k' },
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos-gw:8888' },
    });
    expect(sanitizedClient.env.vars.EVEROS_BASE_URL).toBe('http://everos-gw:8888');
    expect(sanitizedClient.env.vars.EVEROS_USER_ID).toBe('openclaw');
    expect(sanitizedClient.mcp.servers.everos.env.EVEROS_BASE_URL).toBe('http://everos-gw:8888');
    expect(sanitizedClient.mcp.servers.everos.env.EVEROS_USER_ID).toBe('openclaw');

    const generated = JSON.parse(generateOpenClawJson({}));
    expect(generated.env.vars.EVEROS_BASE_URL).toBe('http://everos:8888');
    expect(generated.env.vars.EVEROS_USER_ID).toBe('openclaw');
    expect(generated.mcp.servers.everos.env.EVEROS_USER_ID).toBe('openclaw');

    const { sanitizeOpenClawNativeObjectServer } = createOpenClawSyncHelpers({
      DEFAULT_NATIVE_FILES: backendDefaults,
      getAgentStates: () => ({}),
      AGENT_CONTAINER_MAPPING: {},
      hasDockerControlChannel: () => false,
      getDockerExecEnv: () => process.env,
      resolveOpenClawRuntimeObjServer: (o) => o,
    });
    const sanitizedServer = sanitizeOpenClawNativeObjectServer({
      model: { provider: 'ollama', model: 'bonsai-2:9b-65k' },
      storage: { memoryBackend: 'everos', vectorDbUrl: 'http://everos-srv:8888' },
    });
    expect(sanitizedServer.env.vars.EVEROS_BASE_URL).toBe('http://everos-srv:8888');
    expect(sanitizedServer.env.vars.EVEROS_USER_ID).toBe('openclaw');
    expect(sanitizedServer.mcp.servers.everos.env.EVEROS_BASE_URL).toBe('http://everos-srv:8888');
    expect(sanitizedServer.mcp.servers.everos.env.EVEROS_USER_ID).toBe('openclaw');
  });
});

describe('Dockerfile optimizations, pkg-config resolution, and node-gyp prevention', () => {
  it('prevents node-gyp/devDependency native builds and isolates Python pkg-config builds in root Dockerfile', () => {
    const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('# syntax=docker/dockerfile:1');
    expect(dockerfile).toContain('--mount=type=cache,target=/root/.npm');
    expect(dockerfile).toContain('--mount=type=cache,target=/root/.cache/pip');
    expect(dockerfile).toContain('npm_config_ignore_scripts=true');
    expect(dockerfile).toContain('npm_config_build_from_source=false');
    expect(dockerfile).toContain('npm ci --omit=dev --include=optional --legacy-peer-deps --ignore-scripts');
    expect(dockerfile).toContain('npm install --omit=dev --include=optional --legacy-peer-deps --ignore-scripts');
    expect(dockerfile).toContain('AS python-builder');
    expect(dockerfile).toContain('PKG_CONFIG_PATH');
    expect(dockerfile).toContain('pkg-config');
    expect(dockerfile).toContain('python3-dev');
    expect(dockerfile).toContain('libffi-dev');
    expect(dockerfile).toContain('libssl-dev');
    expect(dockerfile).toContain('--prefer-binary');
    expect(dockerfile).toContain('COPY --from=python-builder /opt/venv /opt/venv');
    expect(dockerfile).toContain('/opt/venv/bin/python -c "import fastapi');
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    expect(dockerfile).toContain(`LABEL version="${pkg.version}"`);
    expect(dockerfile).toContain('ARG APP_VERSION=dev');
  });

  it('resolves pkg-config/Python headers cleanly in Dockerfile.evermind, Dockerfile.everos-mcp, and python_backend/Dockerfile', () => {
    const evermind = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile.evermind'), 'utf8');
    expect(evermind).toContain('# syntax=docker/dockerfile:1');
    expect(evermind).toContain('--mount=type=cache,target=/root/.cache/pip');
    expect(evermind).toContain('PKG_CONFIG_PATH');
    expect(evermind).toContain('pkg-config');
    expect(evermind).toContain('python3-dev');
    expect(evermind).toContain('--prefer-binary');
    expect(evermind).toContain('/opt/everos/bin/python -c "import ssl, ctypes, sqlite3"');

    const everosMcp = fs.readFileSync(path.resolve(process.cwd(), 'docker/Dockerfile.everos-mcp'), 'utf8');
    expect(everosMcp).toContain('# syntax=docker/dockerfile:1');
    expect(everosMcp).toContain('--mount=type=cache,target=/root/.cache/uv');
    expect(everosMcp).toContain('PKG_CONFIG_PATH');
    expect(everosMcp).toContain('pkg-config');
    expect(everosMcp).toContain('python3-dev');
    expect(everosMcp).toContain('test -x /usr/local/bin/everos-mcp');
    expect(everosMcp).toContain('apt-get purge -y --auto-remove');

    const pyBackend = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/Dockerfile'), 'utf8');
    expect(pyBackend).toContain('# syntax=docker/dockerfile:1');
    expect(pyBackend).toContain('AS python-builder');
    expect(pyBackend).toContain('--mount=type=cache,target=/root/.cache/pip');
    expect(pyBackend).toContain('pkg-config');
    expect(pyBackend).toContain('python3-dev');
    expect(pyBackend).toContain('/opt/venv/bin/python -c "import fastapi');
  });

  it('injects EVEROS_USER_ID, caches uv/pkg-config builds, and verifies everos-mcp post-purge across all 4 agent Dockerfiles', () => {
    const bots = ['hermes', 'zeroclaw', 'openclaw', 'picoclaw'] as const;
    for (const bot of bots) {
      const dockerfile = fs.readFileSync(path.resolve(process.cwd(), `docker/Dockerfile.${bot}`), 'utf8');
      expect(dockerfile).toContain('# syntax=docker/dockerfile:1');
      expect(dockerfile).toContain('--mount=type=cache,target=/root/.cache/uv');
      expect(dockerfile).toContain('PKG_CONFIG_PATH');
      expect(dockerfile).toContain('EVEROS_BASE_URL=http://everos:8888');
      expect(dockerfile).toContain(`EVEROS_USER_ID=${bot}`);
      expect(dockerfile).toContain('EVEROS_MCP_TRANSPORT=stdio');
      expect(dockerfile).toContain('pkgconfig');
      expect(dockerfile).toContain('pkg-config');
      expect(dockerfile).toContain('python3-dev');
      expect(dockerfile).toContain('UV_LINK_MODE=copy');
      expect(dockerfile).toContain('test -x /usr/local/bin/everos-mcp');
      expect(dockerfile).toContain('/opt/everos-mcp/.venv/bin/python -c "import ssl, ctypes, socket"');
      expect(dockerfile).toContain('apk del .everos-build-deps');
      expect(dockerfile).toContain('apt-get purge -y --auto-remove');
    }

    const openclawDockerfile = fs.readFileSync(path.resolve(process.cwd(), 'docker/Dockerfile.openclaw'), 'utf8');
    expect(openclawDockerfile).toContain('npm_config_ignore_scripts=true');
    expect(openclawDockerfile).toContain('npm_config_build_from_source=false');
  });

  it('keeps package-lock.json, docker-compose.yml, Dockerfile, and CI workflows in sync without waiting-task deadlocks', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8'));
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.['']?.version).toBe(pkg.version);

    const compose = YAML.load(
      fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8')
    ) as Record<string, any>;
    const expectedImages: Record<string, string> = {
      'clawdock-orchestrator': 'ghcr.io/silverraindog/clawdock-agent-orchestrator',
      everos: 'ghcr.io/silverraindog/everos',
      'everos-mcp': 'ghcr.io/silverraindog/everos-mcp',
      hermes: 'ghcr.io/silverraindog/clawdock-hermes-agent',
      zeroclaw: 'ghcr.io/silverraindog/clawdock-zeroclaw',
      openclaw: 'ghcr.io/silverraindog/clawdock-openclaw',
      'picoclaw-launcher': 'ghcr.io/silverraindog/clawdock-picoclaw',
    };
    for (const [serviceName, imageRepo] of Object.entries(expectedImages)) {
      expect(compose.services[serviceName].image).toBe(`${imageRepo}:${pkg.version}`);
    }

    const ci = YAML.load(
      fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8')
    ) as Record<string, any>;

    for (const [jobName, job] of Object.entries(ci.jobs as Record<string, any>)) {
      expect(typeof job['timeout-minutes'], `ci.yml job ${jobName} timeout-minutes`).toBe('number');
    }
    expect(ci.jobs['sync-metadata']).toBeDefined();
    expect(typeof ci.jobs['sync-metadata']['timeout-minutes']).toBe('number');
    expect(fs.existsSync(path.resolve(process.cwd(), '.github/workflows/sync-files.yml'))).toBe(false);
    expect(String(ci.concurrency['cancel-in-progress'])).toContain("github.event_name == 'pull_request'");
    expect(String(ci.jobs['docker-pr-build'].if)).toContain('automation/release-version-');
    expect(String(ci.jobs['docker-pr-build'].if)).toContain('automation/sync-files-');
    expect(String(ci.jobs['release-guard'].steps[1].run)).toContain('update release metadata to ');
  });

  it('keeps package.json and package-lock.json dependency maps synced and .env.example free of live secrets', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8'));
    const rootLock = lock.packages?.[''] || {};

    expect(rootLock.dependencies || {}).toEqual(pkg.dependencies || {});
    expect(rootLock.devDependencies || {}).toEqual(pkg.devDependencies || {});

    const envExamplePath = path.resolve(process.cwd(), '.env.example');
    if (fs.existsSync(envExamplePath)) {
      const content = fs.readFileSync(envExamplePath, 'utf8');
      expect(content).not.toMatch(/=\s*sk-[A-Za-z0-9_-]{16,}/);
      expect(content).not.toMatch(/=\s*ghp_[A-Za-z0-9]{20,}/);
      expect(content).not.toMatch(/=\s*github_pat_[A-Za-z0-9_]{20,}/);
      expect(content).not.toMatch(/=\s*evk_[A-Za-z0-9_-]{16,}/);
      expect(content).not.toMatch(/=\s*AIza[0-9A-Za-z_-]{20,}/);
    }
  });
});

