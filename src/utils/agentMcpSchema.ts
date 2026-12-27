import * as TOML from 'smol-toml';
import { Document, isMap, parseDocument } from 'yaml';
import type { AgentId } from '../types';
import type { Schema } from './nativeSchema';

export type McpTransportOption = 'stdio' | 'http' | 'sse' | 'streamable-http';

export interface AgentMcpSchemaSpec {
  agentId: AgentId;
  schemaFile: string;
  format: 'json' | 'toml' | 'yaml';
  configPath: string;
  serversPath: string;
  serversShape: 'map' | 'array';
  transports: McpTransportOption[];
  supportsTopLevelEnabled: boolean;
  supportsDeferredLoading: boolean;
  supportsSessionIdleTtl: boolean;
  supportsApps: boolean;
  supportsServerEnabled: boolean;
  supportsConnectRequestTimeouts: boolean;
  supportsToolTimeoutSecs: boolean;
  supportsConnectTimeoutSecs?: boolean;
  supportsTimeoutSecs?: boolean;
  supportsAuthMode?: boolean;
  supportsToolsFilter?: boolean;
  supportsCwd: boolean;
  supportsSslVerify: boolean;
  supportsParallelToolCalls: boolean;
  readOnlyInGenericTab?: boolean;
  description: string;
}

export interface AgentMcpServerEntry {
  name: string;
  enabled?: boolean;
  transport: McpTransportOption;
  url?: string;
  command?: string;
  args: string[];
  cwd?: string;
  toolTimeoutSecs?: number;
  connectTimeoutSecs?: number;
  timeoutSecs?: number;
  connectionTimeoutMs?: number;
  requestTimeoutMs?: number;
  sslVerify?: boolean;
  supportsParallelToolCalls?: boolean;
  auth?: string;
  toolsInclude?: string[];
  toolsExclude?: string[];
  hasSecretEnv?: boolean;
  hasSecretHeaders?: boolean;
  hasAuthHeader?: boolean;
  authorizationHeader?: string;
  source?: string;
}

export interface ParsedAgentMcpState {
  enabled?: boolean;
  deferredLoading?: boolean;
  sessionIdleTtlMs?: number;
  appsEnabled?: boolean;
  appsSandboxOrigin?: string;
  appsSandboxPort?: number;
  servers: AgentMcpServerEntry[];
  parseError?: string;
}

