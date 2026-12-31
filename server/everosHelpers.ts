import fs from 'fs';
import path from 'path';
import YAML from 'yaml';
import { getAgentEnvFileIds, upsertAgentEnvVarsServer } from './discordHelpers';
import {
  getEnvCatalog,
  parseEnvLine,
  readEnvBufferSafe,
  splitEnvLines,
} from './routesEnvFiles';
import { sanitizeRawConfigContentPreSave } from '../src/utils/backendConfigMigration';
import { mergeZeroClawTomlConfig } from '../src/utils/configParser';

export const EVEROS_AGENT_IDS = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const;
export const EVEROS_USER_ID_BY_AGENT: Record<string, string> = {
  'hermes-agent': 'hermes',
  hermes: 'hermes',
  zeroclaw: 'zeroclaw',
  openclaw: 'openclaw',
  picoclaw: 'picoclaw',
};
export const DEFAULT_EVEROS_PORT = 8888;
export const DEFAULT_EVEROS_STORAGE_ROOT = '/data/everos';
export const LEGACY_EVEROS_URLS = new Set(['http://everos:8080', 'http://everos:8080/']);

export function resolveEverosUserId(agentId: string): string {
  const normalized = String(agentId || '').trim().toLowerCase();
  if (EVEROS_USER_ID_BY_AGENT[normalized]) {
    return EVEROS_USER_ID_BY_AGENT[normalized];
  }
  return normalized.replace(/-agent$/, '') || 'hermes';
}

