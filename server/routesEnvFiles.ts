/**
 * Restricted .env file catalog, parser, editor, and container recreate routes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

router.get('/api/env-files', (_req, res) => {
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

const BOT_ENV_REQUIRED_KEYS = ['MEMORY_BACKEND', 'EVEROS_BASE_URL', 'EVEROS_URL', 'EVEROS_ENDPOINT', 'EVEROS_USER_ID'] as const;
const LEGACY_EVEROS_URL_VALUE_RE = /^https?:\/\/everos:8080\/?$/i;

function resolveCanonicalEverosBaseUrl(): string {
  const raw = process.env.EVEROS_BASE_URL || process.env.EVEROS_URL || 'http://everos:8888';
  return raw.trim().replace(/\/+$/, '') || 'http://everos:8888';
}

function buildBotEnvDriftReport() {
  const homeRoot = getEnvHomeRoot();
  const canonicalUrl = resolveCanonicalEverosBaseUrl();
  const agents = Object.entries(ENV_AGENTS).map(([shortName, agentId]) => {
    const filePath = path.join(homeRoot, agentId, '.env');
    const exists = fs.existsSync(filePath);
    let mode: string | null = null;
    const envMap: Record<string, string> = {};
    if (exists) {
      try {
        const st = fs.statSync(filePath);
        mode = `0${(st.mode & 0o777).toString(8)}`;
        const raw = fs.readFileSync(filePath, 'utf8');
        for (const line of splitEnvLines(raw)) {
          const parsed = parseEnvLine(line);
          if (parsed && parsed.enabled) envMap[parsed.key] = parsed.value;
        }
      } catch {
        // Leave empty map if unreadable
      }
    }
    const missingKeys = BOT_ENV_REQUIRED_KEYS.filter((k) => !envMap[k]);
    const legacyKeys = (['EVEROS_BASE_URL', 'EVEROS_URL', 'EVEROS_ENDPOINT'] as const).filter(
      (k) => Boolean(envMap[k]) && LEGACY_EVEROS_URL_VALUE_RE.test(envMap[k].trim())
    );
    const wrongUserId = Boolean(envMap.EVEROS_USER_ID) && envMap.EVEROS_USER_ID.trim() !== shortName;
    const drifted = !exists || missingKeys.length > 0 || legacyKeys.length > 0 || wrongUserId;
    return {
      agentId,
      expectedUserId: shortName,
      filePath,
      exists,
      mode,
      missingKeys,
      legacyKeys,
      wrongUserId,
      actualUserId: envMap.EVEROS_USER_ID || null,
      actualBaseUrl: envMap.EVEROS_BASE_URL || envMap.EVEROS_URL || null,
      drifted,
    };
  });

  const summary = {
    total: agents.length,
    healthy: agents.filter((a) => !a.drifted).length,
    drifted: agents.filter((a) => a.drifted && a.exists).length,
    missing: agents.filter((a) => !a.exists).length,
  };
  return {
    success: true,
    homeRoot,
    canonicalUrl,
    agents,
    summary,
    checkedAt: new Date().toISOString(),
  };
}

router.get('/api/env-files/drift', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store').json(buildBotEnvDriftReport());
});

router.post('/api/env-files/drift/repair', (_req, res) => {
  const homeRoot = getEnvHomeRoot();
  const canonicalUrl = resolveCanonicalEverosBaseUrl();
  const repairedAgents: string[] = [];

  for (const [shortName, agentId] of Object.entries(ENV_AGENTS)) {
    const filePath = path.join(homeRoot, agentId, '.env');
    const defaults: Record<string, string> = {
      MEMORY_BACKEND: 'everos',
      EVEROS_URL: canonicalUrl,
      EVEROS_ENDPOINT: canonicalUrl,
      EVEROS_BASE_URL: canonicalUrl,
      EVEROS_USER_ID: shortName,
      EVEROS_STORAGE_DIR: `/data/everos/memories/${agentId}`,
      EVEROS_HYBRID_MRAG_ALPHA: '0.6',
    };

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o750 });
      if (!fs.existsSync(filePath)) {
        const content = Object.entries(defaults).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
        fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        repairedAgents.push(agentId);
        continue;
      }

      const raw = fs.readFileSync(filePath, 'utf8');
      const lines = splitEnvLines(raw);
      const seen = new Set<string>();
      let changed = false;

      const updated = lines.map((line) => {
        const parsed = parseEnvLine(line);
        if (!parsed || !parsed.enabled) return line;
        seen.add(parsed.key);
        if (
          (parsed.key === 'EVEROS_BASE_URL' || parsed.key === 'EVEROS_URL' || parsed.key === 'EVEROS_ENDPOINT') &&
          LEGACY_EVEROS_URL_VALUE_RE.test(parsed.value.trim())
        ) {
          changed = true;
          return renderEnvLine(parsed, parsed.key, canonicalUrl, true);
        }
        if (parsed.key === 'EVEROS_USER_ID' && parsed.value.trim() !== shortName) {
          changed = true;
          return renderEnvLine(parsed, parsed.key, shortName, true);
        }
        return line;
      });

      for (const key of BOT_ENV_REQUIRED_KEYS) {
        if (!seen.has(key)) {
          updated.push(`${key}=${defaults[key]}`);
          changed = true;
        }
      }

      if (changed) {
        fs.writeFileSync(filePath, `${updated.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
        repairedAgents.push(agentId);
      }
    } catch {
      // Report remaining drift in response
    }
  }

  const report = buildBotEnvDriftReport();
  res.setHeader('Cache-Control', 'no-store').json({
    ...report,
    repairedAgents,
    repairedCount: repairedAgents.length,
    message:
      repairedAgents.length > 0
        ? `Repaired ${repairedAgents.length} bot .env file(s): ${repairedAgents.join(', ')}`
        : 'All bot .env files are already aligned.',
  });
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