const AGENT_MCP_SPECS: Partial<Record<AgentId, AgentMcpSchemaSpec>> = {
  'hermes-agent': {
    agentId: 'hermes-agent',
    schemaFile: 'hermes-schema.json',
    format: 'yaml',
    configPath: 'mcp_servers',
    serversPath: 'mcp_servers',
    serversShape: 'map',
    transports: ['stdio', 'http', 'sse'],
    supportsTopLevelEnabled: false,
    supportsDeferredLoading: false,
    supportsSessionIdleTtl: false,
    supportsApps: false,
    supportsServerEnabled: true,
    supportsConnectRequestTimeouts: false,
    supportsToolTimeoutSecs: false,
    supportsConnectTimeoutSecs: true,
    supportsTimeoutSecs: true,
    supportsAuthMode: true,
    supportsToolsFilter: true,
    supportsCwd: false,
    supportsSslVerify: false,
    supportsParallelToolCalls: false,
    description: 'MCP server definitions derived from NousResearch/hermes-agent cli-config.yaml.example (mcp_servers).',
  },
  zeroclaw: {
    agentId: 'zeroclaw',
    schemaFile: 'zeroclaw-schema.json',
    format: 'toml',
    configPath: 'mcp',
    serversPath: 'mcp.servers',
    serversShape: 'array',
    transports: ['stdio', 'http', 'sse'],
    supportsTopLevelEnabled: true,
    supportsDeferredLoading: true,
    supportsSessionIdleTtl: false,
    supportsApps: false,
    supportsServerEnabled: false,
    supportsConnectRequestTimeouts: false,
    supportsToolTimeoutSecs: true,
    supportsCwd: false,
    supportsSslVerify: false,
    supportsParallelToolCalls: false,
    readOnlyInGenericTab: true,
    description: 'External MCP client settings and server entries defined by ZeroClaw schema ([mcp] and [[mcp.servers]]).',
  },
  openclaw: {
    agentId: 'openclaw',
    schemaFile: 'openclaw-schema.json',
    format: 'json',
    configPath: 'mcp',
    serversPath: 'mcp.servers',
    serversShape: 'map',
    transports: ['stdio', 'sse', 'streamable-http'],
    supportsTopLevelEnabled: false,
    supportsDeferredLoading: false,
    supportsSessionIdleTtl: true,
    supportsApps: true,
    supportsServerEnabled: true,
    supportsConnectRequestTimeouts: true,
    supportsToolTimeoutSecs: false,
    supportsCwd: true,
    supportsSslVerify: true,
    supportsParallelToolCalls: true,
    description: 'Global MCP server definitions, session TTL, and MCP Apps UI settings defined by OpenClaw schema (mcp).',
  },
  picoclaw: {
    agentId: 'picoclaw',
    schemaFile: 'picoclaw-schema.json',
    format: 'json',
    configPath: 'tools.mcp',
    serversPath: 'tools.mcp.servers',
    serversShape: 'map',
    transports: ['stdio', 'http', 'sse'],
    supportsTopLevelEnabled: true,
    supportsDeferredLoading: false,
    supportsSessionIdleTtl: false,
    supportsApps: false,
    supportsServerEnabled: false,
    supportsConnectRequestTimeouts: false,
    supportsToolTimeoutSecs: false,
    supportsCwd: false,
    supportsSslVerify: false,
    supportsParallelToolCalls: false,
    description: 'Tool MCP toggle and server definitions defined by PicoClaw config schema (tools.mcp).',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Returns the static schema-backed MCP specification for an agent, or null when
 * the repository has no schema declaring MCP support for that agent.
 */
export function getAgentMcpSchemaSpec(agentId: AgentId): AgentMcpSchemaSpec | null {
  return AGENT_MCP_SPECS[agentId] ?? null;
}

/**
 * Verifies against a parsed agent schema object whether it actually declares
 * the MCP section for that agent. Returns null if absent.
 */
export function detectMcpSchemaSupport(
  agentId: AgentId,
  schema: Schema | null | undefined
): AgentMcpSchemaSpec | null {
  const spec = getAgentMcpSchemaSpec(agentId);
  if (!spec || !isRecord(schema)) return null;

  if (agentId === 'picoclaw') {
    const tools = isRecord(schema.tools) ? schema.tools : null;
    if (tools && isRecord(tools.properties)) {
      return isRecord(tools.properties.mcp) ? spec : null;
    }
    return tools && isRecord(tools.mcp) ? spec : null;
  }

  if (agentId === 'hermes-agent') {
    const props = isRecord(schema.properties) ? schema.properties : null;
    if (props && isRecord(props.mcp_servers)) return spec;
    return isRecord(schema.mcp_servers) ? spec : null;
  }

  const props = isRecord(schema.properties) ? schema.properties : null;
  if (!props || !isRecord(props.mcp)) return null;
  return spec;
}

function normalizeTransport(raw: unknown, spec: AgentMcpSchemaSpec, url?: string): McpTransportOption {
  if (typeof raw === 'string' && spec.transports.includes(raw as McpTransportOption)) {
    return raw as McpTransportOption;
  }
  if (url) {
    if (spec.transports.includes('streamable-http')) return 'streamable-http';
    if (spec.transports.includes('http')) return 'http';
    if (spec.transports.includes('sse')) return 'sse';
  }
  return spec.transports[0];
}

function hasKeys(obj: unknown): boolean {
  return isRecord(obj) && Object.keys(obj).length > 0;
}

function hasAuthorizationHeader(headers: unknown): boolean {
  if (!isRecord(headers)) return false;
  return Object.entries(headers).some(
    ([key, val]) => key.toLowerCase() === 'authorization' && typeof val === 'string' && val.trim().length > 0
  );
}

export type McpAuthMode = 'none' | 'oauth' | 'bearer' | 'header' | 'custom';
export type McpBearerSource = 'env' | 'token';

export interface McpAuthDraftInput {
  authMode: McpAuthMode;
  bearerSource: McpBearerSource;
  bearerEnvVar: string;
  bearerToken: string;
  authorizationHeader: string;
  customAuth: string;
}

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function normalizeEnvVarName(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^\$\{([^}]+)\}$/);
  return (match ? match[1] : trimmed).trim();
}

