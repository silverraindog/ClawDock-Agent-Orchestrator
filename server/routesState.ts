/**
 * System health, persistence/state endpoints, schema migrations, gateway onboarding,
 * aggregate resources, chat simulation, and app version routes.
 */

import fs from 'node:fs';
import path from 'node:path';
import express, { type Router } from 'express';
import { parseSemver, toSemverMetadata } from '../src/utils/semver';
import { isSafeContainerRef, runGitFileSync } from './dockerExec';
import { hasDockerControlChannel, queryDockerContainerStats, type AgentTelemetryPoint } from './dockerControl';
import { inspectHostReadiness } from './hostReadiness';

export interface StateRouterDeps {
  getAgentStates: () => Record<string, any>;
  setAgentStates: (next: Record<string, any>) => void;
  agentStatsHistory: Record<string, any>;
  getCachedLLMHealth: () => { timestamp: number; data: any } | null;
  checkLLMProvidersHealth: (force?: boolean) => Promise<any>;
  configMigrator: any;
  generateAgentPoint: (...args: any[]) => any;
  getSerializedAgentStates: (...args: any[]) => any;
  inspectOpenClawConfigFiles: (...args: any[]) => any;
  loadClawdockPersistence: () => any;
  mergePersistenceSafelyServer: (...args: any[]) => any;
  normalizePersistenceVersionsAndSecrets: (...args: any[]) => any;
  reconcileWithDocker: () => Promise<any>;
  saveClawdockPersistence: (...args: any[]) => any;
  savePersistentState: () => void;
  syncOpenClawGatewayConfig: (...args: any[]) => any;
}

