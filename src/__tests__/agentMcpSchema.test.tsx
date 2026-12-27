import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfigTab } from '../components/ConfigTab';
import { ConfigMcpServersSubTab } from '../components/config/ConfigMcpServersSubTab';
import { DEFAULT_CONFIGS } from '../data/defaults';
import { generateHermesYaml } from '../utils/configParser';
import { parse as parseYaml } from 'yaml';
import {
  deleteAgentMcpServer,
  deleteJsonMcpServer,
  deriveMcpAuthDraft,
  detectMcpSchemaSupport,
  getAgentMcpSchemaSpec,
  parseAgentMcpFromNative,
  resolveMcpAuthInput,
  updateOpenClawMcpSettingsInJson,
  updatePicoClawMcpEnabledInJson,
  upsertAgentMcpServer,
  upsertJsonMcpServer,
} from '../utils/agentMcpSchema';

function readRootJson(fileName: string): Record<string, any> {
  const fullPath = path.resolve(process.cwd(), fileName);
  return JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
}

describe('schema-dependent MCP configuration', () => {
  it('matches actual schema files on disk for all 4 agents and omits when MCP is removed', () => {
    const hermesSchema = readRootJson('hermes-schema.json');
    const openclawSchema = readRootJson('openclaw-schema.json');
    const picoclawSchema = readRootJson('picoclaw-schema.json');
    const zeroclawSchema = readRootJson('zeroclaw-schema.json');

    expect(detectMcpSchemaSupport('hermes-agent', hermesSchema)).toEqual(
      getAgentMcpSchemaSpec('hermes-agent')
    );
    // Also matches a raw cli-config.yaml.example shape
    expect(detectMcpSchemaSupport('hermes-agent', { mcp_servers: {} })).toEqual(
      getAgentMcpSchemaSpec('hermes-agent')
    );
    expect(detectMcpSchemaSupport('openclaw', openclawSchema)).toEqual(
      getAgentMcpSchemaSpec('openclaw')
    );
    expect(detectMcpSchemaSupport('picoclaw', picoclawSchema)).toEqual(
      getAgentMcpSchemaSpec('picoclaw')
    );
    expect(detectMcpSchemaSupport('zeroclaw', zeroclawSchema)).toEqual(
      getAgentMcpSchemaSpec('zeroclaw')
    );

    // Stripping MCP from a schema disables support
    const hermesWithoutMcp = {
      ...hermesSchema,
      properties: { ...hermesSchema.properties },
    };
    delete hermesWithoutMcp.properties.mcp_servers;
    expect(detectMcpSchemaSupport('hermes-agent', hermesWithoutMcp)).toBeNull();

    const openclawWithoutMcp = {
      ...openclawSchema,
      properties: { ...openclawSchema.properties },
    };
    delete openclawWithoutMcp.properties.mcp;
    expect(detectMcpSchemaSupport('openclaw', openclawWithoutMcp)).toBeNull();

    const picoclawWithoutMcp = {
      ...picoclawSchema,
      tools: { ...picoclawSchema.tools },
    };
    delete picoclawWithoutMcp.tools.mcp;
    expect(detectMcpSchemaSupport('picoclaw', picoclawWithoutMcp)).toBeNull();

    const zeroclawWithoutMcp = {
      ...zeroclawSchema,
      properties: { ...zeroclawSchema.properties },
    };
    delete zeroclawWithoutMcp.properties.mcp;
    expect(detectMcpSchemaSupport('zeroclaw', zeroclawWithoutMcp)).toBeNull();
  });

  it('round-trips Hermes YAML mcp_servers preserving comments, unrelated sections, and secrets', () => {
    const spec = getAgentMcpSchemaSpec('hermes-agent')!;
    const initialYaml = `# Hermes main configuration
model:
  default: gemma4-soul:latest
mcp_servers:
  github:
    command: npx
    args:
      - "-y"
      - "@modelcontextprotocol/server-github"
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_hermes_secret"
    tools:
      include:
        - list_issues
    sampling:
      max_tool_rounds: 3
  notion:
    url: https://mcp.notion.com/mcp
    headers:
      Authorization: "Bearer notion_hermes_secret"
    auth: oauth
    connect_timeout: 45
    timeout: 180
`;

    const updatedYaml = upsertAgentMcpServer(
      spec,
      initialYaml,
      {
        name: 'notion',
        enabled: true,
        transport: 'http',
        url: 'https://mcp.notion.com/v2/mcp',
        args: [],
        auth: 'oauth',
        connectTimeoutSecs: 30,
        timeoutSecs: 240,
        toolsInclude: ['search', 'fetch'],
        toolsExclude: ['delete_page'],
      },
      'notion'
    );

    const addedYaml = upsertAgentMcpServer(spec, updatedYaml, {
      name: 'time',
      enabled: true,
      transport: 'stdio',
      command: 'uvx',
      args: ['mcp-server-time'],
    });

    expect(addedYaml).toContain('# Hermes main configuration');
    const parsedDoc = parseYaml(addedYaml) as Record<string, any>;
    expect(parsedDoc.model.default).toBe('gemma4-soul:latest');
    expect(parsedDoc.mcp_servers.github.env.GITHUB_PERSONAL_ACCESS_TOKEN).toBe('ghp_hermes_secret');
    expect(parsedDoc.mcp_servers.github.sampling.max_tool_rounds).toBe(3);
    expect(parsedDoc.mcp_servers.notion.headers.Authorization).toBe('Bearer notion_hermes_secret');
    expect(parsedDoc.mcp_servers.notion.url).toBe('https://mcp.notion.com/v2/mcp');
    expect(parsedDoc.mcp_servers.notion.connect_timeout).toBe(30);
    expect(parsedDoc.mcp_servers.notion.timeout).toBe(240);
    expect(parsedDoc.mcp_servers.notion.tools).toEqual({
      include: ['search', 'fetch'],
      exclude: ['delete_page'],
    });
    expect(parsedDoc.mcp_servers.time).toEqual({
      transport: 'stdio',
      enabled: true,
      command: 'uvx',
      args: ['mcp-server-time'],
    });

    const parsedState = parseAgentMcpFromNative(spec, addedYaml);
    expect(parsedState.parseError).toBeUndefined();
    const notion = parsedState.servers.find((s) => s.name === 'notion');
    expect(notion?.hasSecretHeaders).toBe(true);
    expect(notion?.auth).toBe('oauth');
    expect(notion?.toolsInclude).toEqual(['search', 'fetch']);
    expect(notion?.toolsExclude).toEqual(['delete_page']);

    const html = renderToStaticMarkup(
      <ConfigMcpServersSubTab
        agentId="hermes-agent"
        spec={spec}
        nativeContent={addedYaml}
        fileName="config.yaml"
        onUpdateNativeContent={vi.fn()}
      />
    );
    expect(html).toContain('Add Server');
    expect(html).toContain('/reload-mcp');
    expect(html).toContain('auth oauth');
    expect(html).toContain('headers configured (values hidden)');
    expect(html).toContain('env configured (values hidden)');
    expect(html).not.toContain('ghp_hermes_secret');
    expect(html).not.toContain('notion_hermes_secret');

    const afterDelete = deleteAgentMcpServer(spec, addedYaml, 'time');
    const docAfterDelete = parseYaml(afterDelete) as Record<string, any>;
    expect(docAfterDelete.mcp_servers.time).toBeUndefined();
    expect(docAfterDelete.mcp_servers.notion).toBeDefined();
  });

  it('adds Hermes MCP servers when mcp_servers is empty, null, or comment-only and preserves them in generateHermesYaml', () => {
    const spec = getAgentMcpSchemaSpec('hermes-agent')!;
    const samples = [
      'model:\n  provider: ollama\nmcp_servers:\n',
      'model:\n  provider: ollama\nmcp_servers: null\n',
      'model:\n  provider: ollama\nmcp_servers:\n  # commented example\n',
    ];

    for (const sample of samples) {
      const updated = upsertAgentMcpServer(spec, sample, {
        name: 'everos',
        enabled: true,
        transport: 'http',
        url: 'http://everos-mcp:8765/mcp',
        args: [],
      });
      const parsed = parseAgentMcpFromNative(spec, updated);
      expect(parsed.parseError).toBeUndefined();
      expect(parsed.servers).toHaveLength(1);
      expect(parsed.servers[0]).toMatchObject({
        name: 'everos',
        transport: 'http',
        url: 'http://everos-mcp:8765/mcp',
        enabled: true,
      });

      const regenerated = generateHermesYaml(DEFAULT_CONFIGS['hermes-agent'], updated);
      const regenParsed = parseAgentMcpFromNative(spec, regenerated);
      expect(regenParsed.parseError).toBeUndefined();
      expect(regenParsed.servers).toHaveLength(1);
      expect(regenParsed.servers[0].name).toBe('everos');
    }

    // Deleting against null mcp_servers is a safe no-op
    expect(deleteAgentMcpServer(spec, 'mcp_servers: null\n', 'everos')).toBe('mcp_servers: null\n');
  });

  it('merges write-only headers.Authorization without exposing or clobbering existing headers', () => {
    const hermesSpec = getAgentMcpSchemaSpec('hermes-agent')!;
    const hermesYaml = `mcp_servers:\n  api:\n    transport: http\n    url: https://mcp.example.com/mcp\n    headers:\n      X-Custom: keep-me\n      Authorization: "Bearer original_secret"\n`;
    const parsedInitial = parseAgentMcpFromNative(hermesSpec, hermesYaml);
    expect(parsedInitial.servers[0].hasAuthHeader).toBe(true);
    expect(parsedInitial.servers[0].authorizationHeader).toBeUndefined();

    // Leaving authorizationHeader blank preserves existing headers.Authorization and X-Custom
    const kept = upsertAgentMcpServer(
      hermesSpec,
      hermesYaml,
      { name: 'api', enabled: true, transport: 'http', url: 'https://mcp.example.com/v2/mcp', args: [] },
      'api'
    );
    expect((parseYaml(kept) as Record<string, any>).mcp_servers.api.headers).toEqual({
      'X-Custom': 'keep-me',
      Authorization: 'Bearer original_secret',
    });

    // Providing authorizationHeader updates only Authorization while preserving X-Custom
    const updated = upsertAgentMcpServer(
      hermesSpec,
      kept,
      {
        name: 'api',
        enabled: true,
        transport: 'http',
        url: 'https://mcp.example.com/v2/mcp',
        authorizationHeader: 'Bearer ${MCP_API_TOKEN}',
        args: [],
      },
      'api'
    );
    expect((parseYaml(updated) as Record<string, any>).mcp_servers.api.headers).toEqual({
      'X-Custom': 'keep-me',
      Authorization: 'Bearer ${MCP_API_TOKEN}',
    });

    // JSON agent path (OpenClaw) merges headers.Authorization cleanly too
    const openclawSpec = getAgentMcpSchemaSpec('openclaw')!;
    const ocAdded = upsertJsonMcpServer(openclawSpec, '{}', {
      name: 'remote',
      enabled: true,
      transport: 'streamable-http',
      url: 'https://mcp.example.com/oc',
      authorizationHeader: 'Bearer ${OC_MCP_TOKEN}',
      args: [],
    });
    expect(JSON.parse(ocAdded).mcp.servers.remote.headers).toEqual({
      Authorization: 'Bearer ${OC_MCP_TOKEN}',
    });
    expect(parseAgentMcpFromNative(openclawSpec, ocAdded).servers[0].hasAuthHeader).toBe(true);
    expect(parseAgentMcpFromNative(openclawSpec, ocAdded).servers[0].authorizationHeader).toBeUndefined();
  });

  it('resolves Auth Mode dropdown values for OAuth, Bearer env var, Bearer token, and custom headers', () => {
    const emptyBase = {
      authMode: 'none' as const,
      bearerSource: 'env' as const,
      bearerEnvVar: '',
      bearerToken: '',
      authorizationHeader: '',
      customAuth: '',
    };

    expect(resolveMcpAuthInput(emptyBase, { supportsAuthMode: true })).toEqual({});
    expect(
      resolveMcpAuthInput({ ...emptyBase, authMode: 'oauth' }, { supportsAuthMode: true })
    ).toEqual({ auth: 'oauth' });
    expect(
      resolveMcpAuthInput({ ...emptyBase, authMode: 'oauth' }, { supportsAuthMode: false })
    ).toEqual({});

    // Bearer via env var (raw name or wrapped ${VAR})
    const fromEnv = resolveMcpAuthInput(
      { ...emptyBase, authMode: 'bearer', bearerSource: 'env', bearerEnvVar: 'EVEROS_API_KEY' },
      { supportsAuthMode: true }
    );
    expect(fromEnv).toEqual({ authorizationHeader: 'Bearer ${EVEROS_API_KEY}' });
    expect(
      resolveMcpAuthInput(
        { ...emptyBase, authMode: 'bearer', bearerSource: 'env', bearerEnvVar: '${EVEROS_API_KEY}' },
        { supportsAuthMode: true }
      )
    ).toEqual({ authorizationHeader: 'Bearer ${EVEROS_API_KEY}' });
    expect(
      resolveMcpAuthInput(
        { ...emptyBase, authMode: 'bearer', bearerSource: 'env', bearerEnvVar: 'bad-name!' },
        { supportsAuthMode: true }
      ).error
    ).toMatch(/Environment variable name/i);

    // Bearer via direct token auto-prefixes Bearer once
    expect(
      resolveMcpAuthInput(
        { ...emptyBase, authMode: 'bearer', bearerSource: 'token', bearerToken: 'tok_abc123' },
        { supportsAuthMode: true }
      )
    ).toEqual({ authorizationHeader: 'Bearer tok_abc123' });
    expect(
      resolveMcpAuthInput(
        { ...emptyBase, authMode: 'bearer', bearerSource: 'token', bearerToken: 'Bearer tok_abc123' },
        { supportsAuthMode: true }
      )
    ).toEqual({ authorizationHeader: 'Bearer tok_abc123' });

    // Derive draft back from existing entries without disclosing hidden saved headers
    expect(
      deriveMcpAuthDraft({ hasAuthHeader: true }, { supportsAuthMode: true })
    ).toMatchObject({ authMode: 'bearer', bearerSource: 'env', bearerEnvVar: '', bearerToken: '' });
    expect(
      deriveMcpAuthDraft({ authorizationHeader: 'Bearer ${EVEROS_API_KEY}' }, { supportsAuthMode: false })
    ).toMatchObject({ authMode: 'bearer', bearerSource: 'env', bearerEnvVar: 'EVEROS_API_KEY' });
    expect(
      deriveMcpAuthDraft({ auth: 'oauth' }, { supportsAuthMode: true })
    ).toMatchObject({ authMode: 'oauth' });
    expect(
      deriveMcpAuthDraft({ authorizationHeader: 'Basic abc123' }, { supportsAuthMode: false })
    ).toMatchObject({ authMode: 'header', authorizationHeader: 'Basic abc123' });

    // Hermes YAML writes headers.Authorization: "Bearer ${EVEROS_API_KEY}" with no auth: bearer key
    const hermesSpec = getAgentMcpSchemaSpec('hermes-agent')!;
    const yamlOut = upsertAgentMcpServer(hermesSpec, '', {
      name: 'everos',
      enabled: true,
      transport: 'http',
      url: 'http://everos-mcp:8765/mcp',
      args: [],
      auth: fromEnv.auth,
      authorizationHeader: fromEnv.authorizationHeader,
    });
    const parsedOut = parseYaml(yamlOut) as Record<string, any>;
    expect(parsedOut.mcp_servers.everos.auth).toBeUndefined();
    expect(parsedOut.mcp_servers.everos.headers).toEqual({
      Authorization: 'Bearer ${EVEROS_API_KEY}',
    });
  });

  it('round-trips OpenClaw mcp settings and servers while preserving secrets and schema strictness', () => {
    const spec = getAgentMcpSchemaSpec('openclaw')!;
    const initial = JSON.stringify({
      models: { default: 'test-model' },
      mcp: {
        servers: {
          github: {
            transport: 'streamable-http',
            url: 'https://mcp.example.com/github',
            headers: { Authorization: 'Bearer super-secret-token' },
            env: { GITHUB_TOKEN: 'ghp_secret_value' },
            toolFilter: { allow: ['list_issues'] },
          },
        },
      },
    });

    const withSettings = updateOpenClawMcpSettingsInJson(initial, {
      sessionIdleTtlMs: 300000,
      appsEnabled: true,
      appsSandboxOrigin: 'https://sandbox.example.local',
      appsSandboxPort: 4173,
    });

    const updated = upsertJsonMcpServer(
      spec,
      withSettings,
      {
        name: 'github',
        enabled: true,
        transport: 'streamable-http',
        url: 'https://mcp.example.com/github-v2',
        args: [],
        connectionTimeoutMs: 5000,
        requestTimeoutMs: 15000,
        sslVerify: true,
        supportsParallelToolCalls: false,
      },
      'github'
    );

    const added = upsertJsonMcpServer(spec, updated, {
      name: 'filesystem',
      enabled: true,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/data'],
      cwd: '/workspace',
    });

    const root = JSON.parse(added);
    // OpenClaw mcp schema has additionalProperties: false
    expect(Object.keys(root.mcp).sort()).toEqual(['apps', 'servers', 'sessionIdleTtlMs']);
    expect(root.models).toEqual({ default: 'test-model' });
    expect(root.mcp.apps).toEqual({
      enabled: true,
      sandboxOrigin: 'https://sandbox.example.local',
      sandboxPort: 4173,
    });
    expect(root.mcp.servers.github.headers).toEqual({ Authorization: 'Bearer super-secret-token' });
    expect(root.mcp.servers.github.env).toEqual({ GITHUB_TOKEN: 'ghp_secret_value' });
    expect(root.mcp.servers.github.toolFilter).toEqual({ allow: ['list_issues'] });
    expect(root.mcp.servers.github.url).toBe('https://mcp.example.com/github-v2');
    expect(root.mcp.servers.filesystem.command).toBe('npx');
    expect(root.mcp.servers.filesystem.cwd).toBe('/workspace');

    const parsed = parseAgentMcpFromNative(spec, added);
    expect(parsed.servers.find((s) => s.name === 'github')?.hasSecretHeaders).toBe(true);
    expect(parsed.servers.find((s) => s.name === 'github')?.hasSecretEnv).toBe(true);

    const afterDelete = deleteJsonMcpServer(spec, added, 'filesystem');
    expect(JSON.parse(afterDelete).mcp.servers.filesystem).toBeUndefined();
    expect(JSON.parse(afterDelete).mcp.servers.github).toBeDefined();
  });

  it('round-trips PicoClaw tools.mcp while preserving unrelated tools and secrets', () => {
    const spec = getAgentMcpSchemaSpec('picoclaw')!;
    const initial = JSON.stringify({
      tools: {
        web: { enabled: true },
        mcp: {
          enabled: false,
          servers: {
            search: {
              transport: 'http',
              url: 'http://localhost:9000/mcp',
              headers: { 'X-Api-Key': 'pico-secret-key' },
            },
          },
        },
      },
    });

    const toggled = updatePicoClawMcpEnabledInJson(initial, true);
    const updated = upsertJsonMcpServer(
      spec,
      toggled,
      {
        name: 'search',
        transport: 'http',
        url: 'http://localhost:9001/mcp',
        args: [],
      },
      'search'
    );

    const root = JSON.parse(updated);
    expect(root.tools.web).toEqual({ enabled: true });
    expect(root.tools.mcp.enabled).toBe(true);
    expect(root.tools.mcp.servers.search.url).toBe('http://localhost:9001/mcp');
    expect(root.tools.mcp.servers.search.headers).toEqual({ 'X-Api-Key': 'pico-secret-key' });

    const deleted = deleteJsonMcpServer(spec, updated, 'search');
    expect(JSON.parse(deleted).tools.mcp.servers).toEqual({});
    expect(JSON.parse(deleted).tools.mcp.enabled).toBe(true);
  });

  it('parses ZeroClaw TOML [mcp], [[mcp.servers]], and legacy [mcp_servers.*] without exposing secret values', () => {
    const spec = getAgentMcpSchemaSpec('zeroclaw')!;
    const toml = `
[mcp]
enabled = true
deferred_loading = true

[[mcp.servers]]
name = "docs"
transport = "http"
url = "http://localhost:8080/mcp"
tool_timeout_secs = 45
headers = { Authorization = "Bearer zc-secret-header" }

[mcp_servers.localfs]
transport = "stdio"
command = "npx"
args = ["-y", "fs-server"]
env = { FS_TOKEN = "zc-secret-env" }
`;

    const parsed = parseAgentMcpFromNative(spec, toml);
    expect(parsed.parseError).toBeUndefined();
    expect(parsed.enabled).toBe(true);
    expect(parsed.deferredLoading).toBe(true);
    expect(parsed.servers).toHaveLength(2);
    expect(parsed.servers[0]).toMatchObject({
      name: 'docs',
      transport: 'http',
      toolTimeoutSecs: 45,
      hasSecretHeaders: true,
      source: 'mcp.servers',
    });
    expect(parsed.servers[1]).toMatchObject({
      name: 'localfs',
      transport: 'stdio',
      hasSecretEnv: true,
      source: 'mcp_servers.localfs',
    });

    const html = renderToStaticMarkup(
      <ConfigMcpServersSubTab
        agentId="zeroclaw"
        spec={spec}
        nativeContent={toml}
        fileName="config.toml"
        onUpdateNativeContent={vi.fn()}
        onOpenZeroClawSafeForm={vi.fn()}
        onOpenNativeTab={vi.fn()}
      />
    );
    expect(html).toContain('Edit [mcp] in Runtime Profile');
    expect(html).toContain('Preview &amp; Edit in Native');
    expect(html).toContain('headers configured (values hidden)');
    expect(html).toContain('env configured (values hidden)');
    expect(html).not.toContain('zc-secret-header');
    expect(html).not.toContain('zc-secret-env');
  });

  it('shows MCP Servers tab for all 4 agents backed by schemas', () => {
    const renderTab = (agentId: 'zeroclaw' | 'openclaw' | 'picoclaw' | 'hermes-agent') =>
      renderToStaticMarkup(
        <ConfigTab
          agentId={agentId}
          config={DEFAULT_CONFIGS[agentId]}
          onChangeConfig={vi.fn()}
          onSaveConfig={vi.fn()}
          onResetDefaults={vi.fn()}
        />
      );

    expect(renderTab('zeroclaw')).toContain('MCP Servers');
    expect(renderTab('openclaw')).toContain('MCP Servers');
    expect(renderTab('picoclaw')).toContain('MCP Servers');
    expect(renderTab('hermes-agent')).toContain('MCP Servers');
  });
});