export function deriveMcpAuthDraft(entry: {
  auth?: string;
  hasAuthHeader?: boolean;
  authorizationHeader?: string;
}, options: { supportsAuthMode?: boolean } = {}): McpAuthDraftInput {
  const auth = (entry.auth || '').trim();
  const rawHeader = (entry.authorizationHeader || '').trim();

  if (options.supportsAuthMode && auth) {
    if (auth.toLowerCase() === 'oauth') {
      return {
        authMode: 'oauth',
        bearerSource: 'env',
        bearerEnvVar: '',
        bearerToken: '',
        authorizationHeader: rawHeader,
        customAuth: '',
      };
    }
    return {
      authMode: 'custom',
      bearerSource: 'env',
      bearerEnvVar: '',
      bearerToken: '',
      authorizationHeader: rawHeader,
      customAuth: auth,
    };
  }

  if (rawHeader) {
    const bearerEnvMatch = rawHeader.match(/^Bearer\s+\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i);
    if (bearerEnvMatch) {
      return {
        authMode: 'bearer',
        bearerSource: 'env',
        bearerEnvVar: bearerEnvMatch[1],
        bearerToken: '',
        authorizationHeader: '',
        customAuth: '',
      };
    }
    const bearerTokenMatch = rawHeader.match(/^Bearer\s+(.+)$/i);
    if (bearerTokenMatch) {
      return {
        authMode: 'bearer',
        bearerSource: 'token',
        bearerEnvVar: '',
        bearerToken: bearerTokenMatch[1].trim(),
        authorizationHeader: '',
        customAuth: '',
      };
    }
    return {
      authMode: 'header',
      bearerSource: 'env',
      bearerEnvVar: '',
      bearerToken: '',
      authorizationHeader: rawHeader,
      customAuth: '',
    };
  }

  if (entry.hasAuthHeader) {
    return {
      authMode: 'bearer',
      bearerSource: 'env',
      bearerEnvVar: '',
      bearerToken: '',
      authorizationHeader: '',
      customAuth: '',
    };
  }

  return {
    authMode: 'none',
    bearerSource: 'env',
    bearerEnvVar: '',
    bearerToken: '',
    authorizationHeader: '',
    customAuth: '',
  };
}

export function resolveMcpAuthInput(
  input: McpAuthDraftInput,
  options: { supportsAuthMode?: boolean } = {}
): { auth?: string; authorizationHeader?: string; error?: string } {
  if (input.authMode === 'none') {
    return {};
  }
  if (input.authMode === 'oauth') {
    return options.supportsAuthMode ? { auth: 'oauth' } : {};
  }
  if (input.authMode === 'custom') {
    const custom = input.customAuth.trim();
    return options.supportsAuthMode && custom ? { auth: custom } : {};
  }
  if (input.authMode === 'header') {
    const header = input.authorizationHeader.trim();
    return header ? { authorizationHeader: header } : {};
  }

  if (input.bearerSource === 'env') {
    const rawEnv = input.bearerEnvVar.trim();
    if (!rawEnv) return {};
    const varName = normalizeEnvVarName(rawEnv);
    if (!ENV_VAR_NAME_RE.test(varName)) {
      return {
        error: 'Environment variable name must use letters, numbers, and underscores only (e.g. EVEROS_API_KEY).',
      };
    }
    return { authorizationHeader: `Bearer \${${varName}}` };
  }

  const rawToken = input.bearerToken.trim();
  if (!rawToken) return {};
  return {
    authorizationHeader: /^Bearer\s+/i.test(rawToken) ? rawToken : `Bearer ${rawToken}`,
  };
}

