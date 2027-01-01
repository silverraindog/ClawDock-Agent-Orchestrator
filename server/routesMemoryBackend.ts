/**
 * Per-agent memory backend configuration, EverOS auto-configuration, and connection test routes.
 */

import net from 'node:net';
import path from 'node:path';
import express, { type Router } from 'express';

export interface MemoryBackendRouterDeps {
  DEFAULT_EVEROS_STORAGE_ROOT: string;
  DISCORD_TEST_AGENT_IDS: Set<string>;
  EVEROS_AGENT_IDS: readonly string[];
  everosConfigStore: any;
  checkMemoryStoragePathServer: (...args: any[]) => any;
  getAgentConfigData: (agentId: string) => any;
  getMemoryBackendDefinitionsServer: (...args: any[]) => any;
  loadClawdockPersistence: () => any;
  mergePersistenceSafelyServer: (...args: any[]) => any;
  normalizeEverosUrlServer: (...args: any[]) => any;
  probeMemoryHttpEndpointServer: (...args: any[]) => any;
  resolveDefaultEverosUrl: (...args: any[]) => any;
  saveClawdockPersistence: (...args: any[]) => any;
  syncAgentEverosEnvVarsServer: (...args: any[]) => any;
  validateMemoryBackendPayload: (...args: any[]) => any;
  writeAgentNativeStorageFileServer: (...args: any[]) => any;
}

export function createMemoryBackendRouter(deps: MemoryBackendRouterDeps): Router {
  const {
    DEFAULT_EVEROS_STORAGE_ROOT,
    DISCORD_TEST_AGENT_IDS,
    EVEROS_AGENT_IDS,
    everosConfigStore,
    checkMemoryStoragePathServer,
    getAgentConfigData,
    getMemoryBackendDefinitionsServer,
    loadClawdockPersistence,
    mergePersistenceSafelyServer,
    normalizeEverosUrlServer,
    probeMemoryHttpEndpointServer,
    resolveDefaultEverosUrl,
    saveClawdockPersistence,
    syncAgentEverosEnvVarsServer,
    validateMemoryBackendPayload,
    writeAgentNativeStorageFileServer,
  } = deps;
  const router = express.Router();

router.get('/api/memory-backend', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const defs = getMemoryBackendDefinitionsServer();
  const everosUrl = normalizeEverosUrlServer(everosConfigStore.serverUrl, 'everos');
  const agentsStorage: Record<string, any> = {};
  for (const id of EVEROS_AGENT_IDS) {
    try {
      const st = getAgentConfigData(id).configSchema.storage;
      agentsStorage[id] = {
        ...st,
        vectorDbUrl: normalizeEverosUrlServer(st?.vectorDbUrl, st?.memoryBackend || 'everos'),
      };
    } catch {}
  }
  res.json({
    success: true,
    agents: agentsStorage,
    backends: defs,
    everos: {
      serverUrl: everosUrl,
      storagePath: everosConfigStore.storagePath,
      storageEngine: everosConfigStore.storageEngine,
      botSync: everosConfigStore.botSync,
      autoConfigured: true,
    },
  });
});