export function createStateRouter(deps: StateRouterDeps): Router {
  const {
    agentStatsHistory,
    checkLLMProvidersHealth,
    configMigrator,
    generateAgentPoint,
    getSerializedAgentStates,
    inspectOpenClawConfigFiles,
    loadClawdockPersistence,
    mergePersistenceSafelyServer,
    normalizePersistenceVersionsAndSecrets,
    reconcileWithDocker,
    saveClawdockPersistence,
    savePersistentState,
    syncOpenClawGatewayConfig,
  } = deps;
  const router = express.Router();

router.get('/api/health', async (req, res) => {
  const uptime = process.uptime();
  const timestamp = new Date().toISOString();
  const isLightPing = req.query.ping === '1' || req.query.ping === 'true' || req.query.light === '1';
  if (isLightPing) {
    return res.json({ status: 'ok', uptime, timestamp });
  }
  try {
    const force = req.query.refresh === 'true' || req.query.force === 'true';
    const healthPromise = checkLLMProvidersHealth(force);
    const llmHealth = force
      ? await healthPromise
      : await Promise.race([
          healthPromise,
          new Promise<any | null>((resolve) => setTimeout(() => resolve(deps.getCachedLLMHealth()?.data ?? null), 2500)),
        ]);
    if (!llmHealth) {
      return res.json({ status: 'ok', uptime, timestamp, llmPending: true });
    }
    return res.json({
      status: 'ok',
      uptime,
      timestamp,
      llm: llmHealth,
      providers: llmHealth.providers,
      fallbackAgents: llmHealth.fallbackAgents || []
    });
  } catch (err: any) {
    res.json({
      status: 'ok',
      uptime,
      timestamp,
      error: err.message
    });
  }
});

router.all(['/api/persistence/commit', '/api/persistence/commit/'], (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');

  const method = (req.method || 'GET').toUpperCase();

  if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'OPTIONS' && method !== 'PATCH' && method !== 'DELETE') {
    res.setHeader('Allow', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    const stackTrace = new Error(`HTTP 405 Method Interceptor: Method '${req.method}' not allowed on route '/api/persistence/commit'`).stack || '';
    (req as any).stackTrace = stackTrace;
    return res.status(405).json({
      error: 'Method Not Allowed',
      method: req.method,
      pathname: '/api/persistence/commit',
      allowedMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
      stackTrace,
      timestamp: new Date().toISOString()
    });
  }

  if (method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    return res.json({ success: true, allowedMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'] });
  }

  if (method === 'GET') {
    try {
      const current = loadClawdockPersistence();
      return res.json({
        success: true,
        data: current,
        lastCommitted: current.lastCommitted || null,
        commitHistory: current.commitHistory || []
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  try {
    const { agentId, config, meta, timestamp } = req.body || {};
    const current = loadClawdockPersistence();
    const commitTs = timestamp || new Date().toISOString();

    const commitHistory = Array.isArray(current.commitHistory) ? [...current.commitHistory] : [];
    commitHistory.unshift({
      id: `commit-${agentId || 'global'}-${Date.now()}`,
      agentId,
      timestamp: commitTs,
      meta: meta || {}
    });

    const patch: Record<string, any> = {
      commitHistory: commitHistory.slice(0, 50),
      lastCommitted: {
        agentId,
        timestamp: commitTs,
        meta: meta || {}
      }
    };
    if (agentId && config) {
      patch.configs = { [agentId]: config };
      if (agentId === 'openclaw' && config.gateway && typeof config.gateway === 'object') {
        patch.gateway = config.gateway;
      }
    }

    const contextLabel = `${method} /api/persistence/commit (${agentId || 'global'})`;
    const { next, isGatewayWrite } = mergePersistenceSafelyServer(current, patch, contextLabel);
    const { sanitizedData, sanitizedFields } = normalizePersistenceVersionsAndSecrets(next);
    saveClawdockPersistence(sanitizedData, contextLabel, isGatewayWrite);

    return res.json({
      success: true,
      committed: true,
      agentId,
      timestamp: commitTs,
      sanitizedFields,
      data: sanitizedData
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, committed: false, error: err.message });
  }
});

// Automated SQLite Schema Migration Status & Manual Trigger Endpoints
router.get('/api/migrations/status', (_req, res) => {
  try {
    return res.json({
      success: true,
      ...configMigrator.getMigrationStatus(),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to read migration status' });
  }
});

router.post('/api/migrations/run', (_req, res) => {
  try {
    const report = configMigrator.runMigrations([
      path.join(process.cwd(), 'data', 'clawdock'),
      '/data/clawdock',
      '/home/picoclaw/.picoclaw',
      '/home/picoclaw',
      '/home/sipeed/.picoclaw',
    ]);
    return res.json({
      ...report,
      status: configMigrator.getMigrationStatus(),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to execute migrations' });
  }
});

// JSON Persistence Endpoints with support for GET, POST, PUT, OPTIONS
router.all('/api/persistence', (req, res, next) => {
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  if (req.method === 'GET') {
    try {
      const data = loadClawdockPersistence();
      return res.json({ success: true, data });
    } catch (e: any) {
      return res.json({ success: true, data: {} });
    }
  }
  if (req.method === 'POST' || req.method === 'PUT') {
    try {
      const { key, value, data } = req.body || {};
      const current = loadClawdockPersistence();

      if (data && typeof data === 'object') {
        const contextLabel = `${req.method} /api/persistence (data)`;
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(current, data, contextLabel);
        const { sanitizedData, sanitizedFields } = normalizePersistenceVersionsAndSecrets(next);
        saveClawdockPersistence(sanitizedData, contextLabel, isGatewayWrite);
        return res.json({ success: true, sanitizedFields, data: sanitizedData });
      }

      if (key) {
        const contextLabel = `${req.method} /api/persistence (key=${key})`;
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(current, { [key]: value }, contextLabel);
        const { sanitizedData, sanitizedFields } = normalizePersistenceVersionsAndSecrets(next);
        saveClawdockPersistence(sanitizedData, contextLabel, isGatewayWrite || key === 'gateway' || key === 'configs');
        return res.json({ success: true, key, value: sanitizedData[key], sanitizedFields, data: sanitizedData });
      }

      if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        const contextLabel = `${req.method} /api/persistence`;
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(current, req.body, contextLabel);
        const { sanitizedData, sanitizedFields } = normalizePersistenceVersionsAndSecrets(next);
        saveClawdockPersistence(sanitizedData, contextLabel, isGatewayWrite);
        return res.json({ success: true, sanitizedFields, data: sanitizedData });
      }

      return res.json({ success: true, data: current });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }
  next();
});

// Presets CRUD endpoints live in server/routesPresets.ts

// Runtime Agent States Sync Endpoints (/api/state)
router.all('/api/state', async (req, res, next) => {
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  if (req.method === 'GET') {
    await reconcileWithDocker().catch(() => {});
    return res.json({
      success: true,
      agentStates: getSerializedAgentStates(),
      timestamp: new Date().toISOString()
    });
  }
  if (req.method === 'POST' || req.method === 'PUT') {
    const { agentStates: newStates } = req.body || {};
    if (newStates) {
      deps.setAgentStates({ ...deps.getAgentStates(), ...newStates });
      savePersistentState();
    }
    return res.json({ success: true, agentStates: deps.getAgentStates() });
  }
  next();
});

router.all(['/api/llm/health', '/api/health/llm', '/api/llm-health'], async (req, res) => {
  try {
    const force = req.query.refresh === 'true' || req.query.force === 'true';
    const health = await checkLLMProvidersHealth(force);
    res.json(health);
  } catch (err: any) {
    res.status(500).json({
      status: 'critical',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      error: err.message,
      providers: []
    });
  }
});

router.get(['/api/health/llm/stream', '/api/llm/health/stream'], (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as any).flushHeaders === 'function') {
    (res as any).flushHeaders();
  }

  let closed = false;

  const pushHealth = async () => {
    if (closed || res.writableEnded) return;
    try {
      const health = await checkLLMProvidersHealth(false);
      if (closed || res.writableEnded) return;
      res.write(`event: llm-health\ndata: ${JSON.stringify(health)}\n\n`);
    } catch (err: any) {
      if (closed || res.writableEnded) return;
      res.write(`event: llm-health-error\ndata: ${JSON.stringify({ error: err?.message || 'LLM health probe failed' })}\n\n`);
    }
  };

  void pushHealth();
  const timer = setInterval(() => void pushHealth(), 10000);
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
  });
});

router.get('/api/health/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as express.Response & { flushHeaders?: () => void }).flushHeaders === 'function') {
    (res as express.Response & { flushHeaders: () => void }).flushHeaders();
  }

  let closed = false;
  const push = () => {
    if (closed || res.writableEnded) return;
    res.write(
      `event: api-health\ndata: ${JSON.stringify({
        status: 'ok',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
      })}\n\n`
    );
  };

  push();
  const timer = setInterval(push, 10000);
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
  });
});

router.get('/api/agents/fleet/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as express.Response & { flushHeaders?: () => void }).flushHeaders === 'function') {
    (res as express.Response & { flushHeaders: () => void }).flushHeaders();
  }

  let closed = false;
  let lastSig = '';
  const push = () => {
    if (closed || res.writableEnded) return;
    try {
      const states = getSerializedAgentStates();
      const sig = JSON.stringify(states);
      if (sig === lastSig) return;
      lastSig = sig;
      res.write(
        `event: fleet\ndata: ${JSON.stringify({
          agentStates: states,
          timestamp: new Date().toISOString(),
        })}\n\n`
      );
    } catch {
      // Keep stream alive across transient read errors
    }
  };

  push();
  const timer = setInterval(push, 4000);
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
  });
});