function applyAuthorizationHeader(
  next: Record<string, any>,
  existingHeaders: unknown,
  authorizationHeader: string | undefined,
  transport: McpTransportOption
): void {
  const trimmed = typeof authorizationHeader === 'string' ? authorizationHeader.trim() : '';
  if (!trimmed || transport === 'stdio') return;
  const mergedHeaders: Record<string, any> = isRecord(existingHeaders) ? { ...existingHeaders } : {};
  mergedHeaders.Authorization = trimmed;
  next.headers = mergedHeaders;
}

export function parseAgentMcpFromNative(
  spec: AgentMcpSchemaSpec,
  nativeContent: string
): ParsedAgentMcpState {
  if (!nativeContent || !nativeContent.trim()) {
    return {
      enabled: spec.supportsTopLevelEnabled ? (spec.agentId === 'zeroclaw' ? true : false) : undefined,
      deferredLoading: spec.supportsDeferredLoading ? false : undefined,
      servers: [],
    };
  }

  try {
    let root: unknown;
    if (spec.format === 'toml') {
      root = TOML.parse(nativeContent);
    } else if (spec.format === 'yaml') {
      const doc = parseDocument(nativeContent);
      if (doc.errors.length > 0) {
        return { servers: [], parseError: doc.errors[0].message };
      }
      root = doc.toJSON();
    } else {
      root = JSON.parse(nativeContent);
    }

    if (!isRecord(root)) {
      return { servers: [], parseError: 'Native configuration must be an object/table.' };
    }

    if (spec.agentId === 'hermes-agent') {
      const serversMap = isRecord(root.mcp_servers) ? root.mcp_servers : {};
      const servers: AgentMcpServerEntry[] = Object.entries(serversMap)
        .filter(([, item]) => isRecord(item))
        .map(([name, item]) => {
          const rec = item as Record<string, unknown>;
          const url = typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : undefined;
          const command = typeof rec.command === 'string' && rec.command.trim() ? rec.command.trim() : undefined;
          const tools = isRecord(rec.tools) ? rec.tools : undefined;
          return {
            name,
            enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
            transport: normalizeTransport(rec.transport, spec, url),
            url,
            command,
            args: Array.isArray(rec.args) ? rec.args.map(String) : [],
            connectTimeoutSecs: typeof rec.connect_timeout === 'number' ? rec.connect_timeout : undefined,
            timeoutSecs: typeof rec.timeout === 'number' ? rec.timeout : undefined,
            auth: typeof rec.auth === 'string' && rec.auth.trim() ? rec.auth.trim() : undefined,
            toolsInclude: tools && Array.isArray(tools.include) ? tools.include.map(String) : undefined,
            toolsExclude: tools && Array.isArray(tools.exclude) ? tools.exclude.map(String) : undefined,
            hasSecretEnv: hasKeys(rec.env),
            hasSecretHeaders: hasKeys(rec.headers),
            hasAuthHeader: hasAuthorizationHeader(rec.headers),
            source: `mcp_servers.${name}`,
          };
        });
      return { servers };
    }

    if (spec.agentId === 'zeroclaw') {
      const mcp = isRecord(root.mcp) ? root.mcp : {};
      const servers: AgentMcpServerEntry[] = [];
      if (Array.isArray(mcp.servers)) {
        mcp.servers.forEach((item, idx) => {
          if (!isRecord(item)) return;
          const url = typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined;
          servers.push({
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `server-${idx + 1}`,
            transport: normalizeTransport(item.transport, spec, url),
            url,
            command: typeof item.command === 'string' && item.command.trim() ? item.command.trim() : undefined,
            args: Array.isArray(item.args) ? item.args.map(String) : [],
            toolTimeoutSecs: typeof item.tool_timeout_secs === 'number' ? item.tool_timeout_secs : undefined,
            hasSecretEnv: hasKeys(item.env),
            hasSecretHeaders: hasKeys(item.headers),
            hasAuthHeader: hasAuthorizationHeader(item.headers),
            source: 'mcp.servers',
          });
        });
      }
      if (isRecord(root.mcp_servers)) {
        for (const [name, item] of Object.entries(root.mcp_servers)) {
          if (!isRecord(item)) continue;
          const url = typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined;
          servers.push({
            name,
            transport: normalizeTransport(item.transport, spec, url),
            url,
            command: typeof item.command === 'string' && item.command.trim() ? item.command.trim() : undefined,
            args: Array.isArray(item.args) ? item.args.map(String) : [],
            toolTimeoutSecs: typeof item.tool_timeout_secs === 'number' ? item.tool_timeout_secs : undefined,
            hasSecretEnv: hasKeys(item.env),
            hasSecretHeaders: hasKeys(item.headers),
            hasAuthHeader: hasAuthorizationHeader(item.headers),
            source: `mcp_servers.${name}`,
          });
        }
      }
      return {
        enabled: typeof mcp.enabled === 'boolean' ? mcp.enabled : true,
        deferredLoading: typeof mcp.deferred_loading === 'boolean' ? mcp.deferred_loading : false,
        servers,
      };
    }

    if (spec.agentId === 'openclaw') {
      const mcp = isRecord(root.mcp) ? root.mcp : {};
      const apps = isRecord(mcp.apps) ? mcp.apps : {};
      const serversMap = isRecord(mcp.servers) ? mcp.servers : {};
      const servers: AgentMcpServerEntry[] = Object.entries(serversMap)
        .filter(([, item]) => isRecord(item))
        .map(([name, item]) => {
          const rec = item as Record<string, unknown>;
          const url = typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : undefined;
          return {
            name,
            enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
            transport: normalizeTransport(rec.transport, spec, url),
            url,
            command: typeof rec.command === 'string' && rec.command.trim() ? rec.command.trim() : undefined,
            args: Array.isArray(rec.args) ? rec.args.map(String) : [],
            cwd: typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd.trim() : undefined,
            connectionTimeoutMs: typeof rec.connectionTimeoutMs === 'number' ? rec.connectionTimeoutMs : undefined,
            requestTimeoutMs: typeof rec.requestTimeoutMs === 'number' ? rec.requestTimeoutMs : undefined,
            sslVerify: typeof rec.sslVerify === 'boolean' ? rec.sslVerify : undefined,
            supportsParallelToolCalls: typeof rec.supportsParallelToolCalls === 'boolean' ? rec.supportsParallelToolCalls : undefined,
            hasSecretEnv: hasKeys(rec.env),
            hasSecretHeaders: hasKeys(rec.headers),
            hasAuthHeader: hasAuthorizationHeader(rec.headers),
            source: `mcp.servers.${name}`,
          };
        });
      return {
        sessionIdleTtlMs: typeof mcp.sessionIdleTtlMs === 'number' ? mcp.sessionIdleTtlMs : undefined,
        appsEnabled: typeof apps.enabled === 'boolean' ? apps.enabled : false,
        appsSandboxOrigin: typeof apps.sandboxOrigin === 'string' ? apps.sandboxOrigin : '',
        appsSandboxPort: typeof apps.sandboxPort === 'number' ? apps.sandboxPort : undefined,
        servers,
      };
    }

    // picoclaw: tools.mcp
    const tools = isRecord(root.tools) ? root.tools : {};
    const mcp = isRecord(tools.mcp) ? tools.mcp : {};
    const serversMap = isRecord(mcp.servers) ? mcp.servers : {};
    const servers: AgentMcpServerEntry[] = Object.entries(serversMap)
      .filter(([, item]) => isRecord(item))
      .map(([name, item]) => {
        const rec = item as Record<string, unknown>;
        const url = typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : undefined;
        return {
          name,
          enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
          transport: normalizeTransport(rec.transport, spec, url),
          url,
          command: typeof rec.command === 'string' && rec.command.trim() ? rec.command.trim() : undefined,
          args: Array.isArray(rec.args) ? rec.args.map(String) : [],
          hasSecretEnv: hasKeys(rec.env),
          hasSecretHeaders: hasKeys(rec.headers),
          hasAuthHeader: hasAuthorizationHeader(rec.headers),
          source: `tools.mcp.servers.${name}`,
        };
      });
    return {
      enabled: typeof mcp.enabled === 'boolean' ? mcp.enabled : false,
      servers,
    };
  } catch (err) {
    return {
      servers: [],
      parseError: err instanceof Error ? err.message : 'Could not parse native configuration.',
    };
  }
}