router.post('/api/memory-backend/auto-configure-everos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const requestedAgent = typeof body.agentId === 'string' ? body.agentId.trim() : '';
  if (requestedAgent && !DISCORD_TEST_AGENT_IDS.has(requestedAgent)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }
  let everosUrl = resolveDefaultEverosUrl();
  if (typeof body.serverUrl === 'string' && body.serverUrl.trim()) {
    try {
      const parsed = new URL(body.serverUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return res.status(400).json({ success: false, error: 'serverUrl must be a valid http or https URL.' });
      }
      const host = parsed.hostname.toLowerCase();
      if (host === '169.254.169.254' || host === 'metadata.google.internal') {
        return res.status(400).json({ success: false, error: 'Metadata host addresses are not allowed.' });
      }
      everosUrl = body.serverUrl.trim().replace(/\/+$/, '');
    } catch {
      return res.status(400).json({ success: false, error: 'serverUrl must be a valid http or https URL.' });
    }
  }

  const targets = requestedAgent ? [requestedAgent] : [...EVEROS_AGENT_IDS];
  const persist = loadClawdockPersistence();
  const configsPatch: Record<string, any> = {};
  const updatedAgents: Record<string, any> = {};
  for (const targetId of targets) {
    const existingCfg = getAgentConfigData(targetId).configSchema;
    const existingSt: Record<string, any> = existingCfg.storage || {};
    const prevPath = typeof existingSt.dbPath === 'string' ? existingSt.dbPath.trim() : '';
    const dbPath = prevPath.startsWith(DEFAULT_EVEROS_STORAGE_ROOT)
      ? prevPath
      : `${DEFAULT_EVEROS_STORAGE_ROOT}/memories/${targetId}`;
    const nextStorage = {
      ...existingSt,
      memoryBackend: 'everos',
      dbPath,
      autoSummarizeInterval: existingSt.autoSummarizeInterval ?? 25,
      maxHistoryTurns: existingSt.maxHistoryTurns ?? 100,
      vectorDbUrl: everosUrl,
      hybridAlpha: existingSt.hybridAlpha ?? 0.6,
      syncWithEverOS: true,
      autoPrune: existingSt.autoPrune !== undefined ? existingSt.autoPrune : true,
    };
    updatedAgents[targetId] = nextStorage;
    configsPatch[targetId] = { ...existingCfg, storage: nextStorage };
    if (everosConfigStore.botSync && (everosConfigStore.botSync as any)[targetId]) {
      (everosConfigStore.botSync as any)[targetId].enabled = true;
    }
    syncAgentEverosEnvVarsServer(targetId, nextStorage, { onlyIfMissing: false });
    writeAgentNativeStorageFileServer(targetId, configsPatch[targetId]);
  }
  everosConfigStore.serverUrl = everosUrl;

  const { next, isGatewayWrite } = mergePersistenceSafelyServer(
    persist,
    { configs: configsPatch },
    'POST /api/memory-backend/auto-configure-everos'
  );
  saveClawdockPersistence(next, 'POST /api/memory-backend/auto-configure-everos', isGatewayWrite);

  const startedAt = Date.now();
  const probe = await probeMemoryHttpEndpointServer(everosUrl, 'everos');
  const latencyMs = Math.max(1, Date.now() - startedAt);
  const scopeLabel = requestedAgent || 'all 4 agents';
  const statusSuffix = probe.reachable
    ? `Verified HTTP ${probe.httpStatus} at ${probe.probedUrl}.`
    : `Endpoint not reachable yet (${probe.errorDetail}).`;

  return res.json({
    success: true,
    serverUrl: everosUrl,
    envSynced: true,
    agents: updatedAgents,
    everos: {
      serverUrl: everosUrl,
      storagePath: everosConfigStore.storagePath,
      storageEngine: everosConfigStore.storageEngine,
      botSync: everosConfigStore.botSync,
      autoConfigured: true,
    },
    probe: {
      ...probe,
      latencyMs,
      checkedAt: new Date().toISOString(),
    },
    message: `Configured bundled EverOS (${everosUrl}) and synced .env variables for ${scopeLabel}. ${statusSuffix}`,
  });
});

router.put('/api/memory-backend/:agentId', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawStorage = body.storage && typeof body.storage === 'object' ? body.storage : body;
  const applyToAll = Boolean(body.applyToAll);
  const validation = validateMemoryBackendPayload(agentId, rawStorage);
  if (!validation.valid || !validation.storage) {
    return res.status(400).json({ success: false, error: validation.error || 'Invalid memory backend payload.' });
  }

  const defs = getMemoryBackendDefinitionsServer();
  const defn = defs[validation.storage.memoryBackend];
  const targets = applyToAll ? [...EVEROS_AGENT_IDS] : [agentId];
  const updatedAgents: Record<string, any> = {};
  const persist = loadClawdockPersistence();
  const configsPatch: Record<string, any> = {};

  for (const targetId of targets) {
    const existingCfg = getAgentConfigData(targetId).configSchema;
    const perAgentStorage = applyToAll
      ? {
          ...validation.storage,
          dbPath: `${defn.defaultPathPrefix}/${targetId}`,
        }
      : validation.storage;
    updatedAgents[targetId] = perAgentStorage;
    configsPatch[targetId] = {
      ...existingCfg,
      storage: perAgentStorage,
    };

    if (everosConfigStore.botSync && (everosConfigStore.botSync as any)[targetId]) {
      (everosConfigStore.botSync as any)[targetId].enabled = perAgentStorage.memoryBackend === 'everos' || Boolean(perAgentStorage.syncWithEverOS);
    }
    if (targetId === agentId && perAgentStorage.memoryBackend === 'everos' && perAgentStorage.vectorDbUrl) {
      everosConfigStore.serverUrl = perAgentStorage.vectorDbUrl;
    }

    syncAgentEverosEnvVarsServer(targetId, perAgentStorage, { onlyIfMissing: false });
    writeAgentNativeStorageFileServer(targetId, configsPatch[targetId]);
  }

  const { next, isGatewayWrite } = mergePersistenceSafelyServer(
    persist,
    { configs: configsPatch },
    `PUT /api/memory-backend/${agentId}`
  );
  saveClawdockPersistence(next, `PUT /api/memory-backend/${agentId}`, isGatewayWrite);

  const envNote = validation.storage.memoryBackend === 'everos' || validation.storage.syncWithEverOS
    ? ' and synced .env variables'
    : '';
  res.json({
    success: true,
    agentId,
    applyToAll,
    envSynced: true,
    storage: updatedAgents[agentId],
    agents: updatedAgents,
    message: applyToAll
      ? `Applied ${defn.label} across all 4 agents${envNote}.`
      : `Saved ${defn.label} configuration for ${agentId}${envNote}.`,
  });
});

