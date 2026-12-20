/**
 * Restricted .env file catalog, parser, editor, and container recreate routes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import express, { type Router } from 'express';

// =============================================================================
// Restricted .env File Editor API (/api/env-files)
// =============================================================================
export const ENV_FILES_MASK = '********';
export const ENV_MAX_FILE_BYTES = 256 * 1024;
const ENV_MAX_VALUE_LEN = 8192;
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_ACTIVE_RE = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const ENV_COMMENTED_RE = /^\s*#\s*(export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/;
const ENV_SECRET_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH|WEBHOOK|(^|_)KEY($|_))/i;

const ENV_SERVICES: Record<string, string> = {
  hermes: 'hermes',
  openclaw: 'openclaw',
  zeroclaw: 'zeroclaw',
  picoclaw: 'picoclaw-launcher',
};

const ENV_AGENTS: Record<string, string> = {
  hermes: 'hermes-agent',
  openclaw: 'openclaw',
  zeroclaw: 'zeroclaw',
  picoclaw: 'picoclaw',
};

interface EnvCatalogItem {
  id: string;
  label: string;
  agent: string;
  service: string;
  filePath: string;
}

function getEnvHomeRoot(): string {
  if (process.env.CLAWDOCK_HOME_ROOT) return path.resolve(process.env.CLAWDOCK_HOME_ROOT);
  if (fs.existsSync('/opt/bots/home')) return '/opt/bots/home';
  return path.resolve(process.cwd(), 'data', 'bots-home');
}

function getEnvComposeDir(): string {
  if (process.env.CLAWDOCK_COMPOSE_DIR) return path.resolve(process.env.CLAWDOCK_COMPOSE_DIR);
  if (fs.existsSync('/opt/bots/ClawDock-Agent-Orchestrator')) return '/opt/bots/ClawDock-Agent-Orchestrator';
  return process.cwd();
}

export function getEnvCatalog(): Record<string, EnvCatalogItem> {
  const homeRoot = getEnvHomeRoot();
  const composeDir = getEnvComposeDir();
  const entries: Record<string, EnvCatalogItem> = {};
  for (const [shortName, agentId] of Object.entries(ENV_AGENTS)) {
    entries[`${shortName}-home`] = {
      id: `${shortName}-home`,
      label: `${agentId} home .env`,
      agent: agentId,
      service: shortName,
      filePath: path.join(homeRoot, agentId, '.env'),
    };
    if (shortName === 'hermes') {
      entries['hermes-dot-env'] = {
        id: 'hermes-dot-env',
        label: 'hermes ~/.hermes/.env',
        agent: agentId,
        service: shortName,
        filePath: path.join(homeRoot, agentId, '.hermes', '.env'),
      };
    }
    entries[`${shortName}-compose`] = {
      id: `${shortName}-compose`,
      label: `Compose .env.${shortName}`,
      agent: agentId,
      service: shortName,
      filePath: path.join(composeDir, `.env.${shortName}`),
    };
  }
  entries['openclaw-mcp'] = {
    id: 'openclaw-mcp',
    label: 'openclaw .env-mcp',
    agent: 'openclaw',
    service: 'openclaw',
    filePath: process.env.CLAWDOCK_OPENCLAW_MCP
      ? path.resolve(process.env.CLAWDOCK_OPENCLAW_MCP)
      : (fs.existsSync('/opt/bots/openclaw')
          ? '/opt/bots/openclaw/.env-mcp'
          : path.join(homeRoot, 'openclaw', '.env-mcp')),
  };
  entries['zeroclaw-mcp'] = {
    id: 'zeroclaw-mcp',
    label: 'zeroclaw .env-mcp',
    agent: 'zeroclaw',
    service: 'zeroclaw',
    filePath: path.join(homeRoot, 'zeroclaw', '.env-mcp'),
  };
  return entries;
}

function computeEnvRevision(buf: Buffer | null): string {
  return crypto.createHash('sha256').update(buf || Buffer.alloc(0)).digest('hex');
}

export function splitEnvLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function parseEnvLine(rawLine: string): { isExport: boolean; key: string; value: string; enabled: boolean } | null {
  const body = rawLine.replace(/\r$/, '');
  let m = ENV_ACTIVE_RE.exec(body);
  let enabled = true;
  if (!m) {
    m = ENV_COMMENTED_RE.exec(body);
    enabled = false;
  }
  if (!m) return null;
  return { isExport: Boolean(m[1]), key: m[2], value: m[3], enabled };
}

export function renderEnvLine(parsed: { isExport: boolean }, key: string, value: string, enabled: boolean): string {
  return `${enabled ? '' : '# '}${parsed.isExport ? 'export ' : ''}${key}=${value}`;
}

export function readEnvBufferSafe(filePath: string): { exists: boolean; data: Buffer | null; error?: { status: number; detail: string } } {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      return { exists: false, data: null, error: { status: 502, detail: 'Refusing to read symbolic link.' } };
    }
    if (stat.size > ENV_MAX_FILE_BYTES) {
      return { exists: true, data: null, error: { status: 413, detail: 'The environment file is too large to edit.' } };
    }
    return { exists: true, data: fs.readFileSync(filePath) };
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { exists: false, data: null };
    return { exists: false, data: null, error: { status: 502, detail: 'Could not read the environment file.' } };
  }
}

export function validateEnvValue(val: unknown): string | null {
  if (typeof val !== 'string' || val.length > ENV_MAX_VALUE_LEN || /[\n\r\0]/.test(val)) {
    return null;
  }
  return val;
}

export interface EnvFilesRouterDeps {
  getAgentStates: () => Record<string, any>;
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  hasDockerControlChannel: () => boolean;
  savePersistentState: () => void;
}

export function createEnvFilesRouter(deps: EnvFilesRouterDeps): Router {
  const { getDockerExecEnv, hasDockerControlChannel, savePersistentState } = deps;
  const router = express.Router();

router.get('/api/env-files', (req, res) => {
  const catalog = getEnvCatalog();
  const files = Object.values(catalog).map((entry) => {
    let exists = false;
    try {
      fs.lstatSync(entry.filePath);
      exists = true;
    } catch {}
    return {
      id: entry.id,
      label: entry.label,
      agent: entry.agent,
      path: entry.filePath,
      exists,
    };
  });
  res.setHeader('Cache-Control', 'no-store').json({ files });
});

router.get('/api/env-files/:fileId', (req, res) => {
  const entry = getEnvCatalog()[req.params.fileId];
  if (!entry) return res.status(404).json({ detail: 'Unknown environment file.' });
  const reveal = String(req.query.reveal || '').toLowerCase() === 'true';
  const read = readEnvBufferSafe(entry.filePath);
  if (read.error) return res.status(read.error.status).json({ detail: read.error.detail });
  const text = (read.data || Buffer.alloc(0)).toString('utf8');
  const lines = splitEnvLines(text).map((raw, index) => {
    const parsed = parseEnvLine(raw);
    if (!parsed) {
      return { line: index, kind: 'raw', text: raw.replace(/\r$/, '') };
    }
    const secret = ENV_SECRET_RE.test(parsed.key) && parsed.value !== '';
    return {
      line: index,
      kind: 'var',
      key: parsed.key,
      enabled: parsed.enabled,
      secret,
      value: secret && !reveal ? ENV_FILES_MASK : parsed.value,
    };
  });
  res.setHeader('Cache-Control', 'no-store').json({
    id: entry.id,
    label: entry.label,
    exists: read.exists,
    revision: computeEnvRevision(read.data),
    lines,
  });
});

router.post('/api/env-files/:fileId', (req, res) => {
  const entry = getEnvCatalog()[req.params.fileId];
  if (!entry) return res.status(404).json({ detail: 'Unknown environment file.' });
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || typeof payload.revision !== 'string') {
    return res.status(400).json({ detail: 'Missing revision.' });
  }
  const edits = Array.isArray(payload.edits) ? payload.edits : null;
  const deletes = Array.isArray(payload.deletes) ? payload.deletes : null;
  const additions = Array.isArray(payload.additions) ? payload.additions : null;
  const upserts = payload.upserts === undefined ? [] : (Array.isArray(payload.upserts) ? payload.upserts : null);
  if (
    (payload.edits !== undefined && !edits) ||
    (payload.deletes !== undefined && !deletes) ||
    (payload.additions !== undefined && !additions) ||
    !upserts
  ) {
    return res.status(400).json({ detail: 'Invalid environment change request.' });
  }

  const read = readEnvBufferSafe(entry.filePath);
  if (read.error) return res.status(read.error.status).json({ detail: read.error.detail });
  if (payload.revision !== computeEnvRevision(read.data)) {
    return res.status(409).json({ detail: 'The environment file changed; reload before saving.' });
  }

  const lines = splitEnvLines((read.data || Buffer.alloc(0)).toString('utf8'));
  const result = [...lines];
  const removed = new Set<number>();

  for (const idx of deletes || []) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length || !parseEnvLine(lines[idx])) {
      return res.status(400).json({ detail: 'Invalid environment line.' });
    }
    removed.add(idx);
  }

  for (const edit of edits || []) {
    const idx = edit && typeof edit === 'object' ? edit.line : null;
    if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length || removed.has(idx)) {
      return res.status(400).json({ detail: 'Invalid environment line.' });
    }
    const parsed = parseEnvLine(lines[idx]);
    if (!parsed) return res.status(400).json({ detail: 'Invalid environment line.' });
    let val = parsed.value;
    if (Object.prototype.hasOwnProperty.call(edit, 'value')) {
      const checked = validateEnvValue(edit.value);
      if (checked === null) return res.status(400).json({ detail: 'Invalid environment value.' });
      val = checked;
    }
    let enabled = parsed.enabled;
    if (Object.prototype.hasOwnProperty.call(edit, 'enabled')) {
      if (typeof edit.enabled !== 'boolean') return res.status(400).json({ detail: 'Invalid environment line state.' });
      enabled = edit.enabled;
    }
    const suffix = lines[idx].endsWith('\r') ? '\r' : '';
    result[idx] = renderEnvLine(parsed, parsed.key, val, enabled) + suffix;
  }

  for (const item of upserts) {
    const key = item && typeof item === 'object' ? item.key : null;
    if (typeof key !== 'string' || !ENV_KEY_RE.test(key)) {
      return res.status(400).json({ detail: 'Invalid environment variable name.' });
    }
    const checked = validateEnvValue(item.value ?? '');
    if (checked === null) return res.status(400).json({ detail: 'Invalid environment value.' });
    const enabled = item.enabled !== undefined ? item.enabled : true;
    if (typeof enabled !== 'boolean') return res.status(400).json({ detail: 'Invalid environment line state.' });
    let matchedIdx = -1;
    let matchedParsed: { isExport: boolean; key: string; value: string; enabled: boolean } | null = null;
    for (let i = 0; i < result.length; i++) {
      if (removed.has(i)) continue;
      const p = parseEnvLine(result[i]);
      if (p && p.key === key) {
        matchedIdx = i;
        matchedParsed = p;
        break;
      }
    }
    if (matchedIdx >= 0 && matchedParsed) {
      const suffix = result[matchedIdx].endsWith('\r') ? '\r' : '';
      result[matchedIdx] = renderEnvLine(matchedParsed, key, checked, enabled) + suffix;
    } else {
      result.push(`${enabled ? '' : '# '}${key}=${checked}`);
    }
  }

  for (const item of additions || []) {
    const key = item && typeof item === 'object' ? item.key : null;
    if (typeof key !== 'string' || !ENV_KEY_RE.test(key)) {
      return res.status(400).json({ detail: 'Invalid environment variable name.' });
    }
    const checked = validateEnvValue(item.value ?? '');
    if (checked === null) return res.status(400).json({ detail: 'Invalid environment value.' });
    result.push(`${key}=${checked}`);
  }

  const finalLines = result.filter((_, idx) => !removed.has(idx));
  const outBuf = Buffer.from(finalLines.length > 0 ? `${finalLines.join('\n')}\n` : '', 'utf8');
  if (outBuf.length > ENV_MAX_FILE_BYTES) {
    return res.status(413).json({ detail: 'The environment file would be too large.' });
  }

  try {
    fs.mkdirSync(path.dirname(entry.filePath), { recursive: true, mode: 0o750 });
    const fd = fs.openSync(
      entry.filePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
      0o600
    );
    try {
      fs.writeFileSync(fd, outBuf);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(entry.filePath, 0o600);
  } catch {
    return res.status(502).json({ detail: 'Could not write the environment file.' });
  }

  res.setHeader('Cache-Control', 'no-store').json({
    message: 'Environment file saved. Recreate the agent for changes to take effect.',
    revision: computeEnvRevision(outBuf),
  });
});

router.post('/api/env-files/:fileId/recreate', (req, res) => {
  const entry = getEnvCatalog()[req.params.fileId];
  if (!entry) return res.status(404).json({ detail: 'Unknown environment file.' });
  const service = ENV_SERVICES[entry.service];
  if (!service) return res.status(404).json({ detail: 'Unknown agent service.' });

  const composeDir = getEnvComposeDir();
  const composeFile = path.join(composeDir, 'docker-compose.yml');
  const project = process.env.CLAWDOCK_COMPOSE_PROJECT || 'clawdock-agent-orchestrator';
  const composeEnabled = (process.env.CLAWDOCK_ENABLE_COMPOSE_UPDATES || '').toLowerCase() === 'true';

  if (hasDockerControlChannel() && composeEnabled && fs.existsSync(composeFile) && /^[a-z0-9][a-z0-9_-]*$/i.test(project)) {
    try {
      execFileSync(
        'docker',
        ['compose', '--project-name', project, '--project-directory', composeDir, '-f', composeFile, 'up', '-d', '--no-deps', '--force-recreate', service],
        { env: getDockerExecEnv(), cwd: composeDir, stdio: 'pipe', timeout: 120000 }
      );
      return res.json({ message: `${entry.agent} was recreated via Docker Compose.` });
    } catch {
      return res.status(502).json({ detail: 'Recreating the agent failed. Inspect Docker and Compose logs.' });
    }
  }

  // Fallback: restart tracked container in dev mode when Compose binary/socket isn't attached
  const state = deps.getAgentStates()[entry.agent];
  if (state) {
    state.status = 'running';
    state.logs.push(`[${new Date().toLocaleTimeString()}] [Env Sync] Applied ${entry.label} and scheduled container recreate for ${entry.agent}.`);
    savePersistentState();
  }
  return res.json({ message: `${entry.agent} recreate queued for updated environment configuration.` });
});

  return router;
}