function parseJsonRoot(nativeContent: string): Record<string, any> {
  if (!nativeContent || !nativeContent.trim()) return {};
  const parsed = JSON.parse(nativeContent);
  return isRecord(parsed) ? parsed : {};
}

export function updateOpenClawMcpSettingsInJson(
  nativeContent: string,
  patch: {
    sessionIdleTtlMs?: number | null;
    appsEnabled?: boolean;
    appsSandboxOrigin?: string;
    appsSandboxPort?: number | null;
  }
): string {
  const root = parseJsonRoot(nativeContent);
  const mcp: Record<string, any> = isRecord(root.mcp) ? { ...root.mcp } : {};

  if ('sessionIdleTtlMs' in patch) {
    if (patch.sessionIdleTtlMs === null || patch.sessionIdleTtlMs === undefined || !Number.isFinite(patch.sessionIdleTtlMs)) {
      delete mcp.sessionIdleTtlMs;
    } else {
      mcp.sessionIdleTtlMs = Math.max(0, Math.floor(patch.sessionIdleTtlMs));
    }
  }

  if ('appsEnabled' in patch || 'appsSandboxOrigin' in patch || 'appsSandboxPort' in patch) {
    const apps: Record<string, any> = isRecord(mcp.apps) ? { ...mcp.apps } : {};
    if (typeof patch.appsEnabled === 'boolean') apps.enabled = patch.appsEnabled;
    if ('appsSandboxOrigin' in patch) {
      const origin = (patch.appsSandboxOrigin || '').trim();
      if (origin) apps.sandboxOrigin = origin;
      else delete apps.sandboxOrigin;
    }
    if ('appsSandboxPort' in patch) {
      if (patch.appsSandboxPort === null || patch.appsSandboxPort === undefined || !Number.isFinite(patch.appsSandboxPort)) {
        delete apps.sandboxPort;
      } else {
        apps.sandboxPort = Math.min(65535, Math.max(1, Math.floor(patch.appsSandboxPort)));
      }
    }
    if (Object.keys(apps).length > 0) mcp.apps = apps;
    else delete mcp.apps;
  }

  root.mcp = mcp;
  return JSON.stringify(root, null, 2);
}