router.get('/api/gateway/status', (_req, res) => {
  const persist = loadClawdockPersistence();
  const topGateway = persist?.gateway;
  const openclawGateway = persist?.configs?.openclaw?.gateway;
  const gwCandidates = [topGateway, openclawGateway].filter(g => g && typeof g === 'object' && !Array.isArray(g));
  const resolvedGateway =
    gwCandidates.find(g => typeof g.mode === 'string' && g.mode.trim() !== '') ||
    gwCandidates[0] ||
    null;
  const modeExistsInPersistence = Boolean(resolvedGateway?.mode && String(resolvedGateway.mode).trim() !== '');
  const fileInspection = inspectOpenClawConfigFiles();
  const hasClobberedFiles =
    fileInspection.missingGatewayFiles.length > 0 ||
    fileInspection.invalidSchemaFiles.length > 0 ||
    fileInspection.containerLogBlocked;
  const modeExists = modeExistsInPersistence && !hasClobberedFiles;

  return res.json({
    success: true,
    modeExists,
    modeExistsInPersistence,
    needsSetup: !modeExists,
    clobbered: !modeExists,
    gateway: resolvedGateway,
    mode: resolvedGateway?.mode || null,
    port: resolvedGateway?.port || 8082,
    bind: resolvedGateway?.bind || 'lan',
    checkedFiles: fileInspection.checkedFiles,
    missingFiles: fileInspection.missingGatewayFiles,
    invalidSchemaFiles: fileInspection.invalidSchemaFiles,
    containerLogBlocked: fileInspection.containerLogBlocked,
    timestamp: new Date().toISOString()
  });
});

