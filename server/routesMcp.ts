import express, { Router } from 'express';
import { execFileSync } from 'child_process';
import { OFFICIAL_MCP_CATEGORIES, OFFICIAL_MCP_REGISTRY } from '../src/data/officialMcpServers';
import { isSupportedAgentId } from '../src/utils/configPreflight';

export interface McpRouterDeps {
  loadPersistence: () => Record<string, any>;
  savePersistence: (data: Record<string, any>, contextLabel?: string) => void;
  log: (
    level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG',
    source: string,
    message: string,
    meta?: Record<string, any>
  ) => void;
  getDockerEnv?: () => NodeJS.ProcessEnv;
}

const OPENCLAW_VPS_SKILLS_URL = 'https://openclawvps.io/skills';
const OPENCLAW_VPS_MCP_URL = 'https://openclawvps.io/skills/mcp';

const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,255}$/;
const SAFE_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SHELL_META_RE = /[;&|`$><\r\n\0]/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ENV_ENTRIES = 64;
const MAX_ENV_VALUE_LEN = 4096;
const MAX_ARGS = 64;
const MAX_ARG_LEN = 1024;

const ALLOWLISTED_REMOTE_MCP_SOURCES = [
  { name: 'mcpservers.org', url: 'https://mcpservers.org/remote-mcp-servers' },
  { name: 'pulsemcp.com', url: 'https://www.pulsemcp.com/servers?other%5B%5D=remote' },
] as const;

const OPENCLAW_MCP_SERVERS = [
  {
    id: 'mcp-openclaw-vps-hub',
    name: 'OpenClaw VPS Remote MCP Hub',
    description: 'Remote MCP registry server connected to https://openclawvps.io/skills/mcp.',
    transport: 'sse',
    command: 'openclaw-mcp-client',
    args: ['--registry', OPENCLAW_VPS_MCP_URL, '--agent', 'openclaw'],
    env: {
      OPENCLAW_VPS_SKILLS_URL,
      OPENCLAW_VPS_MCP_URL,
    },
    url: `${OPENCLAW_VPS_MCP_URL}/sse`,
    enabled: true,
    category: 'OpenClaw VPS',
    status: 'connected',
    toolsProvided: [
      'openclaw_vps_fetch_skills',
      'openclaw_vps_deploy_webhook',
      'openclaw_vps_gateway_route',
      'openclaw_vps_sync_mcp',
    ],
  },
];

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripUnsafeKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUnsafeKeys(item)) as unknown as T;
  }
  if (isPlainRecord(value)) {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(key)) continue;
      out[key] = stripUnsafeKeys(val);
    }
    return out as T;
  }
  return value;
}

export type ValidatedMcpRunPayload =
  | {
      ok: true;
      containerName: string;
      dockerArgs: string[];
    }
  | {
      ok: false;
      error: string;
    };

export function validateMcpRunPayload(body: unknown, nowMs = Date.now()): ValidatedMcpRunPayload {
  if (!isPlainRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  const rawImage = typeof body.image === 'string' ? body.image.trim() : '';

  if (!rawName || !SAFE_NAME_RE.test(rawName)) {
    return {
      ok: false,
      error: 'Invalid server name. Use 1-64 alphanumeric characters, dots, dashes, or underscores.',
    };
  }

  if (!rawImage || !SAFE_IMAGE_RE.test(rawImage) || rawImage.includes('..') || rawImage.startsWith('-')) {
    return { ok: false, error: 'Invalid Docker image reference.' };
  }

  const envFlags: string[] = [];
  if (body.env !== undefined && body.env !== null) {
    if (!isPlainRecord(body.env)) {
      return { ok: false, error: 'Environment variables must be a key-value object.' };
    }
    const entries = Object.entries(body.env);
    if (entries.length > MAX_ENV_ENTRIES) {
      return { ok: false, error: `At most ${MAX_ENV_ENTRIES} environment variables are allowed.` };
    }
    for (const [key, val] of entries) {
      if (UNSAFE_KEYS.has(key) || !SAFE_ENV_KEY_RE.test(key)) {
        return { ok: false, error: `Invalid environment variable name: ${key}` };
      }
      if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
        return { ok: false, error: `Environment variable ${key} must be a primitive value.` };
      }
      const strVal = String(val);
      if (strVal.length > MAX_ENV_VALUE_LEN || /[\r\n\0]/.test(strVal)) {
        return { ok: false, error: `Invalid value for environment variable ${key}.` };
      }
      envFlags.push('-e', `${key}=${strVal}`);
    }
  }

  const parsedArgs: string[] = [];
  if (body.args !== undefined && body.args !== null && body.args !== '') {
    if (Array.isArray(body.args)) {
      if (body.args.length > MAX_ARGS) {
        return { ok: false, error: `At most ${MAX_ARGS} command arguments are allowed.` };
      }
      for (const item of body.args) {
        if (typeof item !== 'string' || item.length > MAX_ARG_LEN || /[\r\n\0]/.test(item)) {
          return { ok: false, error: 'Invalid command argument entry.' };
        }
        parsedArgs.push(item);
      }
    } else if (typeof body.args === 'string') {
      if (SHELL_META_RE.test(body.args)) {
        return { ok: false, error: 'Command arguments contain unsupported control characters.' };
      }
      const tokens = body.args.trim().split(/\s+/).filter(Boolean);
      if (tokens.length > MAX_ARGS || tokens.some((t) => t.length > MAX_ARG_LEN)) {
        return { ok: false, error: 'Command arguments exceed allowed count or length.' };
      }
      parsedArgs.push(...tokens);
    } else {
      return { ok: false, error: 'Command arguments must be a string or array of strings.' };
    }
  }

  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'server';
  const containerName = `mcp-${slug}-${nowMs}`;

  const dockerArgs = [
    'run',
    '-d',
    '--name',
    containerName,
    '--network',
    'clawdock_default',
    ...envFlags,
    rawImage,
    ...parsedArgs,
  ];

  return { ok: true, containerName, dockerArgs };
}

export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = express.Router();

  router.all(['/api/openclaw/mcp', '/api/agents/openclaw/mcp'], (_req, res) => {
    return res.json({
      success: true,
      agentId: 'openclaw',
      mcpSourceUrl: OPENCLAW_VPS_MCP_URL,
      mcpServers: OPENCLAW_MCP_SERVERS,
    });
  });

  router.all(
    ['/api/mcp/official-catalog', '/api/mcp/catalog', '/api/mcp/servers', '/api/mcp/official'],
    (_req, res) => {
      return res.json({
        success: true,
        source: 'https://mcpservers.org/official',
        officialRegistryUrl: 'https://mcpservers.org/official',
        totalServers: OFFICIAL_MCP_REGISTRY.length,
        categories: OFFICIAL_MCP_CATEGORIES,
        servers: OFFICIAL_MCP_REGISTRY,
        fetchedAt: new Date().toISOString(),
      });
    }
  );

  router.get('/api/mcp/remote-sources', async (_req, res) => {
    const results = await Promise.all(
      ALLOWLISTED_REMOTE_MCP_SOURCES.map(async (source) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(source.url, { signal: controller.signal });
          if (!response.ok) throw new Error(`Failed to fetch ${source.name} (HTTP ${response.status})`);
          const data: any = await response.json();
          return { source: source.name, servers: Array.isArray(data?.servers) ? data.servers : [] };
        } catch (err: any) {
          return { source: source.name, error: err?.message || 'Fetch failed', servers: [] };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    return res.json({ success: true, sources: results });
  });

  router.post('/api/mcp/run', (req, res) => {
    const validation = validateMcpRunPayload(req.body);
    if ('error' in validation) {
      return res.status(400).json({ success: false, error: validation.error });
    }

    const { containerName, dockerArgs } = validation;
    try {
      execFileSync('docker', dockerArgs, {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(deps.getDockerEnv ? { env: deps.getDockerEnv() } : {}),
      });
      deps.log('INFO', 'mcp-orchestrator', `Started MCP server container: ${containerName}`);
      return res.json({ success: true, containerName, status: 'running' });
    } catch (err: any) {
      const message = err?.stderr ? String(err.stderr).trim() : err?.message || 'Failed to start container';
      deps.log('ERROR', 'mcp-orchestrator', `Failed to start container ${containerName}: ${message}`);
      return res.status(500).json({ success: false, error: message });
    }
  });

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

function isBlockedMcpProbeHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    !lower ||
    BLOCKED_METADATA_HOSTS.has(lower) ||
    lower.startsWith('169.254.') ||
    lower.startsWith('fe80:') ||
    lower.startsWith('::ffff:169.254.')
  );
}

function buildMcpProbeCandidates(rawUrl: string): string[] {
  const parsed = new URL(rawUrl.trim());
  const trimmedPath = (parsed.pathname || '').replace(/\/+$/, '');
  const candidates: string[] = [`${parsed.origin}${trimmedPath || ''}`];
  if (trimmedPath.endsWith('/mcp')) {
    candidates.push(`${parsed.origin}${trimmedPath.slice(0, -4)}/sse`);
  } else if (trimmedPath.endsWith('/sse')) {
    candidates.push(`${parsed.origin}${trimmedPath.slice(0, -4)}/mcp`);
  } else {
    candidates.push(`${parsed.origin}${trimmedPath}/mcp`);
    candidates.push(`${parsed.origin}${trimmedPath}/sse`);
  }
  return Array.from(new Set(candidates));
}

async function probeMcpHttpEndpoint(rawUrl: string): Promise<{
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  probedUrl: string;
  transportDetected: 'http' | 'sse' | null;
  message: string;
}> {
  const startedAt = Date.now();
  const candidates = buildMcpProbeCandidates(rawUrl);
  let lastStatus: number | null = null;
  let lastUrl = candidates[0] || rawUrl;
  let lastError = '';

  const initPayload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'clawdock-probe', version: '1.0.0' },
    },
  });

  for (const candidate of candidates) {
    lastUrl = candidate;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const isSse = candidate.endsWith('/sse');
    try {
      const response = await fetch(candidate, {
        method: isSse ? 'GET' : 'POST',
        headers: isSse
          ? { Accept: 'text/event-stream' }
          : { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        ...(isSse ? {} : { body: initPayload }),
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      lastStatus = response.status;
      // Abort streaming SSE body immediately once headers arrive
      if (response.body) {
        try {
          await response.body.cancel();
        } catch {
          // ignore stream cancel error
        }
      }
      if (response.status >= 200 && response.status < 300) {
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          probedUrl: candidate,
          transportDetected: isSse ? 'sse' : 'http',
          message: `MCP endpoint responded HTTP ${response.status} (${latencyMs}ms) at ${candidate}.`,
        };
      }
      // 400/405/406 means a live HTTP server is listening on this MCP path
      if ([400, 405, 406].includes(response.status)) {
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          probedUrl: candidate,
          transportDetected: isSse ? 'sse' : 'http',
          message: `MCP endpoint listening (HTTP ${response.status}, ${latencyMs}ms) at ${candidate}.`,
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          probedUrl: candidate,
          transportDetected: isSse ? 'sse' : 'http',
          message: `MCP endpoint requires auth (HTTP ${response.status}) at ${candidate}.`,
        };
      }
      if (response.status !== 404) {
        lastError = `HTTP ${response.status} at ${candidate}`;
      }
    } catch (err: any) {
      const code = err?.cause?.code || err?.code || '';
      const rawMsg = err?.name === 'AbortError' ? 'timed out' : String(err?.message || 'connection failed');
      lastError = code ? `${rawMsg} (${code})` : rawMsg;
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED') {
        break;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    reachable: false,
    httpStatus: lastStatus,
    latencyMs: Math.max(1, Date.now() - startedAt),
    probedUrl: lastUrl,
    transportDetected: null,
    message: lastError
      ? `MCP endpoint unreachable at ${lastUrl}: ${lastError}. Start everos-mcp on port 8765 pointing EVEROS_BASE_URL=http://everos:8888.`
      : `No MCP endpoint found (HTTP ${lastStatus ?? 'none'}) at ${lastUrl}.`,
  };
}

  router.post('/api/mcp/probe', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ success: false, reachable: false, error: 'Missing MCP endpoint url.' });
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ success: false, reachable: false, error: 'Invalid MCP endpoint URL.' });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return res.status(400).json({
        success: false,
        reachable: false,
        error: `Unsupported URL scheme: ${parsed.protocol}`,
      });
    }
    if (parsed.username || parsed.password || isBlockedMcpProbeHost(parsed.hostname)) {
      return res.status(400).json({
        success: false,
        reachable: false,
        error: 'Blocked host or embedded credentials in MCP endpoint URL.',
      });
    }

    const probe = await probeMcpHttpEndpoint(rawUrl);
    return res.json({
      success: true,
      ...probe,
      checkedAt: new Date().toISOString(),
    });
  });

  router.post('/api/mcp/install-to-agent', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : '';
    const mcpServerConfig = body.mcpServerConfig ?? body.server;

    if (!isSupportedAgentId(agentId)) {
      return res.status(400).json({ success: false, error: 'Unsupported or missing agentId.' });
    }
    if (!isPlainRecord(mcpServerConfig)) {
      return res.status(400).json({ success: false, error: 'mcpServerConfig must be an object.' });
    }

    try {
      const persistence = deps.loadPersistence();
      if (!isPlainRecord(persistence.configs)) {
        persistence.configs = {};
      }
      if (!isPlainRecord(persistence.configs[agentId])) {
        persistence.configs[agentId] = { mcpServers: [] };
      }
      if (!Array.isArray(persistence.configs[agentId].mcpServers)) {
        persistence.configs[agentId].mcpServers = [];
      }

      const sanitizedServer = stripUnsafeKeys(mcpServerConfig);
      const list = persistence.configs[agentId].mcpServers as Record<string, any>[];
      const existingIdx = list.findIndex(
        (entry) =>
          (sanitizedServer.id && entry?.id === sanitizedServer.id) ||
          (sanitizedServer.name && entry?.name === sanitizedServer.name)
      );
      if (existingIdx >= 0) {
        list[existingIdx] = sanitizedServer;
      } else {
        list.push(sanitizedServer);
      }
      deps.savePersistence(persistence, 'mcp_install_to_agent');

      const serverName = typeof sanitizedServer.name === 'string' ? sanitizedServer.name : 'unnamed';
      deps.log('INFO', 'mcp-orchestrator', `Installed MCP server ${serverName} to agent ${agentId}`);
      return res.json({ success: true, agentId, mcpServers: list });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to install MCP server' });
    }
  });

  return router;
}