export function updatePicoClawMcpEnabledInJson(nativeContent: string, enabled: boolean): string {
  const root = parseJsonRoot(nativeContent);
  const tools: Record<string, any> = isRecord(root.tools) ? { ...root.tools } : {};
  const mcp: Record<string, any> = isRecord(tools.mcp) ? { ...tools.mcp } : {};
  mcp.enabled = enabled;
  if (!isRecord(mcp.servers)) mcp.servers = {};
  tools.mcp = mcp;
  root.tools = tools;
  return JSON.stringify(root, null, 2);
}

export function upsertJsonMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  entry: AgentMcpServerEntry,
  previousName?: string
): string {
  if (spec.format !== 'json') return nativeContent;
  const trimmedName = entry.name.trim();
  if (!trimmedName) throw new Error('Server name is required.');

  const root = parseJsonRoot(nativeContent);
  const container: Record<string, any> =
    spec.agentId === 'picoclaw'
      ? (isRecord(root.tools) ? { ...root.tools } : {})
      : root;
  const mcp: Record<string, any> =
    spec.agentId === 'picoclaw'
      ? (isRecord(container.mcp) ? { ...container.mcp } : {})
      : (isRecord(root.mcp) ? { ...root.mcp } : {});
  const servers: Record<string, any> = isRecord(mcp.servers) ? { ...mcp.servers } : {};

  const existing = (previousName && isRecord(servers[previousName]))
    ? { ...servers[previousName] }
    : (isRecord(servers[trimmedName]) ? { ...servers[trimmedName] } : {});

  if (previousName && previousName !== trimmedName) {
    delete servers[previousName];
  }

  const next: Record<string, any> = { ...existing };
  next.transport = entry.transport;

  if (entry.transport === 'stdio') {
    next.command = (entry.command || '').trim();
    next.args = entry.args.filter(Boolean);
    delete next.url;
  } else {
    next.url = (entry.url || '').trim();
    delete next.command;
    delete next.args;
  }

  if (spec.supportsServerEnabled && typeof entry.enabled === 'boolean') {
    next.enabled = entry.enabled;
  }
  if (spec.supportsCwd) {
    if (entry.cwd && entry.cwd.trim()) next.cwd = entry.cwd.trim();
    else delete next.cwd;
  }
  if (spec.supportsConnectRequestTimeouts) {
    if (entry.connectionTimeoutMs && entry.connectionTimeoutMs > 0) next.connectionTimeoutMs = Math.floor(entry.connectionTimeoutMs);
    else delete next.connectionTimeoutMs;
    if (entry.requestTimeoutMs && entry.requestTimeoutMs > 0) next.requestTimeoutMs = Math.floor(entry.requestTimeoutMs);
    else delete next.requestTimeoutMs;
  }
  if (spec.supportsSslVerify) {
    if (typeof entry.sslVerify === 'boolean') next.sslVerify = entry.sslVerify;
    else delete next.sslVerify;
  }
  if (spec.supportsParallelToolCalls) {
    if (typeof entry.supportsParallelToolCalls === 'boolean') next.supportsParallelToolCalls = entry.supportsParallelToolCalls;
    else delete next.supportsParallelToolCalls;
  }

  applyAuthorizationHeader(next, existing.headers, entry.authorizationHeader, entry.transport);

  servers[trimmedName] = next;
  mcp.servers = servers;

  if (spec.agentId === 'picoclaw') {
    if (typeof mcp.enabled !== 'boolean') mcp.enabled = true;
    container.mcp = mcp;
    root.tools = container;
  } else {
    root.mcp = mcp;
  }

  return JSON.stringify(root, null, 2);
}