export function resolveDefaultEverosUrl(): string {
  for (const key of ['EVEROS_BASE_URL', 'EVEROS_URL', 'EVEROS_ENDPOINT']) {
    const raw = String(process.env[key] || '').trim();
    if (raw) {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return raw.replace(/\/+$/, '');
        }
      } catch {}
    }
  }
  const rawPort = String(process.env.EVEROS_PORT || '').trim();
  if (/^\d+$/.test(rawPort)) {
    const num = Number(rawPort);
    if (num >= 1 && num <= 65535) {
      return `http://everos:${num}`;
    }
  }
  const composeCandidates = [
    ...(process.env.CLAWDOCK_COMPOSE_DIR ? [path.join(process.env.CLAWDOCK_COMPOSE_DIR, 'docker-compose.yml')] : []),
    '/app/docker-compose.yml',
    path.resolve(process.cwd(), 'docker-compose.yml'),
  ];
  for (const candidate of composeCandidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = YAML.parse(fs.readFileSync(candidate, 'utf8'));
      const service = parsed?.services?.everos;
      if (!service || typeof service !== 'object') continue;
      const envBlock = service.environment;
      if (envBlock && !Array.isArray(envBlock) && typeof envBlock === 'object') {
        const val = String(envBlock.EVEROS_PORT ?? '').trim();
        if (/^\d+$/.test(val) && Number(val) >= 1 && Number(val) <= 65535) {
          return `http://everos:${Number(val)}`;
        }
      } else if (Array.isArray(envBlock)) {
        for (const entry of envBlock) {
          const text = String(entry || '').trim();
          if (text.startsWith('EVEROS_PORT=')) {
            const val = text.slice('EVEROS_PORT='.length).trim().replace(/^["']|["']$/g, '');
            if (/^\d+$/.test(val) && Number(val) >= 1 && Number(val) <= 65535) {
              return `http://everos:${Number(val)}`;
            }
          }
        }
      }
      if (Array.isArray(service.ports) && service.ports.length > 0) {
        const firstPort = String(service.ports[0] || '').trim().replace(/^["']|["']$/g, '');
        const containerPart = (firstPort.split(':').pop() || '').split('/')[0].trim();
        if (/^\d+$/.test(containerPart) && Number(containerPart) >= 1 && Number(containerPart) <= 65535) {
          return `http://everos:${Number(containerPart)}`;
        }
      }
    } catch {}
  }
  return `http://everos:${DEFAULT_EVEROS_PORT}`;
}

export function normalizeEverosUrlServer(rawUrl: unknown, backend: unknown = 'everos'): string {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (String(backend || 'everos') === 'everos') {
    if (!text || LEGACY_EVEROS_URLS.has(text.toLowerCase())) {
      return resolveDefaultEverosUrl();
    }
  }
  return text;
}

export function getMemoryBackendDefinitionsServer(): Record<string, { label: string; defaultUrl: string; defaultPathPrefix: string; requiresUrl: boolean }> {
  return {
    everos: {
      label: 'EverOS Hybrid mRAG',
      defaultUrl: resolveDefaultEverosUrl(),
      defaultPathPrefix: `${DEFAULT_EVEROS_STORAGE_ROOT}/memories`,
      requiresUrl: true,
    },
    sqlite: {
      label: 'SQLite + FTS5 / BM25',
      defaultUrl: '',
      defaultPathPrefix: '/data/sqlite',
      requiresUrl: false,
    },
    chroma: {
      label: 'ChromaDB Vector Store',
      defaultUrl: 'http://chromadb:8000',
      defaultPathPrefix: '/data/chroma',
      requiresUrl: true,
    },
    redis: {
      label: 'Redis Memory Store',
      defaultUrl: 'redis://redis:6379/0',
      defaultPathPrefix: '/data/redis',
      requiresUrl: true,
    },
    markdown: {
      label: 'Local Markdown Files',
      defaultUrl: '',
      defaultPathPrefix: '/workspace/memory',
      requiresUrl: false,
    },
    mem0: {
      label: 'Mem0 Memory Plugin',
      defaultUrl: 'http://mem0-service:8888',
      defaultPathPrefix: '/data/mem0/memories',
      requiresUrl: true,
    },
  };
}

export function syncAgentEverosEnvVarsServer(
  agentId: string,
  storage: any,
  opts: { onlyIfMissing?: boolean } = {}
): boolean {
  if (!storage || typeof storage !== 'object') return false;
  const onlyIfMissing = Boolean(opts.onlyIfMissing);
  const backend = String(storage.memoryBackend || 'everos').trim();
  const syncEveros = backend === 'everos' || Boolean(storage.syncWithEverOS);
  const resolvedUrl = normalizeEverosUrlServer(backend === 'everos' ? storage.vectorDbUrl : '', 'everos');
  const dbPath = String(storage.dbPath || `${DEFAULT_EVEROS_STORAGE_ROOT}/memories/${agentId}`).trim();
  const alpha = storage.hybridAlpha !== undefined ? storage.hybridAlpha : 0.6;

  const everosUserId = resolveEverosUserId(agentId);
  const upserts: Array<{ key: string; value: string; enabled: boolean; onlyIfMissing?: boolean }> = [
    { key: 'MEMORY_BACKEND', value: backend, enabled: true, onlyIfMissing },
  ];
  if (syncEveros) {
    upserts.push(
      { key: 'EVEROS_URL', value: resolvedUrl, enabled: true, onlyIfMissing },
      { key: 'EVEROS_ENDPOINT', value: resolvedUrl, enabled: true, onlyIfMissing },
      { key: 'EVEROS_BASE_URL', value: resolvedUrl, enabled: true, onlyIfMissing },
      { key: 'EVEROS_USER_ID', value: everosUserId, enabled: true, onlyIfMissing },
      { key: 'EVEROS_STORAGE_DIR', value: dbPath, enabled: true, onlyIfMissing },
      { key: 'EVEROS_HYBRID_MRAG_ALPHA', value: String(alpha), enabled: true, onlyIfMissing },
    );
    if (storage.embeddingCacheSizeMb !== undefined && Number.isFinite(Number(storage.embeddingCacheSizeMb))) {
      upserts.push({
        key: 'EVEROS_EMBEDDING_CACHE_MB',
        value: String(Math.round(Number(storage.embeddingCacheSizeMb))),
        enabled: true,
        onlyIfMissing,
      });
    }
  }

  if (onlyIfMissing && syncEveros) {
    try {
      const catalog = getEnvCatalog();
      const shouldUpgrade: Record<string, boolean> = {
        EVEROS_URL: false,
        EVEROS_ENDPOINT: false,
        EVEROS_BASE_URL: false,
        EVEROS_USER_ID: false,
      };
      for (const fileId of getAgentEnvFileIds(agentId)) {
        const entry = catalog[fileId];
        if (!entry) continue;
        const read = readEnvBufferSafe(entry.filePath);
        if (read.error || !read.data) continue;
        for (const line of splitEnvLines(read.data.toString('utf8'))) {
          const parsed = parseEnvLine(line);
          if (parsed && Object.prototype.hasOwnProperty.call(shouldUpgrade, parsed.key)) {
            const cleaned = parsed.value.trim().replace(/^["']|["']$/g, '').toLowerCase();
            if (!cleaned || LEGACY_EVEROS_URLS.has(cleaned)) {
              shouldUpgrade[parsed.key] = true;
            }
          }
        }
      }
      for (const item of upserts) {
        if (shouldUpgrade[item.key]) {
          item.onlyIfMissing = false;
        }
      }
    } catch {}
  }

  try {
    upsertAgentEnvVarsServer(agentId, upserts);
    return true;
  } catch {
    return false;
  }
}

export function buildMemoryProbeCandidatesServer(targetUrlStr: string, backend: string): { displayTarget: string; candidates: string[] } {
  const parsed = new URL(targetUrlStr.trim());
  const origin = parsed.origin;
  const trimmedPath = (parsed.pathname || '').replace(/\/+$/, '');
  const displayTarget = trimmedPath ? `${origin}${trimmedPath}` : origin;
  const rawCandidates: string[] = [];
  if (backend === 'chroma') {
    if (trimmedPath) {
      rawCandidates.push(`${origin}${trimmedPath}/heartbeat`, `${origin}${trimmedPath}`);
    }
    rawCandidates.push(
      `${origin}/api/v2/heartbeat`,
      `${origin}/api/v1/heartbeat`,
      `${origin}/health`,
      `${origin}/`,
    );
  } else {
    if (trimmedPath) {
      rawCandidates.push(`${origin}${trimmedPath}/health`, `${origin}${trimmedPath}`);
    }
    rawCandidates.push(
      `${origin}/health`,
      `${origin}/api/v2/health`,
      `${origin}/api/v2`,
      `${origin}/healthz`,
      `${origin}/`,
    );
  }
  const candidates = Array.from(new Set(rawCandidates));
  return { displayTarget, candidates };
}

export function describeHttpProbeErrorServer(err: any, hostname: string, hostPort: string, port: number): { detail: string; abortHost: boolean } {
  if (err?.name === 'AbortError') {
    return { detail: `timed out connecting to ${hostPort}`, abortHost: false };
  }
  const code = String(err?.cause?.code || err?.code || '').toUpperCase();
  const rawMsg = String(err?.cause?.message || err?.message || '').trim();
  const lower = rawMsg.toLowerCase();
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || lower.includes('getaddrinfo') || lower.includes('enotfound')) {
    return {
      detail: `DNS lookup failed for host '${hostname}' (verify EverOS is on the same Docker network or use its reachable host/IP)`,
      abortHost: true,
    };
  }
  if (code === 'ECONNREFUSED' || lower.includes('econnrefused') || lower.includes('connection refused')) {
    return {
      detail: `connection refused by ${hostPort} (check that the service is listening on port ${port})`,
      abortHost: true,
    };
  }
  return { detail: rawMsg ? rawMsg.slice(0, 160) : `could not connect to ${hostPort}`, abortHost: false };
}

export async function probeMemoryHttpEndpointServer(targetUrlStr: string, backend: string): Promise<{
  reachable: boolean;
  httpStatus: number | null;
  target: string;
  probedUrl: string;
  errorDetail: string | null;
}> {
  const parsed = new URL(targetUrlStr.trim());
  const hostname = parsed.hostname.toLowerCase();
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  const hostPort = `${hostname}:${port}`;
  const { displayTarget, candidates } = buildMemoryProbeCandidatesServer(targetUrlStr, backend);

  let bestResponse: { status: number; url: string } | null = null;
  let lastError: string | null = null;

  for (const candidateUrl of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const probeRes = await fetch(candidateUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const status = probeRes.status;
      if (status >= 200 && status < 300) {
        return {
          reachable: true,
          httpStatus: status,
          target: displayTarget,
          probedUrl: candidateUrl,
          errorDetail: null,
        };
      }
      if (!bestResponse || (bestResponse.status >= 500 && status < 500)) {
        bestResponse = { status, url: candidateUrl };
      }
    } catch (err: any) {
      clearTimeout(timer);
      const info = describeHttpProbeErrorServer(err, hostname, hostPort, port);
      lastError = info.detail;
      if (info.abortHost) break;
    }
  }

  if (bestResponse) {
    if (bestResponse.status >= 300 && bestResponse.status < 500) {
      return {
        reachable: true,
        httpStatus: bestResponse.status,
        target: displayTarget,
        probedUrl: bestResponse.url,
        errorDetail: `HTTP ${bestResponse.status} at ${bestResponse.url} (service is listening; verify endpoint path or auth if unexpected)`,
      };
    }
    return {
      reachable: false,
      httpStatus: bestResponse.status,
      target: displayTarget,
      probedUrl: bestResponse.url,
      errorDetail: `HTTP ${bestResponse.status} server error at ${bestResponse.url}`,
    };
  }

  return {
    reachable: false,
    httpStatus: null,
    target: displayTarget,
    probedUrl: candidates[0] || displayTarget,
    errorDetail: lastError || `no response from ${hostPort}`,
  };
}

export function validateMemoryBackendPayload(agentId: string, rawStorage: any): { valid: boolean; storage?: any; error?: string } {
  if (!rawStorage || typeof rawStorage !== 'object') {
    return { valid: false, error: 'Storage configuration payload is required.' };
  }
  const defs = getMemoryBackendDefinitionsServer();
  const backend = String(rawStorage.memoryBackend || 'everos').trim();
  if (!Object.prototype.hasOwnProperty.call(defs, backend)) {
    return { valid: false, error: `Unsupported memoryBackend: ${backend}` };
  }
  const dbPath = String(rawStorage.dbPath || `${defs[backend].defaultPathPrefix}/${agentId}`).trim();
  if (!dbPath || /[\0\r\n]/.test(dbPath)) {
    return { valid: false, error: 'Invalid database / memory directory path.' };
  }
  const autoSummarizeInterval = Math.max(1, Math.min(500, Number(rawStorage.autoSummarizeInterval) || 25));
  const maxHistoryTurns = Math.max(1, Math.min(2000, Number(rawStorage.maxHistoryTurns) || 100));
  const vectorDbUrl = typeof rawStorage.vectorDbUrl === 'string' ? rawStorage.vectorDbUrl.trim() : '';

  if (vectorDbUrl) {
    try {
      const parsed = new URL(vectorDbUrl);
      const allowedSchemes = new Set(['http:', 'https:', 'redis:', 'rediss:']);
      if (!allowedSchemes.has(parsed.protocol)) {
        return { valid: false, error: `Unsupported vectorDbUrl scheme: ${parsed.protocol}` };
      }
    } catch {
      return { valid: false, error: `vectorDbUrl must be a valid URL (e.g. ${defs[backend].defaultUrl || resolveDefaultEverosUrl()} or redis://redis:6379/0).` };
    }
  }

  const hybridAlphaRaw = rawStorage.hybridAlpha !== undefined ? Number(rawStorage.hybridAlpha) : undefined;
  const ttlSecondsRaw = rawStorage.ttlSeconds !== undefined ? Number(rawStorage.ttlSeconds) : undefined;
  const cacheSizeRaw = rawStorage.embeddingCacheSizeMb !== undefined ? Number(rawStorage.embeddingCacheSizeMb) : undefined;

  return {
    valid: true,
    storage: {
      memoryBackend: backend,
      dbPath,
      autoSummarizeInterval,
      maxHistoryTurns,
      ...(vectorDbUrl ? { vectorDbUrl } : { vectorDbUrl: defs[backend].defaultUrl || '' }),
      ...(typeof rawStorage.embeddingModel === 'string' && rawStorage.embeddingModel.trim()
        ? { embeddingModel: rawStorage.embeddingModel.trim() }
        : {}),
      ...(cacheSizeRaw !== undefined && Number.isFinite(cacheSizeRaw)
        ? { embeddingCacheSizeMb: Math.max(16, Math.min(4096, Math.round(cacheSizeRaw))) }
        : {}),
      ...(hybridAlphaRaw !== undefined && Number.isFinite(hybridAlphaRaw)
        ? { hybridAlpha: Math.max(0, Math.min(1, hybridAlphaRaw)) }
        : {}),
      ...(typeof rawStorage.collectionName === 'string' && rawStorage.collectionName.trim()
        ? { collectionName: rawStorage.collectionName.trim() }
        : {}),
      ...(typeof rawStorage.redisPrefix === 'string' && rawStorage.redisPrefix.trim()
        ? { redisPrefix: rawStorage.redisPrefix.trim() }
        : {}),
      ...(ttlSecondsRaw !== undefined && Number.isFinite(ttlSecondsRaw) && ttlSecondsRaw >= 0
        ? { ttlSeconds: Math.floor(ttlSecondsRaw) }
        : {}),
      syncWithEverOS: rawStorage.syncWithEverOS !== undefined ? Boolean(rawStorage.syncWithEverOS) : backend === 'everos',
      autoPrune: rawStorage.autoPrune !== undefined ? Boolean(rawStorage.autoPrune) : true,
    },
  };
}

function isUnderRootServer(targetPath: string, rootPath: string): boolean {
  const normTarget = path.normalize(targetPath);
  const normRoot = path.normalize(rootPath);
  if (normRoot === path.sep) return normTarget.startsWith(path.sep);
  return normTarget === normRoot || normTarget.startsWith(normRoot + path.sep);
}

export function checkMemoryStoragePathServer(
  checkDir: string,
  agentId: string
): { pathWritable: boolean; pathStatus: 'writable' | 'permission_denied' | 'container_managed'; pathMessage: string } {
  const normDir = path.normalize(checkDir || '.');
  const euid = typeof process.geteuid === 'function' ? process.geteuid() : null;

  let nearest = normDir;
  let statInfo: fs.Stats;
  try {
    while (!fs.existsSync(nearest)) {
      const parent = path.dirname(nearest);
      if (parent === nearest) break;
      nearest = parent;
    }
    statInfo = fs.statSync(nearest);
  } catch (err: any) {
    const code = String(err?.code || '').toUpperCase();
    const uidNote = euid !== null ? ` (uid=${euid})` : '';
    if (code === 'EACCES' || code === 'EPERM') {
      return {
        pathWritable: false,
        pathStatus: 'permission_denied',
        pathMessage: `Permission denied inspecting storage path ${checkDir}${uidNote}; adjust directory ownership or manage it inside the ${agentId} container.`,
      };
    }
    return {
      pathWritable: false,
      pathStatus: 'container_managed',
      pathMessage: `Container volume path ${checkDir} is not accessible on this host; it will be initialized inside the ${agentId} container.`,
    };
  }

  const ownerUid = typeof statInfo.uid === 'number' ? statInfo.uid : null;
  const ownerNote = euid !== null && ownerUid !== null && ownerUid !== euid ? ` (uid=${euid}, owner uid=${ownerUid})` : '';
  const hasWriteAccess = (dirPath: string): boolean => {
    try {
      fs.accessSync(dirPath, fs.constants.W_OK | fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (nearest === normDir) {
    if (!statInfo.isDirectory()) {
      return {
        pathWritable: false,
        pathStatus: 'permission_denied',
        pathMessage: `Storage path ${checkDir} exists and is not a directory.`,
      };
    }
    if (hasWriteAccess(normDir)) {
      return { pathWritable: true, pathStatus: 'writable', pathMessage: `Storage directory ${checkDir} is writable.` };
    }
    return {
      pathWritable: false,
      pathStatus: 'permission_denied',
      pathMessage: `Storage directory ${checkDir} is not writable by current user${ownerNote}; adjust ownership or manage it inside the ${agentId} container.`,
    };
  }

  const managedRoots = [DEFAULT_EVEROS_STORAGE_ROOT, '/data/clawdock', process.cwd()];
  const isManagedLocal = managedRoots.some((root) => isUnderRootServer(normDir, root));
  if (!hasWriteAccess(nearest)) {
    if (isUnderRootServer(nearest, '/data')) {
      return {
        pathWritable: false,
        pathStatus: 'permission_denied',
        pathMessage: `Parent directory ${nearest} is not writable by current user${ownerNote}; adjust ownership for ${nearest} or manage ${checkDir} inside the ${agentId} container.`,
      };
    }
    return {
      pathWritable: false,
      pathStatus: 'container_managed',
      pathMessage: `Container volume path ${checkDir} is not mounted on this host (nearest parent ${nearest} is not writable${ownerNote}); it will be initialized inside the ${agentId} container.`,
    };
  }

  if (isManagedLocal) {
    try {
      fs.mkdirSync(normDir, { recursive: true });
      if (hasWriteAccess(normDir)) {
        return { pathWritable: true, pathStatus: 'writable', pathMessage: `Storage directory ${checkDir} is writable.` };
      }
      return {
        pathWritable: false,
        pathStatus: 'permission_denied',
        pathMessage: `Storage directory ${checkDir} is not writable by current user${ownerNote}; adjust ownership or manage it inside the ${agentId} container.`,
      };
    } catch (err: any) {
      const code = String(err?.code || '').toUpperCase();
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        return {
          pathWritable: false,
          pathStatus: 'permission_denied',
          pathMessage: `Permission denied creating storage directory ${checkDir}${ownerNote}; adjust directory ownership or let the ${agentId} container initialize it.`,
        };
      }
      return {
        pathWritable: false,
        pathStatus: 'container_managed',
        pathMessage: `Container volume path ${checkDir} could not be initialized on this host; it will be initialized inside the ${agentId} container.`,
      };
    }
  }

  return { pathWritable: true, pathStatus: 'writable', pathMessage: `Parent path ${nearest} is writable for ${checkDir}.` };
}

export function createEverosHelpers(deps: {
  everosConfigStore: { serverUrl: string; [key: string]: any };
  loadClawdockPersistence: () => any;
  mergePersistenceSafelyServer: (current: any, incoming: any, context: string) => { next: any; isGatewayWrite: boolean };
  saveClawdockPersistence: (data: any, context: string, allowGatewayWrite?: boolean) => void;
  getAgentConfigData: (agentId: string) => any;
  generatePicoClawJsonServer: (cfg: any, existingPaths: string[]) => string;
  generateZeroClawToml: (cfg: any, existingNativeContent?: string) => string;
  readExistingZeroClawTomlServer: (extraPaths?: string[]) => string;
  generateHermesYaml: (cfg: any) => string;
}) {
  const {
    everosConfigStore,
    loadClawdockPersistence,
    mergePersistenceSafelyServer,
    saveClawdockPersistence,
    getAgentConfigData,
    generatePicoClawJsonServer,
    generateZeroClawToml,
    readExistingZeroClawTomlServer,
    generateHermesYaml,
  } = deps;

  function writeAgentNativeStorageFileServer(targetId: string, fullCfg: any): void {
    if (targetId === 'picoclaw') {
      try {
        const nextPico = generatePicoClawJsonServer(fullCfg, [
          path.join(process.cwd(), 'data', 'clawdock', 'picoclaw.json'),
          '/data/clawdock/picoclaw.json',
          '/home/picoclaw/.picoclaw/config.json',
        ]);
        try { fs.writeFileSync('/data/clawdock/picoclaw.json', nextPico, 'utf8'); } catch {}
        try { fs.writeFileSync(path.join(process.cwd(), 'data', 'clawdock', 'picoclaw.json'), nextPico, 'utf8'); } catch {}
      } catch {}
    } else if (targetId === 'zeroclaw') {
      try {
        const storageOnlyCfg = { storage: fullCfg?.storage };
        const rawMergedStore = generateZeroClawToml(storageOnlyCfg, readExistingZeroClawTomlServer());
        const sanitizedStore = sanitizeRawConfigContentPreSave(rawMergedStore, 'toml', 'zeroclaw').content;
        try { fs.writeFileSync('/data/clawdock/zeroclaw.toml', sanitizedStore, 'utf8'); } catch {}
        try { fs.writeFileSync(path.join(process.cwd(), 'data', 'clawdock', 'zeroclaw.toml'), sanitizedStore, 'utf8'); } catch {}
        for (const rtTarget of ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml']) {
          try {
            if (fs.existsSync(rtTarget)) {
              const currentRt = fs.readFileSync(rtTarget, 'utf8');
              const nextRt = mergeZeroClawTomlConfig(currentRt, storageOnlyCfg, { preserveSecrets: true });
              fs.writeFileSync(rtTarget, nextRt, 'utf8');
              fs.chmodSync(rtTarget, 0o600);
            }
          } catch {}
        }
      } catch {}
    } else if (targetId === 'hermes-agent') {
      try {
        const nextHermes = generateHermesYaml(fullCfg);
        try { fs.writeFileSync('/data/clawdock/config.yaml', nextHermes, 'utf8'); } catch {}
        try { fs.writeFileSync(path.join(process.cwd(), 'data', 'clawdock', 'config.yaml'), nextHermes, 'utf8'); } catch {}
      } catch {}
    } else if (targetId === 'openclaw') {
      const storage = fullCfg?.storage;
      if (storage && typeof storage === 'object') {
        const everosActive = storage.memoryBackend === 'everos' || Boolean(storage.syncWithEverOS);
        const everosUrl = normalizeEverosUrlServer(storage.vectorDbUrl, storage.memoryBackend || 'everos') || resolveDefaultEverosUrl();
        const everosUserId = resolveEverosUserId('openclaw');
        const ocCandidates = [
          '/data/clawdock/openclaw.json',
          path.join(process.cwd(), 'data', 'clawdock', 'openclaw.json'),
          '/home/openclaw/.openclaw/openclaw.json',
          '/opt/bots/home/openclaw/.openclaw/openclaw.json',
        ];
        for (const ocPath of ocCandidates) {
          try {
            if (!fs.existsSync(ocPath)) continue;
            const parsed = JSON.parse(fs.readFileSync(ocPath, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
            if (!parsed.env || typeof parsed.env !== 'object') parsed.env = { shellEnv: { enabled: true, timeoutMs: 5000 }, vars: {} };
            if (!parsed.env.vars || typeof parsed.env.vars !== 'object') parsed.env.vars = {};
            if (everosActive) {
              parsed.env.vars.EVEROS_BASE_URL = everosUrl;
              parsed.env.vars.EVEROS_ENDPOINT = everosUrl;
              parsed.env.vars.EVEROS_USER_ID = everosUserId;
              parsed.env.vars.EVEROS_MCP_TRANSPORT = parsed.env.vars.EVEROS_MCP_TRANSPORT || 'stdio';
              if (!parsed.mcp || typeof parsed.mcp !== 'object') parsed.mcp = {};
              if (!parsed.mcp.servers || typeof parsed.mcp.servers !== 'object') parsed.mcp.servers = {};
              const prevEveros = parsed.mcp.servers.everos && typeof parsed.mcp.servers.everos === 'object' ? parsed.mcp.servers.everos : null;
              const isHttp = prevEveros?.transport === 'http' || (Boolean(prevEveros?.url) && !prevEveros?.command);
              parsed.mcp.servers.everos = isHttp && prevEveros
                ? {
                    ...prevEveros,
                    enabled: prevEveros.enabled !== false,
                    env: { ...(prevEveros.env || {}), EVEROS_BASE_URL: everosUrl, EVEROS_USER_ID: everosUserId },
                  }
                : {
                    ...(prevEveros || {}),
                    enabled: prevEveros?.enabled !== false,
                    transport: 'stdio',
                    command: prevEveros?.command || 'everos-mcp',
                    args: Array.isArray(prevEveros?.args) ? prevEveros.args : [],
                    env: {
                      ...(prevEveros?.env || {}),
                      EVEROS_BASE_URL: everosUrl,
                      EVEROS_USER_ID: everosUserId,
                      EVEROS_MCP_TRANSPORT: parsed.env.vars.EVEROS_MCP_TRANSPORT || 'stdio',
                    },
                  };
            }
            fs.writeFileSync(ocPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
          } catch {}
        }
      }
    }
  }

  function bootstrapEverosForAgentsServer(): void {
    try {
      const resolvedUrl = resolveDefaultEverosUrl();
      if (!everosConfigStore.serverUrl || LEGACY_EVEROS_URLS.has(everosConfigStore.serverUrl.toLowerCase())) {
        everosConfigStore.serverUrl = resolvedUrl;
      }
      const persist = loadClawdockPersistence();
      const configsPatch: Record<string, any> = {};
      for (const id of EVEROS_AGENT_IDS) {
        const existingCfg = getAgentConfigData(id).configSchema;
        const persistedStorage = persist?.configs?.[id]?.storage;
        const normalizedUrl = normalizeEverosUrlServer(existingCfg.storage?.vectorDbUrl, existingCfg.storage?.memoryBackend || 'everos');
        const nextStorage = {
          ...existingCfg.storage,
          memoryBackend: existingCfg.storage?.memoryBackend || 'everos',
          dbPath: existingCfg.storage?.dbPath || `${DEFAULT_EVEROS_STORAGE_ROOT}/memories/${id}`,
          vectorDbUrl: normalizedUrl,
          syncWithEverOS: existingCfg.storage?.syncWithEverOS !== undefined ? existingCfg.storage.syncWithEverOS : (existingCfg.storage?.memoryBackend || 'everos') === 'everos',
        };
        if (!persistedStorage || persistedStorage.vectorDbUrl !== normalizedUrl) {
          configsPatch[id] = { ...existingCfg, storage: nextStorage };
        }
        syncAgentEverosEnvVarsServer(id, nextStorage, { onlyIfMissing: true });
      }
      if (Object.keys(configsPatch).length > 0) {
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(
          persist,
          { configs: configsPatch },
          'startup:auto-configure-everos'
        );
        saveClawdockPersistence(next, 'startup:auto-configure-everos', isGatewayWrite);
      }
    } catch {}
  }

  return {
    writeAgentNativeStorageFileServer,
    bootstrapEverosForAgentsServer,
  };
}
