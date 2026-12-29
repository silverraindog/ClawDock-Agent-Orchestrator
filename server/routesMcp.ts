import express, { Router } from 'express';
import { execFileSync, spawnSync } from 'child_process';
import { OFFICIAL_MCP_CATEGORIES, OFFICIAL_MCP_REGISTRY } from '../src/data/officialMcpServers';
import { isSupportedAgentId } from '../src/utils/configPreflight';
import {
  AGENT_CONTAINER_MAPPING,
  getDockerExecEnv,
  hasDockerControlChannel,
  resolveDockerSocketPath,
} from './dockerControl';
import { isSafeContainerRef } from './dockerExec';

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

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

const DEFAULT_EVEROS_MCP_URL = 'http://everos-mcp:8765/mcp';
const SUPPORTED_EVEROS_AGENTS = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const;

export interface McpProbeToolInfo {
  name: string;
  description: string;
  inputSchema?: Record<string, any> | null;
}

export interface McpProbeResult {
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  probedUrl: string;
  transportDetected: 'http' | 'sse' | null;
  message: string;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  tools: McpProbeToolInfo[];
  toolsError: string | null;
}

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

export function validateMcpProbeUrl(rawUrl: string): { ok: true; parsed: URL } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Missing MCP endpoint url.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid MCP endpoint URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `Unsupported URL scheme: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password || isBlockedMcpProbeHost(parsed.hostname)) {
    return { ok: false, error: 'Blocked host or embedded credentials in MCP endpoint URL.' };
  }
  return { ok: true, parsed };
}

export function buildMcpProbeCandidates(rawUrl: string): string[] {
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

function parseJsonRpcPayload(text: string): Record<string, any> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainRecord(parsed)) return parsed;
    } catch {
      // fall through to SSE parsing
    }
  }
  // Parse SSE "data: {...}" lines (Streamable HTTP servers often reply with text/event-stream)
  let lastValid: Record<string, any> | null = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;
    try {
      const parsed = JSON.parse(dataStr);
      if (isPlainRecord(parsed)) {
        if ('result' in parsed || 'error' in parsed) return parsed;
        lastValid = parsed;
      }
    } catch {
      // ignore non-JSON SSE events
    }
  }
  return lastValid;
}

function sanitizeSchemaObject(raw: unknown, maxBytes = 32768): Record<string, any> | null {
  if (!isPlainRecord(raw)) return null;
  const cleaned = stripUnsafeKeys(raw);
  try {
    if (JSON.stringify(cleaned).length > maxBytes) return null;
  } catch {
    return null;
  }
  return cleaned;
}

function extractToolsList(payload: Record<string, any> | null): McpProbeToolInfo[] {
  const rawTools = payload?.result?.tools;
  if (!Array.isArray(rawTools)) return [];
  const out: McpProbeToolInfo[] = [];
  for (const entry of rawTools) {
    if (!isPlainRecord(entry)) continue;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name) continue;
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    const inputSchema = sanitizeSchemaObject(entry.inputSchema);
    out.push({
      name: name.slice(0, 128),
      description: description.slice(0, 280),
      ...(inputSchema ? { inputSchema } : {}),
    });
    if (out.length >= 100) break;
  }
  return out;
}

async function readBoundedText(response: Response, maxBytes = 131072): Promise<string> {
  if (!response.body) {
    try {
      return (await response.text()).slice(0, maxBytes);
    } catch {
      return '';
    }
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let result = '';
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        result += decoder.decode(value, { stream: true });
        if (result.includes('\n\n') && result.includes('"result"')) {
          break;
        }
      }
    }
  } catch {
    // ignore stream read error / abort
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel error
    }
  }
  return result.slice(0, maxBytes);
}

async function fetchMcpToolsList(
  endpointUrl: string,
  sessionId: string | null,
  timeoutMs = 2500
): Promise<{ tools: McpProbeToolInfo[]; toolsError: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
  };

  try {
    // Best-effort initialized notification required by strict MCP Streamable HTTP servers
    await fetch(endpointUrl, {
      method: 'POST',
      headers: baseHeaders,
      redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: controller.signal,
    }).then((r) => r.body?.cancel().catch(() => {})).catch(() => {});

    const response = await fetch(endpointUrl, {
      method: 'POST',
      headers: baseHeaders,
      redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      signal: controller.signal,
    });
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => {});
      return { tools: [], toolsError: `tools/list returned HTTP ${response.status}` };
    }
    const text = await readBoundedText(response);
    const parsed = parseJsonRpcPayload(text);
    if (!parsed) {
      return { tools: [], toolsError: 'tools/list returned an unreadable payload.' };
    }
    if (isPlainRecord(parsed.error)) {
      return { tools: [], toolsError: String(parsed.error.message || 'tools/list returned an RPC error.') };
    }
    return { tools: extractToolsList(parsed), toolsError: null };
  } catch (err: any) {
    const msg = err?.name === 'AbortError' ? 'tools/list timed out' : String(err?.message || 'tools/list failed');
    return { tools: [], toolsError: msg.slice(0, 160) };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeMcpHttpEndpoint(rawUrl: string): Promise<McpProbeResult> {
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
        redirect: 'manual',
        ...(isSse ? {} : { body: initPayload }),
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      lastStatus = response.status;

      if (response.status >= 200 && response.status < 300) {
        let protocolVersion: string | null = null;
        let serverInfo: { name: string; version: string | null } | null = null;
        let tools: McpProbeToolInfo[] = [];
        let toolsError: string | null = null;

        if (isSse) {
          await response.body?.cancel().catch(() => {});
          toolsError = 'SSE endpoint reachable; switch to /mcp (Streamable HTTP) to list tools inline.';
        } else {
          const sessionId =
            response.headers.get('mcp-session-id') || response.headers.get('Mcp-Session-Id');
          const text = await readBoundedText(response);
          const parsed = parseJsonRpcPayload(text);
          const result = isPlainRecord(parsed?.result) ? parsed.result : null;
          if (typeof result?.protocolVersion === 'string') {
            protocolVersion = result.protocolVersion;
          }
          if (isPlainRecord(result?.serverInfo) && typeof result.serverInfo.name === 'string') {
            serverInfo = {
              name: result.serverInfo.name.slice(0, 128),
              version:
                typeof result.serverInfo.version === 'string'
                  ? result.serverInfo.version.slice(0, 64)
                  : null,
            };
          }
          const toolsResp = await fetchMcpToolsList(candidate, sessionId);
          tools = toolsResp.tools;
          toolsError = toolsResp.toolsError;
        }

        const toolsSuffix = tools.length > 0 ? `, ${tools.length} tools` : '';
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          probedUrl: candidate,
          transportDetected: isSse ? 'sse' : 'http',
          message: `MCP endpoint responded HTTP ${response.status} (${latencyMs}ms${toolsSuffix}) at ${candidate}.`,
          protocolVersion,
          serverInfo,
          tools,
          toolsError,
        };
      }

      await response.body?.cancel().catch(() => {});
      if ([400, 405, 406].includes(response.status)) {
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          probedUrl: candidate,
          transportDetected: isSse ? 'sse' : 'http',
          message: `MCP endpoint listening (HTTP ${response.status}, ${latencyMs}ms) at ${candidate}.`,
          protocolVersion: null,
          serverInfo: null,
          tools: [],
          toolsError: `Endpoint returned HTTP ${response.status} to initialize; tools/list skipped.`,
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
          protocolVersion: null,
          serverInfo: null,
          tools: [],
          toolsError: 'Authentication required to inspect tools/list.',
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
    protocolVersion: null,
    serverInfo: null,
    tools: [],
    toolsError: null,
  };
}

function buildEverosMcpEntry(url: string): Record<string, any> {
  const isSse = url.replace(/\/+$/, '').endsWith('/sse');
  return {
    id: 'mcp-everos',
    name: 'everos',
    description: 'Shared EverOS persistent memory & hybrid mRAG tools over HTTP/SSE.',
    transport: isSse ? 'sse' : 'http',
    url,
    enabled: true,
    category: 'Memory & Knowledge',
  };
}

const EVEROS_USER_ID_BY_AGENT: Record<string, string> = {
  'hermes-agent': 'hermes',
  hermes: 'hermes',
  zeroclaw: 'zeroclaw',
  openclaw: 'openclaw',
  picoclaw: 'picoclaw',
};

function buildEverosStdioMcpEntry(
  command = 'everos-mcp',
  args: string[] = [],
  agentId?: string
): Record<string, any> {
  const baseUrl =
    (process.env.EVEROS_BASE_URL || process.env.EVEROS_URL || process.env.EVEROS_ENDPOINT || 'http://everos:8888').trim() ||
    'http://everos:8888';
  const normalizedAgent = String(agentId || '').trim().toLowerCase();
  const userId = EVEROS_USER_ID_BY_AGENT[normalizedAgent] || '';
  return {
    id: 'mcp-everos',
    name: 'everos',
    description: 'Shared EverOS persistent memory & hybrid mRAG tools via in-container stdio everos-mcp.',
    transport: 'stdio',
    command,
    args,
    env: {
      EVEROS_BASE_URL: baseUrl,
      ...(userId ? { EVEROS_USER_ID: userId } : {}),
      EVEROS_MCP_TRANSPORT: 'stdio',
    },
    enabled: true,
    category: 'Memory & Knowledge',
  };
}

function upsertEverosMcpServer(list: Record<string, any>[], entry: Record<string, any>): Record<string, any>[] {
  const next = list.filter(
    (item) =>
      !(
        isPlainRecord(item) &&
        (item.id === 'mcp-everos' ||
          item.name === 'everos' ||
          item.name === 'everos-mcp')
      )
  );
  next.push(entry);
  return next;
}

export interface McpStdioProbeAgentResult {
  agentId: string;
  containerName: string | null;
  containerRunning: boolean;
  reachable: boolean;
  latencyMs: number;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  tools: McpProbeToolInfo[];
  toolsError: string | null;
  message: string;
  error: string | null;
}

export type ValidatedStdioProbePayload =
  | {
      ok: true;
      agentId: string;
      command: string;
      args: string[];
      timeoutMs: number;
    }
  | {
      ok: false;
      error: string;
    };

export function validateMcpStdioProbePayload(body: unknown): ValidatedStdioProbePayload {
  if (!isPlainRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const rawAgent = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : 'all';
  if (rawAgent !== 'all' && !isSupportedAgentId(rawAgent)) {
    return { ok: false, error: "Unsupported agentId. Use one of the 4 agents or 'all'." };
  }

  const rawCommand =
    typeof body.command === 'string' && body.command.trim() ? body.command.trim() : 'everos-mcp';
  if (!/^[a-zA-Z0-9._:/-]+$/.test(rawCommand) || rawCommand.includes('..') || rawCommand.startsWith('-')) {
    return { ok: false, error: 'Invalid stdio command.' };
  }

  const args: string[] = [];
  if (body.args !== undefined && body.args !== null) {
    if (!Array.isArray(body.args) || body.args.length > MAX_ARGS) {
      return { ok: false, error: 'args must be an array of strings.' };
    }
    for (const item of body.args) {
      if (typeof item !== 'string' || item.length > MAX_ARG_LEN || SHELL_META_RE.test(item)) {
        return { ok: false, error: 'Invalid stdio argument.' };
      }
      args.push(item);
    }
  }

  const parsedTimeout = Number(body.timeoutMs ?? 4000);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.max(1000, Math.min(10000, Math.round(parsedTimeout)))
    : 4000;

  return { ok: true, agentId: rawAgent, command: rawCommand, args, timeoutMs };
}

export function buildStdioMcpProbeStdin(): string {
  const messages = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'clawdock-stdio-probe', version: '1.0.0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ];
  return `${messages.map((m) => JSON.stringify(m)).join('\n')}\n`;
}

export function parseStdioMcpProbeStdout(rawStdout: string): {
  reachable: boolean;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  tools: McpProbeToolInfo[];
  toolsError: string | null;
} {
  let reachable = false;
  let protocolVersion: string | null = null;
  let serverInfo: { name: string; version: string | null } | null = null;
  let tools: McpProbeToolInfo[] = [];
  let toolsError: string | null = null;

  for (const rawLine of (rawStdout || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (!isPlainRecord(msg)) continue;
      if (msg.id === 1) {
        if (isPlainRecord(msg.result)) {
          reachable = true;
          if (typeof msg.result.protocolVersion === 'string') {
            protocolVersion = msg.result.protocolVersion.slice(0, 64);
          }
          if (isPlainRecord(msg.result.serverInfo) && typeof msg.result.serverInfo.name === 'string') {
            serverInfo = {
              name: msg.result.serverInfo.name.slice(0, 128),
              version:
                typeof msg.result.serverInfo.version === 'string'
                  ? msg.result.serverInfo.version.slice(0, 64)
                  : null,
            };
          }
        }
      } else if (msg.id === 2) {
        if (isPlainRecord(msg.error)) {
          toolsError = String(msg.error.message || 'tools/list returned an RPC error.').slice(0, 200);
        } else {
          tools = extractToolsList(msg);
        }
      }
    } catch {
      // skip non-JSON stdout noise before MCP server starts
    }
  }

  return { reachable, protocolVersion, serverInfo, tools, toolsError };
}

export function probeMcpStdioInContainer(
  agentId: string,
  command = 'everos-mcp',
  args: string[] = [],
  timeoutMs = 4000,
  dockerEnv?: NodeJS.ProcessEnv
): McpStdioProbeAgentResult {
  const startedAt = Date.now();
  const socketPath = resolveDockerSocketPath();
  if (!hasDockerControlChannel()) {
    return {
      agentId,
      containerName: null,
      containerRunning: false,
      reachable: false,
      latencyMs: 1,
      protocolVersion: null,
      serverInfo: null,
      tools: [],
      toolsError: null,
      message: `Docker control channel unavailable at ${socketPath}; cannot exec '${command}' inside ${agentId}.`,
      error: 'Docker daemon unreachable',
    };
  }

  const effectiveEnv = dockerEnv || getDockerExecEnv();
  const candidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
  let targetContainer: string | null = null;
  let containerRunning = false;

  for (const cand of candidates) {
    if (!isSafeContainerRef(cand)) continue;
    try {
      const insp = spawnSync('docker', ['inspect', '-f', '{{.State.Running}},{{.Name}}', cand], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: effectiveEnv,
      });
      if (insp.status === 0 && insp.stdout && insp.stdout.trim()) {
        const [runningFlag = '', rawName = ''] = insp.stdout.trim().split(',');
        const cleanName = rawName.trim().replace(/^\//, '') || cand;
        targetContainer = cleanName;
        containerRunning = runningFlag.trim().toLowerCase() === 'true';
        if (containerRunning) break;
      }
    } catch {
      // continue checking remaining container candidates
    }
  }

  if (!targetContainer || !containerRunning || !isSafeContainerRef(targetContainer)) {
    return {
      agentId,
      containerName: targetContainer,
      containerRunning: false,
      reachable: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      protocolVersion: null,
      serverInfo: null,
      tools: [],
      toolsError: null,
      message: `Container for '${agentId}' is not running; start it before probing '${command}' over stdio.`,
      error: 'Container offline',
    };
  }

  const stdinPayload = buildStdioMcpProbeStdin();
  try {
    const execRes = spawnSync('docker', ['exec', '-i', targetContainer, command, ...args], {
      input: stdinPayload,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: effectiveEnv,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);

    if ((execRes.error as any)?.code === 'ETIMEDOUT') {
      return {
        agentId,
        containerName: targetContainer,
        containerRunning: true,
        reachable: false,
        latencyMs,
        protocolVersion: null,
        serverInfo: null,
        tools: [],
        toolsError: 'Stdio probe timed out awaiting JSON-RPC response.',
        message: `Timed out running '${command}' inside ${targetContainer} after ${timeoutMs}ms.`,
        error: 'Timed out',
      };
    }

    const parsed = parseStdioMcpProbeStdout(execRes.stdout || '');
    if (parsed.reachable) {
      const suffix = parsed.tools.length > 0 ? `, ${parsed.tools.length} tools` : '';
      return {
        agentId,
        containerName: targetContainer,
        containerRunning: true,
        reachable: true,
        latencyMs,
        protocolVersion: parsed.protocolVersion,
        serverInfo: parsed.serverInfo,
        tools: parsed.tools,
        toolsError: parsed.toolsError,
        message: `Stdio handshake succeeded inside ${targetContainer} (${latencyMs}ms${suffix}).`,
        error: null,
      };
    }

    const errText = ((execRes.stderr || execRes.stdout || `Process exited with code ${execRes.status ?? 1}`).trim()).slice(0, 240);
    return {
      agentId,
      containerName: targetContainer,
      containerRunning: true,
      reachable: false,
      latencyMs,
      protocolVersion: parsed.protocolVersion,
      serverInfo: parsed.serverInfo,
      tools: parsed.tools,
      toolsError: parsed.toolsError,
      message: `Command '${command}' inside ${targetContainer} did not complete MCP initialize handshake.`,
      error: errText,
    };
  } catch (err: any) {
    return {
      agentId,
      containerName: targetContainer,
      containerRunning: true,
      reachable: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      protocolVersion: null,
      serverInfo: null,
      tools: [],
      toolsError: null,
      message: `Failed to probe '${command}' inside ${targetContainer}.`,
      error: String(err?.message || err || 'Unknown error').slice(0, 200),
    };
  }
}

const SAFE_TOOL_NAME_RE = /^[A-Za-z0-9._:/-]{1,128}$/;

export type ValidatedMcpToolCallPayload =
  | {
      ok: true;
      agentId: string;
      transport: 'stdio' | 'http';
      command: string;
      args: string[];
      url: string;
      toolName: string;
      toolArgs: Record<string, any>;
      timeoutMs: number;
      requestId: number;
    }
  | { ok: false; error: string };

export interface McpToolCallResult {
  success: boolean;
  reachable: boolean;
  isError: boolean;
  transport: 'stdio' | 'http';
  agentId: string;
  containerName: string | null;
  containerRunning: boolean;
  httpStatus: number | null;
  latencyMs: number;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  rpcRequest: Record<string, any>;
  rpcResponse: Record<string, any> | null;
  rawStdout: string;
  rawStderr: string;
  message: string;
  error: string | null;
}

export function validateMcpToolCallPayload(body: unknown): ValidatedMcpToolCallPayload {
  if (!isPlainRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const rawAgent = typeof body.agentId === 'string' ? body.agentId.trim() : 'hermes-agent';
  if (rawAgent !== 'all' && !isSupportedAgentId(rawAgent)) {
    return { ok: false, error: "Unsupported agentId. Use hermes-agent, zeroclaw, openclaw, picoclaw, or 'all'." };
  }

  const rawTransport = typeof body.transport === 'string' ? body.transport.trim().toLowerCase() : 'stdio';
  const transport: 'stdio' | 'http' = rawTransport === 'http' || rawTransport === 'sse' ? 'http' : 'stdio';

  const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
  if (!SAFE_TOOL_NAME_RE.test(toolName) || toolName.includes('..')) {
    return { ok: false, error: 'Invalid or missing toolName.' };
  }

  const rawArgsObj = body.arguments ?? {};
  if (!isPlainRecord(rawArgsObj)) {
    return { ok: false, error: 'arguments must be a JSON object.' };
  }
  const toolArgs = stripUnsafeKeys(rawArgsObj);
  try {
    if (JSON.stringify(toolArgs).length > 64000) {
      return { ok: false, error: 'Tool arguments payload exceeds 64 KB limit.' };
    }
  } catch {
    return { ok: false, error: 'Tool arguments must be JSON-serializable.' };
  }

  let command = 'everos-mcp';
  const args: string[] = [];
  let url = '';

  if (transport === 'stdio') {
    const rawCommand = typeof body.command === 'string' && body.command.trim() ? body.command.trim() : 'everos-mcp';
    if (!/^[a-zA-Z0-9._:/-]+$/.test(rawCommand) || rawCommand.includes('..') || rawCommand.startsWith('-')) {
      return { ok: false, error: 'Invalid stdio command.' };
    }
    command = rawCommand;
    if (body.args !== undefined) {
      if (!Array.isArray(body.args) || body.args.length > MAX_ARGS) {
        return { ok: false, error: 'args must be an array of strings.' };
      }
      for (const item of body.args) {
        if (typeof item !== 'string' || item.length > MAX_ARG_LEN || SHELL_META_RE.test(item)) {
          return { ok: false, error: 'Invalid stdio argument.' };
        }
        args.push(item);
      }
    }
  } else {
    url = typeof body.url === 'string' ? body.url.trim() : '';
    const urlCheck = validateMcpProbeUrl(url);
    if (!urlCheck.ok && 'error' in urlCheck) {
      return { ok: false, error: urlCheck.error };
    }
  }

  const parsedTimeout = Number(body.timeoutMs ?? 6000);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.max(1000, Math.min(15000, Math.round(parsedTimeout)))
    : 6000;

  const parsedReqId = Number(body.requestId ?? 2);
  const requestId = Number.isInteger(parsedReqId) && parsedReqId >= 2 && parsedReqId <= 999999 ? parsedReqId : 2;

  return { ok: true, agentId: rawAgent, transport, command, args, url, toolName, toolArgs, timeoutMs, requestId };
}

export function buildStdioMcpToolCallStdin(
  toolName: string,
  toolArgs: Record<string, any>,
  requestId = 2
): { stdin: string; rpcRequest: Record<string, any> } {
  const initReq = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'clawdock-tool-inspector', version: '1.0.0' },
    },
  };
  const notifyReq = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const rpcRequest = {
    jsonrpc: '2.0',
    id: requestId,
    method: 'tools/call',
    params: { name: toolName, arguments: toolArgs },
  };
  return {
    stdin: `${[initReq, notifyReq, rpcRequest].map((m) => JSON.stringify(m)).join('\n')}\n`,
    rpcRequest,
  };
}

export function parseStdioMcpToolCallStdout(
  rawStdout: string,
  requestId = 2
): {
  reachable: boolean;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string | null } | null;
  rpcResponse: Record<string, any> | null;
} {
  let reachable = false;
  let protocolVersion: string | null = null;
  let serverInfo: { name: string; version: string | null } | null = null;
  let rpcResponse: Record<string, any> | null = null;

  for (const rawLine of (rawStdout || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (!isPlainRecord(msg)) continue;
      if (msg.id === 1 && isPlainRecord(msg.result)) {
        reachable = true;
        if (typeof msg.result.protocolVersion === 'string') {
          protocolVersion = msg.result.protocolVersion.slice(0, 64);
        }
        if (isPlainRecord(msg.result.serverInfo) && typeof msg.result.serverInfo.name === 'string') {
          serverInfo = {
            name: msg.result.serverInfo.name.slice(0, 128),
            version: typeof msg.result.serverInfo.version === 'string' ? msg.result.serverInfo.version.slice(0, 64) : null,
          };
        }
      } else if (msg.id === requestId || (msg.id !== 1 && ('result' in msg || 'error' in msg))) {
        rpcResponse = msg;
      }
    } catch {
      // ignore non-JSON noise
    }
  }

  return { reachable, protocolVersion, serverInfo, rpcResponse };
}

export function callMcpToolStdioInContainer(
  payload: Extract<ValidatedMcpToolCallPayload, { ok: true }>,
  dockerEnv?: NodeJS.ProcessEnv
): McpToolCallResult {
  const startedAt = Date.now();
  const { stdin, rpcRequest } = buildStdioMcpToolCallStdin(payload.toolName, payload.toolArgs, payload.requestId);
  const socketPath = resolveDockerSocketPath();

  if (!hasDockerControlChannel()) {
    return {
      success: false,
      reachable: false,
      isError: true,
      transport: 'stdio',
      agentId: payload.agentId,
      containerName: null,
      containerRunning: false,
      httpStatus: null,
      latencyMs: 1,
      protocolVersion: null,
      serverInfo: null,
      rpcRequest,
      rpcResponse: null,
      rawStdout: '',
      rawStderr: '',
      message: `Docker control channel unavailable at ${socketPath}; cannot execute '${payload.toolName}' inside ${payload.agentId}.`,
      error: 'Docker daemon unreachable',
    };
  }

  const effectiveEnv = dockerEnv || getDockerExecEnv();
  const candidates = AGENT_CONTAINER_MAPPING[payload.agentId] || [payload.agentId];
  let targetContainer: string | null = null;
  let containerRunning = false;

  for (const cand of candidates) {
    if (!isSafeContainerRef(cand)) continue;
    try {
      const insp = spawnSync('docker', ['inspect', '-f', '{{.State.Running}},{{.Name}}', cand], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: effectiveEnv,
      });
      if (insp.status === 0 && insp.stdout && insp.stdout.trim()) {
        const [runningFlag = '', rawName = ''] = insp.stdout.trim().split(',');
        targetContainer = rawName.trim().replace(/^\//, '') || cand;
        containerRunning = runningFlag.trim().toLowerCase() === 'true';
        if (containerRunning) break;
      }
    } catch {
      // continue checking remaining container candidates
    }
  }

  if (!targetContainer || !containerRunning || !isSafeContainerRef(targetContainer)) {
    return {
      success: false,
      reachable: false,
      isError: true,
      transport: 'stdio',
      agentId: payload.agentId,
      containerName: targetContainer,
      containerRunning: false,
      httpStatus: null,
      latencyMs: Math.max(1, Date.now() - startedAt),
      protocolVersion: null,
      serverInfo: null,
      rpcRequest,
      rpcResponse: null,
      rawStdout: '',
      rawStderr: '',
      message: `Container for '${payload.agentId}' is not running; start it before calling '${payload.toolName}' over stdio.`,
      error: 'Container offline',
    };
  }

  try {
    const execRes = spawnSync('docker', ['exec', '-i', targetContainer, payload.command, ...payload.args], {
      input: stdin,
      encoding: 'utf8',
      timeout: payload.timeoutMs,
      maxBuffer: 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: effectiveEnv,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const rawStdout = (execRes.stdout || '').slice(0, 65536);
    const rawStderr = (execRes.stderr || '').slice(0, 4096);

    if ((execRes.error as any)?.code === 'ETIMEDOUT') {
      return {
        success: false,
        reachable: false,
        isError: true,
        transport: 'stdio',
        agentId: payload.agentId,
        containerName: targetContainer,
        containerRunning: true,
        httpStatus: null,
        latencyMs,
        protocolVersion: null,
        serverInfo: null,
        rpcRequest,
        rpcResponse: null,
        rawStdout,
        rawStderr,
        message: `Timed out executing '${payload.toolName}' via '${payload.command}' inside ${targetContainer} after ${payload.timeoutMs}ms.`,
        error: 'Timed out',
      };
    }

    const parsed = parseStdioMcpToolCallStdout(rawStdout, payload.requestId);
    const hasRpcError = isPlainRecord(parsed.rpcResponse?.error);
    const hasResultIsError = Boolean(isPlainRecord(parsed.rpcResponse?.result) && parsed.rpcResponse?.result?.isError);
    const isError = !parsed.reachable || !parsed.rpcResponse || hasRpcError || hasResultIsError;

    const message = parsed.reachable && parsed.rpcResponse
      ? hasRpcError
        ? `MCP tool '${payload.toolName}' returned JSON-RPC error (${latencyMs}ms).`
        : hasResultIsError
          ? `MCP tool '${payload.toolName}' executed with isError=true (${latencyMs}ms).`
          : `MCP tool '${payload.toolName}' succeeded inside ${targetContainer} (${latencyMs}ms).`
      : parsed.reachable
        ? `Handshake succeeded inside ${targetContainer}, but no JSON-RPC response was emitted for '${payload.toolName}'.`
        : `Command '${payload.command}' inside ${targetContainer} did not complete MCP initialize handshake.`;

    const error = parsed.reachable && parsed.rpcResponse
      ? hasRpcError
        ? String(parsed.rpcResponse.error?.message || 'JSON-RPC error').slice(0, 240)
        : null
      : (rawStderr.trim() || rawStdout.trim() || `Process exited with code ${execRes.status ?? 1}`).slice(0, 240);

    return {
      success: Boolean(parsed.reachable && parsed.rpcResponse),
      reachable: parsed.reachable,
      isError,
      transport: 'stdio',
      agentId: payload.agentId,
      containerName: targetContainer,
      containerRunning: true,
      httpStatus: null,
      latencyMs,
      protocolVersion: parsed.protocolVersion,
      serverInfo: parsed.serverInfo,
      rpcRequest,
      rpcResponse: parsed.rpcResponse,
      rawStdout,
      rawStderr,
      message,
      error,
    };
  } catch (err: any) {
    return {
      success: false,
      reachable: false,
      isError: true,
      transport: 'stdio',
      agentId: payload.agentId,
      containerName: targetContainer,
      containerRunning: true,
      httpStatus: null,
      latencyMs: Math.max(1, Date.now() - startedAt),
      protocolVersion: null,
      serverInfo: null,
      rpcRequest,
      rpcResponse: null,
      rawStdout: '',
      rawStderr: '',
      message: `Failed to execute '${payload.toolName}' inside ${targetContainer}.`,
      error: String(err?.message || err || 'Unknown error').slice(0, 200),
    };
  }
}

export async function callMcpToolHttp(
  payload: Extract<ValidatedMcpToolCallPayload, { ok: true }>
): Promise<McpToolCallResult> {
  const startedAt = Date.now();
  const rpcRequest = {
    jsonrpc: '2.0',
    id: payload.requestId,
    method: 'tools/call',
    params: { name: payload.toolName, arguments: payload.toolArgs },
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), payload.timeoutMs);

  try {
    const initHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const initRes = await fetch(payload.url, {
      method: 'POST',
      headers: initHeaders,
      redirect: 'manual',
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'clawdock-tool-inspector', version: '1.0.0' },
        },
      }),
      signal: controller.signal,
    });
    const initText = await readBoundedText(initRes);
    const initParsed = parseJsonRpcPayload(initText);
    const sessionId = initRes.headers.get('mcp-session-id');

    if (!initRes.ok || !initParsed || isPlainRecord(initParsed.error)) {
      return {
        success: false,
        reachable: false,
        isError: true,
        transport: 'http',
        agentId: payload.agentId,
        containerName: null,
        containerRunning: false,
        httpStatus: initRes.status,
        latencyMs: Math.max(1, Date.now() - startedAt),
        protocolVersion: null,
        serverInfo: null,
        rpcRequest,
        rpcResponse: initParsed,
        rawStdout: initText.slice(0, 16384),
        rawStderr: '',
        message: `MCP initialize failed at ${payload.url} (HTTP ${initRes.status}).`,
        error: isPlainRecord(initParsed?.error)
          ? String(initParsed.error.message || 'Initialize RPC error').slice(0, 240)
          : `HTTP ${initRes.status}`,
      };
    }

    const reqHeaders: Record<string, string> = { ...initHeaders };
    if (sessionId) reqHeaders['mcp-session-id'] = sessionId;
    const protocolVersion =
      typeof initParsed.result?.protocolVersion === 'string'
        ? initParsed.result.protocolVersion.slice(0, 64)
        : null;
    const serverInfo =
      isPlainRecord(initParsed.result?.serverInfo) && typeof initParsed.result.serverInfo.name === 'string'
        ? {
            name: initParsed.result.serverInfo.name.slice(0, 128),
            version:
              typeof initParsed.result.serverInfo.version === 'string'
                ? initParsed.result.serverInfo.version.slice(0, 64)
                : null,
          }
        : null;

    await fetch(payload.url, {
      method: 'POST',
      headers: reqHeaders,
      redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: controller.signal,
    }).catch(() => {});

    const callRes = await fetch(payload.url, {
      method: 'POST',
      headers: reqHeaders,
      redirect: 'manual',
      body: JSON.stringify(rpcRequest),
      signal: controller.signal,
    });
    const callText = await readBoundedText(callRes);
    const rpcResponse = parseJsonRpcPayload(callText);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const hasRpcError = isPlainRecord(rpcResponse?.error);
    const hasResultIsError = Boolean(isPlainRecord(rpcResponse?.result) && rpcResponse?.result?.isError);
    const okResponse = callRes.ok && Boolean(rpcResponse);

    return {
      success: okResponse,
      reachable: true,
      isError: !okResponse || hasRpcError || hasResultIsError,
      transport: 'http',
      agentId: payload.agentId,
      containerName: null,
      containerRunning: false,
      httpStatus: callRes.status,
      latencyMs,
      protocolVersion,
      serverInfo,
      rpcRequest,
      rpcResponse,
      rawStdout: callText.slice(0, 65536),
      rawStderr: '',
      message: okResponse
        ? hasRpcError
          ? `MCP tool '${payload.toolName}' returned JSON-RPC error (${latencyMs}ms).`
          : `MCP tool '${payload.toolName}' executed via ${payload.url} (${latencyMs}ms).`
        : `HTTP ${callRes.status} calling '${payload.toolName}' at ${payload.url}.`,
      error: hasRpcError
        ? String(rpcResponse?.error?.message || 'JSON-RPC error').slice(0, 240)
        : !callRes.ok
          ? `HTTP ${callRes.status}`
          : null,
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      success: false,
      reachable: false,
      isError: true,
      transport: 'http',
      agentId: payload.agentId,
      containerName: null,
      containerRunning: false,
      httpStatus: null,
      latencyMs: Math.max(1, Date.now() - startedAt),
      protocolVersion: null,
      serverInfo: null,
      rpcRequest,
      rpcResponse: null,
      rawStdout: '',
      rawStderr: '',
      message: isAbort
        ? `Timed out calling '${payload.toolName}' at ${payload.url} after ${payload.timeoutMs}ms.`
        : `Failed to call '${payload.toolName}' at ${payload.url}.`,
      error: isAbort ? 'Timed out' : String(err?.message || err || 'Network error').slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

const VALID_ASSERTION_KINDS = new Set(['not_error', 'contains_text', 'max_latency_ms', 'json_key_exists']);

export function validateInspectorPresetPayload(
  body: unknown
): { ok: true; preset: Record<string, any> } | { ok: false; error: string } {
  if (!isPlainRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) {
    return { ok: false, error: 'Preset name must be 1-80 characters.' };
  }
  const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
  if (!SAFE_TOOL_NAME_RE.test(toolName) || toolName.includes('..')) {
    return { ok: false, error: 'Invalid or missing toolName.' };
  }
  const rawAgent = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : 'hermes-agent';
  if (rawAgent !== 'all' && !isSupportedAgentId(rawAgent)) {
    return { ok: false, error: "Unsupported agentId." };
  }
  const rawTransport = typeof body.transport === 'string' ? body.transport.trim().toLowerCase() : 'stdio';
  const transport: 'stdio' | 'http' = rawTransport === 'http' || rawTransport === 'sse' ? 'http' : 'stdio';

  let command = 'everos-mcp';
  const args: string[] = [];
  let url = '';
  if (transport === 'stdio') {
    const rawCmd = typeof body.command === 'string' && body.command.trim() ? body.command.trim() : 'everos-mcp';
    if (!/^[a-zA-Z0-9._:/-]+$/.test(rawCmd) || rawCmd.includes('..') || rawCmd.startsWith('-')) {
      return { ok: false, error: 'Invalid stdio command.' };
    }
    command = rawCmd;
    if (Array.isArray(body.args)) {
      for (const item of body.args.slice(0, MAX_ARGS)) {
        if (typeof item !== 'string' || item.length > MAX_ARG_LEN || SHELL_META_RE.test(item)) {
          return { ok: false, error: 'Invalid stdio argument.' };
        }
        args.push(item);
      }
    }
  } else {
    url = typeof body.url === 'string' ? body.url.trim() : '';
    const check = validateMcpProbeUrl(url);
    if (!check.ok && 'error' in check) {
      return { ok: false, error: check.error };
    }
  }

  const rawPayloadText = typeof body.payloadText === 'string' ? body.payloadText : '{}';
  if (rawPayloadText.length > 64000) {
    return { ok: false, error: 'Payload text exceeds 64 KB limit.' };
  }
  try {
    const parsed = JSON.parse(rawPayloadText);
    if (!isPlainRecord(parsed)) {
      return { ok: false, error: 'payloadText must be a JSON object string.' };
    }
  } catch {
    return { ok: false, error: 'payloadText must be valid JSON.' };
  }

  const assertions: Record<string, any>[] = [];
  if (Array.isArray(body.assertions)) {
    for (const rawItem of body.assertions.slice(0, 12)) {
      if (!isPlainRecord(rawItem)) continue;
      const kind = typeof rawItem.kind === 'string' ? rawItem.kind.trim() : '';
      if (!VALID_ASSERTION_KINDS.has(kind)) continue;
      const value = typeof rawItem.value === 'string' ? rawItem.value.slice(0, 200) : String(rawItem.value ?? '').slice(0, 200);
      const id =
        typeof rawItem.id === 'string' && SAFE_NAME_RE.test(rawItem.id)
          ? rawItem.id
          : `a-${assertions.length + 1}`;
      assertions.push({ id, kind, value });
    }
  }

  const rawId = typeof body.id === 'string' ? body.id.trim() : '';
  const id = rawId && SAFE_NAME_RE.test(rawId) ? rawId : `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  return {
    ok: true,
    preset: {
      id,
      name,
      toolName,
      agentId: rawAgent,
      transport,
      command,
      args,
      url,
      payloadText: rawPayloadText,
      assertions,
      updatedAt: new Date().toISOString(),
    },
  };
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

  router.post('/api/mcp/probe', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const check = validateMcpProbeUrl(rawUrl);
    if (!check.ok && 'error' in check) {
      return res.status(400).json({ success: false, reachable: false, error: check.error });
    }

    const probe = await probeMcpHttpEndpoint(rawUrl);
    return res.json({
      success: true,
      ...probe,
      checkedAt: new Date().toISOString(),
    });
  });

  router.post('/api/mcp/probe-stdio', (req, res) => {
    const check = validateMcpStdioProbePayload(req.body);
    if (!check.ok && 'error' in check) {
      return res.status(400).json({ success: false, error: check.error });
    }
    const targets =
      check.agentId === 'all' ? [...SUPPORTED_EVEROS_AGENTS] : [check.agentId];
    const dockerEnv = deps.getDockerEnv ? deps.getDockerEnv() : process.env;
    const results = targets.map((agentId) =>
      probeMcpStdioInContainer(agentId, check.command, check.args, check.timeoutMs, dockerEnv)
    );
    const anyReachable = results.some((item) => item.reachable);
    return res.json({
      success: true,
      command: check.command,
      args: check.args,
      anyReachable,
      results,
      checkedAt: new Date().toISOString(),
    });
  });

  router.post('/api/mcp/call-tool', async (req, res) => {
    const check = validateMcpToolCallPayload(req.body);
    if (!check.ok && 'error' in check) {
      return res.status(400).json({ success: false, isError: true, error: check.error });
    }
    const dockerEnv = deps.getDockerEnv ? deps.getDockerEnv() : process.env;
    const calledAt = new Date().toISOString();

    if (check.agentId === 'all') {
      const startedAt = Date.now();
      const targets = [...SUPPORTED_EVEROS_AGENTS];
      const results = await Promise.all(
        targets.map((agentId) => {
          const perAgent = { ...check, agentId };
          return check.transport === 'http'
            ? callMcpToolHttp(perAgent)
            : Promise.resolve(callMcpToolStdioInContainer(perAgent, dockerEnv));
        })
      );
      const anyReachable = results.some((item) => item.reachable);
      const anyError = results.some((item) => item.isError);
      deps.log(
        anyError ? 'WARN' : 'INFO',
        'mcp-inspector',
        `tools/call ${check.toolName} (${check.transport}/all): ${results.filter((r) => !r.isError).length}/${results.length} succeeded`
      );
      return res.json({
        success: results.some((item) => item.success),
        fleetMode: true,
        anyReachable,
        isError: anyError,
        transport: check.transport,
        toolName: check.toolName,
        latencyMs: Math.max(1, Date.now() - startedAt),
        results,
        calledAt,
      });
    }

    const result =
      check.transport === 'http'
        ? await callMcpToolHttp(check)
        : callMcpToolStdioInContainer(check, dockerEnv);
    deps.log(
      result.isError ? 'WARN' : 'INFO',
      'mcp-inspector',
      `tools/call ${check.toolName} (${check.transport}/${check.agentId}): ${result.message}`
    );
    return res.json({
      ...result,
      calledAt,
    });
  });

  router.get('/api/mcp/inspector-presets', (_req, res) => {
    try {
      const persistence = deps.loadPersistence();
      const list = Array.isArray(persistence.mcpInspectorPresets)
        ? persistence.mcpInspectorPresets
        : [];
      return res.json({ success: true, presets: list });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load inspector presets.' });
    }
  });

  router.post('/api/mcp/inspector-presets', (req, res) => {
    const validated = validateInspectorPresetPayload(req.body);
    if (!validated.ok && 'error' in validated) {
      return res.status(400).json({ success: false, error: validated.error });
    }
    try {
      const persistence = deps.loadPersistence();
      const existing = Array.isArray(persistence.mcpInspectorPresets)
        ? (persistence.mcpInspectorPresets as Record<string, any>[])
        : [];
      const next = [validated.preset, ...existing.filter((p) => p?.id !== validated.preset.id)].slice(0, 50);
      persistence.mcpInspectorPresets = next;
      deps.savePersistence(persistence, 'mcp_inspector_preset_save');
      return res.json({ success: true, preset: validated.preset, presets: next });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save inspector preset.' });
    }
  });

  router.delete('/api/mcp/inspector-presets/:id', (req, res) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!SAFE_NAME_RE.test(rawId)) {
      return res.status(400).json({ success: false, error: 'Invalid preset id.' });
    }
    try {
      const persistence = deps.loadPersistence();
      const existing = Array.isArray(persistence.mcpInspectorPresets)
        ? (persistence.mcpInspectorPresets as Record<string, any>[])
        : [];
      const next = existing.filter((p) => p?.id !== rawId);
      persistence.mcpInspectorPresets = next;
      deps.savePersistence(persistence, 'mcp_inspector_preset_delete');
      return res.json({ success: true, presets: next });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to delete inspector preset.' });
    }
  });

  router.post('/api/mcp/sync-everos', (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const explicitUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const requestedTransport =
      typeof body.transport === 'string' && body.transport.trim()
        ? body.transport.trim().toLowerCase()
        : explicitUrl
          ? 'http'
          : (process.env.EVEROS_MCP_TRANSPORT || 'stdio').trim().toLowerCase();

    if (requestedTransport === 'stdio') {
      const command =
        typeof body.command === 'string' && body.command.trim() ? body.command.trim() : 'everos-mcp';
      if (!/^[a-zA-Z0-9._:/-]+$/.test(command)) {
        return res.status(400).json({ success: false, error: 'Invalid stdio command.' });
      }
      const args = Array.isArray(body.args)
        ? body.args.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
      try {
        const persistence = deps.loadPersistence();
        if (!isPlainRecord(persistence.configs)) {
          persistence.configs = {};
        }
        const updatedAgents: string[] = [];

        for (const agentId of SUPPORTED_EVEROS_AGENTS) {
          if (!isPlainRecord(persistence.configs[agentId])) {
            persistence.configs[agentId] = { mcpServers: [] };
          }
          const existing = Array.isArray(persistence.configs[agentId].mcpServers)
            ? (persistence.configs[agentId].mcpServers as Record<string, any>[])
            : [];
          const entry = buildEverosStdioMcpEntry(command, args, agentId);
          persistence.configs[agentId].mcpServers = upsertEverosMcpServer(existing, {
            ...entry,
            args: [...entry.args],
            env: { ...entry.env },
          });
          updatedAgents.push(agentId);
        }

        deps.savePersistence(persistence, 'mcp_sync_everos_all');
        deps.log('INFO', 'mcp-orchestrator', `Synced everos-mcp (stdio: ${command}) to ${updatedAgents.length} agents`);
        return res.json({
          success: true,
          transport: 'stdio',
          command,
          args,
          updatedAgents,
          message: `Synced everos-mcp (stdio: ${command}) to ${updatedAgents.join(', ')}.`,
        });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || 'Failed to sync everos-mcp stdio config.' });
      }
    }

    const rawUrl = explicitUrl || (process.env.EVEROS_MCP_URL || DEFAULT_EVEROS_MCP_URL).trim();

    const check = validateMcpProbeUrl(rawUrl);
    if (!check.ok && 'error' in check) {
      return res.status(400).json({ success: false, error: check.error });
    }

    try {
      const persistence = deps.loadPersistence();
      if (!isPlainRecord(persistence.configs)) {
        persistence.configs = {};
      }
      const entry = buildEverosMcpEntry(rawUrl);
      const updatedAgents: string[] = [];

      for (const agentId of SUPPORTED_EVEROS_AGENTS) {
        if (!isPlainRecord(persistence.configs[agentId])) {
          persistence.configs[agentId] = { mcpServers: [] };
        }
        const existing = Array.isArray(persistence.configs[agentId].mcpServers)
          ? (persistence.configs[agentId].mcpServers as Record<string, any>[])
          : [];
        persistence.configs[agentId].mcpServers = upsertEverosMcpServer(existing, { ...entry });
        updatedAgents.push(agentId);
      }

      deps.savePersistence(persistence, 'mcp_sync_everos_all');
      deps.log('INFO', 'mcp-orchestrator', `Synced everos-mcp (${rawUrl}) to ${updatedAgents.length} agents`);
      return res.json({
        success: true,
        url: rawUrl,
        transport: entry.transport,
        updatedAgents,
        message: `Synced everos-mcp (${rawUrl}) to ${updatedAgents.join(', ')}.`,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to sync everos-mcp URL.' });
    }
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