router.all(['/api/gateway/onboard', '/api/gateway/onboard/', '/api/gateway/setup'], (req, res) => {
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const mode = (typeof body.mode === 'string' && body.mode.trim()) ? body.mode.trim() : 'local';
  const port = Number(body.port) || 8082;
  const bind = (typeof body.bind === 'string' && body.bind.trim()) ? body.bind.trim() : 'lan';
  const auth = (body.auth && typeof body.auth === 'object')
    ? body.auth
    : { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' };
  const auto = Boolean(body.auto);
  const onboardedAt = new Date().toISOString();
  const execLogs: string[] = [];

  try {
    const persist = loadClawdockPersistence();
    const existingGw = (persist.gateway && typeof persist.gateway === 'object') ? persist.gateway : {};
    const gatewayPayload = {
      ...existingGw,
      mode,
      port,
      bind,
      auth,
      onboardedAt
    };

    const contextLabel = `${req.method} /api/gateway/onboard`;
    const { next } = mergePersistenceSafelyServer(
      persist,
      {
        gateway: gatewayPayload,
        configs: {
          openclaw: {
            agentId: 'openclaw',
            gateway: gatewayPayload
          }
        }
      },
      contextLabel
    );
    saveClawdockPersistence(next, contextLabel, true);
    execLogs.push(`Updated persistence.json with gateway.mode="${mode}", port=${port}, bind="${bind}"`);

    const syncResult = syncOpenClawGatewayConfig({
      mode,
      port,
      bind,
      auth,
      restartIfNeeded: body.restartContainer !== false
    });
    execLogs.push(...syncResult.execLogs);

    if (!deps.getAgentStates()['openclaw']) {
      deps.getAgentStates()['openclaw'] = { status: 'stopped', containerId: 'c_openclaw', logs: [] };
    }
    deps.getAgentStates()['openclaw'].logs.push(
      `[${new Date().toLocaleTimeString()}] [gateway] ${auto ? 'Auto-onboarded' : 'Onboarded'} OpenClaw gateway with gateway.mode=${mode} (port=${port}, bind=${bind})`
    );
    savePersistentState();

    return res.json({
      success: true,
      modeExists: true,
      auto,
      gateway: gatewayPayload,
      containerOnboarded: syncResult.containerOnboarded,
      containerRestarted: syncResult.containerRestarted,
      containerName: syncResult.containerName || undefined,
      execLogs,
      message: `Gateway initialized with mode="${mode}" in persistence.json and OpenClaw configuration.`,
      timestamp: onboardedAt
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to onboard gateway',
      execLogs
    });
  }
});

router.get(['/api/resources', '/api/docker/resources', '/api/agents/resources'], async (_req, res) => {
  try {
    const agentIds = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const;
    const states = deps.getAgentStates();
    const dockerLive = hasDockerControlChannel();

    const entries = await Promise.all(
      agentIds.map(async (id) => {
        const st = states[id] || { status: 'stopped' };
        let livePoint: AgentTelemetryPoint | null = null;
        if (st.status === 'running' && dockerLive) {
          const ref = String(st.containerName || st.containerId || id);
          if (ref && isSafeContainerRef(ref)) {
            livePoint = await queryDockerContainerStats(ref);
          }
        }
        if (livePoint && livePoint.available !== false) {
          if (!agentStatsHistory[id]) agentStatsHistory[id] = [];
          agentStatsHistory[id].push(livePoint);
          if (agentStatsHistory[id].length > 24) agentStatsHistory[id].shift();
        }
        const history = agentStatsHistory[id] || [];
        const latest = livePoint || history[history.length - 1] || generateAgentPoint(id, st.status);
        const available = latest?.available !== false && typeof latest?.cpu === 'number';
        return [
          id,
          {
            agentId: id,
            status: st.status,
            available,
            reason: available ? undefined : latest?.reason || (st.status !== 'running' ? 'Agent offline' : 'Docker stats unavailable'),
            cpuUsagePct: available ? latest.cpu : null,
            memoryUsageMb: available ? latest.memoryMb ?? null : null,
            memoryUsagePct: available ? latest.memoryPct ?? null : null,
          },
        ] as const;
      })
    );

    const resources: Record<string, any> = Object.fromEntries(entries);
    res.json({ success: true, resources, timestamp: new Date().toISOString() });
  } catch (err: any) {
    console.error(`[Server Error] Exception in GET /api/resources:`, err);
    res.status(500).json({ success: false, error: err.message || 'Internal Server Error' });
  }
});

interface ChatToolTrace {
  id: string;
  tool: string;
  args: Record<string, any>;
  status: 'running' | 'completed' | 'error';
  result: string;
  durationMs: number;
}

async function buildAgentChatInspection(agentIdRaw: unknown, messageRaw: unknown) {
  const agentId = typeof agentIdRaw === 'string' && agentIdRaw.trim() ? agentIdRaw.trim() : 'hermes-agent';
  const message = typeof messageRaw === 'string' ? messageRaw.trim() : '';
  const agentNames: Record<string, string> = {
    'hermes-agent': 'Hermes Agent',
    zeroclaw: 'ZeroClaw',
    openclaw: 'OpenClaw',
    picoclaw: 'PicoClaw',
  };
  const name = agentNames[agentId] || 'Agent';

  const states = deps.getAgentStates();
  const runtimeState = states[agentId] || { status: 'stopped', dockerImage: `ghcr.io/silverraindog/clawdock-${agentId}:latest` };
  const containerRef = String(runtimeState.containerName || runtimeState.containerId || agentId);

  const t0 = Date.now();
  let liveStats: AgentTelemetryPoint | null = null;
  if (runtimeState.status === 'running' && hasDockerControlChannel() && isSafeContainerRef(containerRef)) {
    liveStats = await queryDockerContainerStats(containerRef);
  }
  const runtimeDur = Math.max(4, Date.now() - t0);

  const t1 = Date.now();
  const hostReadiness = inspectHostReadiness();
  const readinessDur = Math.max(3, Date.now() - t1);

  const t2 = Date.now();
  const persistence = loadClawdockPersistence() || {};
  const persistedCfg = (persistence.configs && persistence.configs[agentId]) || {};
  const provider = persistedCfg?.model?.provider || 'default';
  const modelName = persistedCfg?.model?.model || 'unconfigured';
  const memoryBackend = persistedCfg?.storage?.memoryBackend || persistedCfg?.everos?.enabled ? 'everos' : 'sqlite';
  const everosUrl = persistedCfg?.everos?.baseUrl || persistedCfg?.storage?.vectorDbUrl || 'http://everos:8888';
  const cfgDur = Math.max(2, Date.now() - t2);

  const toolCalls: ChatToolTrace[] = [
    {
      id: `tc_runtime_${Date.now()}`,
      tool: 'inspect_agent_runtime',
      args: { agentId, containerRef },
      status: 'completed',
      durationMs: runtimeDur,
      result: JSON.stringify({
        status: runtimeState.status || 'stopped',
        containerId: runtimeState.containerId || null,
        image: runtimeState.dockerImage || null,
        cpuUsagePct: liveStats?.cpu ?? null,
        memoryUsageMb: liveStats?.memoryMb ?? null,
      }),
    },
    {
      id: `tc_readiness_${Date.now() + 1}`,
      tool: 'inspect_host_readiness',
      args: { checkEverosToml: true, checkDockerSocket: true },
      status: 'completed',
      durationMs: readinessDur,
      result: JSON.stringify({
        ready: hostReadiness.ready,
        dockerAvailable: hostReadiness.dockerAvailable,
        everosTomlStatus: hostReadiness.everosToml?.status,
        remediationCount: hostReadiness.remediationCommands?.length || 0,
      }),
    },
    {
      id: `tc_config_${Date.now() + 2}`,
      tool: 'inspect_agent_config',
      args: { agentId, scope: ['model', 'memory', 'everos'] },
      status: 'completed',
      durationMs: cfgDur,
      result: JSON.stringify({
        provider,
        model: modelName,
        memoryBackend,
        everosUrl,
      }),
    },
  ];

  const reasoningSteps = [
    `1. Inspected live runtime for ${agentId} (status=${runtimeState.status || 'stopped'}, container=${containerRef})`,
    `2. Verified host readiness (docker=${hostReadiness.dockerAvailable ? 'connected' : 'offline'}, everos.toml=${hostReadiness.everosToml?.status || 'unknown'})`,
    `3. Read persisted ${name} config (provider=${provider}, model=${modelName}, memory=${memoryBackend})`,
    `4. Synthesized grounded operator report for "${message.slice(0, 60)}"`,
  ];

  const lower = message.toLowerCase();
  const statsLine =
    liveStats && liveStats.available !== false
      ? `CPU ${liveStats.cpu ?? 'N/A'}% / RAM ${liveStats.memoryMb ?? 'N/A'} MiB`
      : runtimeState.status === 'running'
        ? 'Docker stats unavailable'
        : 'Container offline';

  let content = `**[${name} Runtime Inspection]**\n- **Container State**: \`${runtimeState.status || 'stopped'}\` (\`${containerRef}\`, ${statsLine})\n- **Docker Socket**: ${hostReadiness.dockerAvailable ? 'Connected' : 'Offline — run Host Setup Wizard'}\n- **Model Profile**: \`${provider}\` / \`${modelName}\`\n- **Memory Backend**: \`${memoryBackend}\` (${everosUrl})\n\nTask received: "${message}"`;

  if (lower.includes('docker') || lower.includes('status') || lower.includes('health')) {
    const remediation = hostReadiness.remediationCommands?.length
      ? `\n\n**Pending Remediations (${hostReadiness.remediationCommands.length}):**\n${hostReadiness.remediationCommands.map((cmd: string) => `- \`${cmd}\``).join('\n')}`
      : '\n\nNo host remediation commands pending.';
    content = `**[${name} Diagnostics]**\n- **Runtime Status**: \`${runtimeState.status || 'stopped'}\` (${statsLine})\n- **Image**: \`${runtimeState.dockerImage || 'unassigned'}\`\n- **Host Socket**: \`${hostReadiness.socketPath}\` (${hostReadiness.dockerAvailable ? 'reachable' : 'offline'})\n- **EverOS TOML**: \`${hostReadiness.everosToml?.status || 'unknown'}\`${remediation}`;
  } else if (lower.includes('code') || lower.includes('python')) {
    content = `Here is a verified host inspection snippet for **${name}** (\`${containerRef}\`):\n\n\`\`\`python\nimport docker\n\nclient = docker.from_env()\ncontainer = client.containers.get("${containerRef}")\nprint(container.status, container.image.tags)\n\`\`\`\n\nWorkspace edits can be applied to the mounted \`/workspace\` volume.`;
  }

  return {
    id: 'msg_' + Date.now(),
    sender: 'agent' as const,
    agentId,
    content,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    reasoningSteps,
    toolCalls,
  };
}