router.post('/api/memory-backend/:agentId/test', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const agentId = String(req.params.agentId || '').trim();
  if (!DISCORD_TEST_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agent identifier.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const validation = validateMemoryBackendPayload(agentId, body.storage || body);
  if (!validation.valid || !validation.storage) {
    return res.status(400).json({ success: false, error: validation.error || 'Invalid memory backend parameters.' });
  }

  const defs = getMemoryBackendDefinitionsServer();
  const st = validation.storage;
  const defn = defs[st.memoryBackend];
  const startedAt = Date.now();
  const checkDir = st.memoryBackend === 'sqlite' ? path.dirname(st.dbPath) : st.dbPath;
  const { pathWritable, pathStatus, pathMessage } = checkMemoryStoragePathServer(checkDir, agentId);

  if (st.memoryBackend === 'sqlite' || st.memoryBackend === 'markdown') {
    return res.json({
      success: true,
      reachable: true,
      pathWritable,
      pathStatus,
      latencyMs: Math.max(1, Date.now() - startedAt),
      checkedAt: new Date().toISOString(),
      ...(st.embeddingCacheSizeMb !== undefined ? { embeddingCacheSizeMb: st.embeddingCacheSizeMb } : {}),
      backend: st.memoryBackend,
      message: `${defn.label} validated. ${pathMessage}`,
    });
  }

  // Network probe for everos / chroma / redis
  const targetUrlStr = st.vectorDbUrl || defn.defaultUrl;
  try {
    const target = new URL(targetUrlStr);
    const host = target.hostname.toLowerCase();
    // Block cloud metadata SSRF
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return res.status(400).json({ success: false, error: 'Metadata host addresses are not allowed.' });
    }
    if (target.protocol === 'redis:' || target.protocol === 'rediss:') {
      const port = Number(target.port || 6379);
      const redisProbe = await new Promise<{ reachable: boolean; errorDetail?: string }>((resolve) => {
        const sock = net.createConnection({ host: target.hostname, port, timeout: 2000 }, () => {
          sock.destroy();
          resolve({ reachable: true });
        });
        sock.on('error', (sockErr: any) => {
          sock.destroy();
          resolve({ reachable: false, errorDetail: String(sockErr?.message || 'connection error').slice(0, 160) });
        });
        sock.on('timeout', () => {
          sock.destroy();
          resolve({ reachable: false, errorDetail: `timed out connecting to ${target.hostname}:${port}` });
        });
      });
      return res.json({
        success: redisProbe.reachable,
        reachable: redisProbe.reachable,
        pathWritable,
        pathStatus,
        latencyMs: Math.max(1, Date.now() - startedAt),
        checkedAt: new Date().toISOString(),
        ...(st.embeddingCacheSizeMb !== undefined ? { embeddingCacheSizeMb: st.embeddingCacheSizeMb } : {}),
        backend: st.memoryBackend,
        target: `${target.hostname}:${port}`,
        ...(redisProbe.errorDetail ? { errorDetail: redisProbe.errorDetail } : {}),
        message: redisProbe.reachable
          ? `Connected to Redis memory store at ${target.hostname}:${port}.`
          : `Redis server at ${target.hostname}:${port} did not respond (${redisProbe.errorDetail || 'unreachable'}).`,
      });
    }

    const probe = await probeMemoryHttpEndpointServer(targetUrlStr, st.memoryBackend);
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    const message = probe.reachable && probe.httpStatus !== null && probe.httpStatus >= 200 && probe.httpStatus < 300
      ? `${defn.label} responded (HTTP ${probe.httpStatus}) at ${probe.probedUrl} (${elapsedMs}ms). ${pathMessage}`
      : probe.reachable
      ? `${defn.label} is listening at ${probe.probedUrl} (HTTP ${probe.httpStatus}; verify endpoint path or auth if unexpected) (${elapsedMs}ms). ${pathMessage}`
      : `Could not reach ${defn.label} at ${probe.target}${probe.errorDetail ? ` (${probe.errorDetail})` : ''}. ${pathMessage}`;

    return res.json({
      success: true,
      reachable: probe.reachable,
      httpStatus: probe.httpStatus,
      pathWritable,
      pathStatus,
      latencyMs: elapsedMs,
      checkedAt: new Date().toISOString(),
      ...(st.embeddingCacheSizeMb !== undefined ? { embeddingCacheSizeMb: st.embeddingCacheSizeMb } : {}),
      backend: st.memoryBackend,
      target: probe.target,
      probedUrl: probe.probedUrl,
      ...(probe.errorDetail ? { errorDetail: probe.errorDetail } : {}),
      message,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err?.message || 'Invalid memory backend URL.',
    });
  }
});

  return router;
}