export function deleteJsonMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  serverName: string
): string {
  if (spec.format !== 'json') return nativeContent;
  const root = parseJsonRoot(nativeContent);
  if (spec.agentId === 'picoclaw') {
    if (!isRecord(root.tools) || !isRecord(root.tools.mcp) || !isRecord(root.tools.mcp.servers)) {
      return nativeContent;
    }
    const nextServers = { ...root.tools.mcp.servers };
    delete nextServers[serverName];
    root.tools = {
      ...root.tools,
      mcp: {
        ...root.tools.mcp,
        servers: nextServers,
      },
    };
  } else {
    if (!isRecord(root.mcp) || !isRecord(root.mcp.servers)) return nativeContent;
    const nextServers = { ...root.mcp.servers };
    delete nextServers[serverName];
    root.mcp = { ...root.mcp, servers: nextServers };
  }
  return JSON.stringify(root, null, 2);
}

export function upsertYamlMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  entry: AgentMcpServerEntry,
  previousName?: string
): string {
  if (spec.format !== 'yaml') return nativeContent;
  const trimmedName = entry.name.trim();
  if (!trimmedName) throw new Error('Server name is required.');

  const parsedDoc = nativeContent && nativeContent.trim() ? parseDocument(nativeContent) : null;
  if (parsedDoc && parsedDoc.errors.length > 0) {
    throw new Error(parsedDoc.errors[0].message);
  }
  const doc: Document = parsedDoc && parsedDoc.contents ? parsedDoc : new Document({});

  const lookupName = previousName && doc.hasIn(['mcp_servers', previousName]) ? previousName : trimmedName;
  const existingNode = doc.getIn(['mcp_servers', lookupName], true);
  const existing: Record<string, any> = isMap(existingNode) ? (existingNode.toJSON() as Record<string, any>) : {};

  if (previousName && previousName !== trimmedName) {
    doc.deleteIn(['mcp_servers', previousName]);
  }

  const next: Record<string, any> = { ...existing };
  next.transport = entry.transport;

  if (spec.supportsServerEnabled && typeof entry.enabled === 'boolean') {
    next.enabled = entry.enabled;
  }

  if (entry.transport === 'stdio') {
    next.command = (entry.command || '').trim();
    next.args = entry.args.filter(Boolean);
    delete next.url;
  } else {
    next.url = (entry.url || '').trim();
    delete next.command;
    delete next.args;
  }

  if (spec.supportsConnectTimeoutSecs) {
    if (entry.connectTimeoutSecs && entry.connectTimeoutSecs > 0) {
      next.connect_timeout = Math.floor(entry.connectTimeoutSecs);
    } else {
      delete next.connect_timeout;
    }
  }

  if (spec.supportsTimeoutSecs) {
    if (entry.timeoutSecs && entry.timeoutSecs > 0) {
      next.timeout = Math.floor(entry.timeoutSecs);
    } else {
      delete next.timeout;
    }
  }

  if (spec.supportsAuthMode) {
    const auth = (entry.auth || '').trim();
    if (auth) next.auth = auth;
    else delete next.auth;
  }

  if (spec.supportsToolsFilter) {
    const prevTools = isRecord(existing.tools) ? { ...existing.tools } : {};
    const include = (entry.toolsInclude || []).map((s) => s.trim()).filter(Boolean);
    const exclude = (entry.toolsExclude || []).map((s) => s.trim()).filter(Boolean);
    if (include.length > 0) prevTools.include = include;
    else delete prevTools.include;
    if (exclude.length > 0) prevTools.exclude = exclude;
    else delete prevTools.exclude;

    if (Object.keys(prevTools).length > 0) next.tools = prevTools;
    else delete next.tools;
  }

  applyAuthorizationHeader(next, existing.headers, entry.authorizationHeader, entry.transport);

  const mcpServersNode = doc.get('mcp_servers', true);
  if (!isMap(mcpServersNode)) {
    doc.set('mcp_servers', doc.createNode({}));
  }
  doc.setIn(['mcp_servers', trimmedName], next);
  return doc.toString();
}

export function deleteYamlMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  serverName: string
): string {
  if (spec.format !== 'yaml') return nativeContent;
  const doc = parseDocument(nativeContent || '');
  if (doc.errors.length > 0) {
    throw new Error(doc.errors[0].message);
  }
  if (!isMap(doc.get('mcp_servers', true))) return nativeContent;
  if (!doc.hasIn(['mcp_servers', serverName])) return nativeContent;
  doc.deleteIn(['mcp_servers', serverName]);
  return doc.toString();
}

export function upsertAgentMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  entry: AgentMcpServerEntry,
  previousName?: string
): string {
  if (spec.format === 'yaml') {
    return upsertYamlMcpServer(spec, nativeContent, entry, previousName);
  }
  return upsertJsonMcpServer(spec, nativeContent, entry, previousName);
}

export function deleteAgentMcpServer(
  spec: AgentMcpSchemaSpec,
  nativeContent: string,
  serverName: string
): string {
  if (spec.format === 'yaml') {
    return deleteYamlMcpServer(spec, nativeContent, serverName);
  }
  return deleteJsonMcpServer(spec, nativeContent, serverName);
}