// Agent chat inspection & execution
router.post('/api/chat', async (req, res) => {
  try {
    const { agentId, message } = req.body && typeof req.body === 'object' ? req.body : {};
    const payload = await buildAgentChatInspection(agentId, message);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Chat inspection failed' });
  }
});

router.post('/api/chat/stream', async (req, res) => {
  const { agentId, message } = req.body && typeof req.body === 'object' ? req.body : {};
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as any).flushHeaders === 'function') {
    (res as any).flushHeaders();
  }

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
    }
  });
  const sendSse = (event: string, data: unknown) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  try {
    const result = await buildAgentChatInspection(agentId, message);
    for (const tc of result.toolCalls) {
      if (closed) break;
      sendSse('tool_call', { id: tc.id, tool: tc.tool, args: tc.args, status: 'running' });
      await new Promise((r) => setTimeout(r, 45));
      sendSse('tool_result', tc);
    }

    const words = result.content.split(/(?<=\s)/);
    const chunkSize = Math.max(4, Math.ceil(words.length / 8));
    for (let i = 0; i < words.length; i += chunkSize) {
      if (closed) break;
      const chunk = words.slice(i, i + chunkSize).join('');
      sendSse('delta', { chunk });
      await new Promise((r) => setTimeout(r, 25));
    }

    sendSse('done', result);
  } catch (err: any) {
    sendSse('error', { message: err?.message || 'Chat stream failed' });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// App Version Endpoint (preferring APP_VERSION env var, falling back to git tag or package version)
router.get('/api/app/version', (_req, res) => {
  const envVersion = (process.env.APP_VERSION || '').trim();
  let gitTag = '';
  let buildHash = '';
  let buildTimestamp = '';

  try {
    gitTag = runGitFileSync(['describe', '--tags', '--abbrev=0'], { timeout: 1000 }).trim();
  } catch (err) {
    try {
      gitTag = runGitFileSync(['describe', '--tags', '--always'], { timeout: 1000 }).trim();
    } catch (e) {}
  }

  try {
    buildHash = runGitFileSync(['rev-parse', 'HEAD'], { timeout: 1000 }).trim();
    buildTimestamp = runGitFileSync(['log', '-1', '--format=%ct'], { timeout: 1000 }).trim();
  } catch (e) {}

  let packageVersion = '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      packageVersion = pkg.version.trim();
    }
  } catch (err) {}

  const parsedEnvSemver = envVersion ? parseSemver(envVersion, { allowLeadingV: true }) : null;
  const parsedGitSemver = parseSemver(gitTag, { allowLeadingV: true });
  const parsedPkgSemver = packageVersion ? parseSemver(packageVersion, { allowLeadingV: true }) : null;

  let source: 'env' | 'git' | 'package' | 'default' = 'default';
  let rawVersion = 'dev';
  let finalTag = 'dev';

  if (envVersion && envVersion.toLowerCase() !== 'dev') {
    source = 'env';
    rawVersion = parsedEnvSemver ? parsedEnvSemver.version : envVersion;
    finalTag = parsedEnvSemver ? `v${parsedEnvSemver.version}` : envVersion;
  } else if (parsedGitSemver) {
    source = 'git';
    rawVersion = parsedGitSemver.version;
    finalTag = `v${parsedGitSemver.version}`;
  } else if (packageVersion) {
    source = 'package';
    rawVersion = parsedPkgSemver ? parsedPkgSemver.version : packageVersion;
    finalTag = `v${rawVersion}`;
  } else if (gitTag && !gitTag.includes('fatal') && gitTag.length < 25) {
    source = 'git';
    rawVersion = gitTag.replace(/^v/i, '');
    finalTag = gitTag;
  } else if (envVersion) {
    source = 'env';
    rawVersion = envVersion;
    finalTag = envVersion;
  }

  const fallbackPkg = parsedPkgSemver ? parsedPkgSemver.version : (packageVersion || '0.0.0');
  const semver = toSemverMetadata(
    source === 'env' && parsedEnvSemver
      ? parsedEnvSemver.version
      : source === 'git' && parsedGitSemver
        ? parsedGitSemver.version
        : fallbackPkg,
    fallbackPkg
  );

  res.json({
    success: true,
    version: finalTag,
    appVersion: rawVersion,
    source,
    rawGitTag: gitTag,
    packageVersion: fallbackPkg,
    semver,
    buildHash,
    buildTimestamp: buildTimestamp ? new Date(parseInt(buildTimestamp) * 1000).toISOString() : 'Unknown'
  });
});

  return router;
}
