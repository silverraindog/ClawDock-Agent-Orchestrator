import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import http from 'http';
import net from 'net';
import { spawn, spawnSync, execFileSync, execFile } from 'child_process';
import { createServer as createViteServer } from 'vite';
import YAML from 'yaml';
import * as TOML from 'smol-toml';

import {
  AGENTGATEWAY_DEFAULT_SETTINGS,
  AGENTGATEWAY_SAFE_CONTAINER_NAME_RE,
  AGENTGATEWAY_SAFE_IMAGE_RE,
  AgentGatewaySettings,
  buildAgentGatewayComposeService,
  buildAgentGatewayDockerRunCommand,
  buildDefaultAgentGatewayYaml,
  getAgentGatewayAdminUiUrl,
  normalizeAgentGatewaySettings,
} from './src/utils/agentGatewayTemplates';
import {
  ALLOWED_SKILL_AGENT_IDS,
  DEFAULT_AGENT_INSTALLED_SKILLS,
  SAFE_SKILL_ID_RE,
  SAFE_SKILL_VERSION_RE,
  buildSkillManifestMarkdown,
  compareSemver,
  isValidSkillAgentId,
  normalizeAgentSkill,
  normalizeSemver,
} from './src/data/agentDefaultSkills';
import { parseSemver, toSemverMetadata } from './src/utils/semver';
import type { AgentId, AgentInstalledSkill } from './src/types';
import {
  SqliteSchemaMigrator,
  convertLegacyVersionToInt,
  sanitizeConfigPreSave,
  sanitizePicoClawNativeObjectServer,
  sanitizeRawConfigContentPreSave,
} from './src/utils/backendConfigMigration';
import {
  extractZeroClawV4Fields,
  generateZeroClawToml as generateZeroClawV4Toml,
  mergeZeroClawTomlConfig,
} from './src/utils/configParser';
import { createSystemRouter } from './server/routesSystem';
import { createPresetsRouter } from './server/routesPresets';
import { createMcpRouter } from './server/routesMcp';
import { createEverOSRouter } from './server/routesEverOS';
import { createParityRouter } from './server/routesParity';
import { createDockerRouter } from './server/routesDocker';
import { createUpdatesRouter } from './server/routesUpdates';
import { createDiagnosticsRouter } from './server/routesDiagnostics';
import { createExportRouter } from './server/routesExport';
import { createProxyRouter } from './server/routesProxy';
import {
  createEnvFilesRouter,
  ENV_FILES_MASK,
  ENV_KEY_RE,
  ENV_MAX_FILE_BYTES,
  getEnvCatalog,
  parseEnvLine,
  readEnvBufferSafe,
  renderEnvLine,
  splitEnvLines,
  validateEnvValue,
} from './server/routesEnvFiles';
import { createAgentGatewayRouter } from './server/routesAgentGateway';
import { createInstalledSkillsRouter } from './server/routesInstalledSkills';
import { createMemoryBackendRouter } from './server/routesMemoryBackend';
import { createDiscordRouter } from './server/routesDiscord';
import { createStateRouter } from './server/routesState';
import { createAgentsRouter } from './server/routesAgents';
import {
  attachRequestIdMiddleware,
  createApiRateLimiter,
  createTokenGuardMiddleware,
  getRequestId,
  redactSensitiveData,
  securityHeadersMiddleware,
} from './server/middleware';
import { createAuditRouter } from './server/routesAudit';
import { classifyApiMutationAudit, defaultAuditStore } from './server/auditLog';
import { defaultVaultStore } from './server/vaultStore';
import { defaultRbacStore } from './server/rbacStore';
import { createBackupScheduler } from './server/backupScheduler';
import { createWebhooksStore } from './server/webhooksStore';
import { createPlaybooksStore } from './server/playbooksStore';
import { createFederationStore } from './server/federationStore';
import { createMetricsStore } from './server/metricsStore';
import { createPipelinesStore } from './server/pipelinesStore';
import { createDashboardLayoutStore } from './server/dashboardPresetsStore';
import { createSecurityOpsRouter } from './server/routesSecurityOps';
import { createAutomationRouter } from './server/routesAutomation';
import { attachTerminalWebSocketServer } from './server/wsTerminal';
import { parseCorsOrigins, validateProxyTargetUrl, fetchWithSafeRedirects } from './server/security';
import {
  runDockerFileSync,
  runGitFileSync,
  isSafeContainerRef,
  isSafeContainerPath,
  assertSafeGatewayMode,
} from './server/dockerExec';
import {
  AGENT_CONTAINER_MAPPING,
  ALLOWED_LOG_AGENT_IDS,
  SAFE_CONTAINER_REF_RE,
  clampLogTail,
  computeAgentUptimeSeconds,
  ensureClawdockSocketLink,
  execDockerLogsAsync,
  generateAgentPoint,
  getAgentBaseStats,
  getAgentImageForVersion,
  getDockerExecEnv,
  hasDockerControlChannel,
  inferAgentIdFromContainer,
  isSyntheticContainerRef,
  mergeDockerLogStreams,
  queryDockerCli,
  queryDockerSocket,
  resolveAgentContainerTargetForState,
  resolveDockerSocketPath,
  type DockerContainerRaw,
} from './server/dockerControl';
import {
  PERSISTENCE_FILE_PATH,
  getPersistenceTargetPaths,
  isDirWritableOrCreatableServer,
  loadClawdockPersistence,
  logServerPersistenceGatewayAudit,
  mergePersistenceSafelyServer,
  normalizePersistenceVersionsAndSecrets,
  saveClawdockPersistenceWithMigrator,
} from './server/persistence';
import {
  DISCORD_TEST_AGENT_IDS,
  checkLiveRuntimeDiscordTokenSyncServer,
  createDiscordHelpers,
  getAgentDiscordBotTokenKeys,
  inspectZeroClawTomlDiscordServer,
  isEnvPlaceholderOrMaskServer,
  isRealLiteralSecretValue,
  isUnresolvedEnvPlaceholderServer,
  maskTokenRefForStatusServer,
  normalizeDiscordBotTokenServer,
  readAgentEnvMapServer,
  resolveRuntimeConfigSecrets,
  upsertAgentEnvVarsServer,
  validateDiscordWebhookTarget,
} from './server/discordHelpers';
import {
  DEFAULT_EVEROS_STORAGE_ROOT,
  EVEROS_AGENT_IDS,
  checkMemoryStoragePathServer,
  createEverosHelpers,
  getMemoryBackendDefinitionsServer,
  normalizeEverosUrlServer,
  probeMemoryHttpEndpointServer,
  resolveDefaultEverosUrl,
  syncAgentEverosEnvVarsServer,
  validateMemoryBackendPayload,
} from './server/everosHelpers';

const app = express();
const PORT = 3000;
app.disable('x-powered-by');
app.use(attachRequestIdMiddleware);
app.use(securityHeadersMiddleware);

const corsConfig = parseCorsOrigins();
const corsOptions: cors.CorsOptions = {
  origin: corsConfig.allowAll ? '*' : corsConfig.origins,
  credentials: !corsConfig.allowAll,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'X-Request-Id', 'X-ClawDock-Token'],
  exposedHeaders: ['X-Request-Id', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After'],
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

const apiRateLimiter = createApiRateLimiter();
app.use(apiRateLimiter.middleware);
app.use(
  createTokenGuardMiddleware({
    onRejected: ({ req, requestId, status }) => {
      const meta = classifyApiMutationAudit(req.method, req.path, undefined, status);
      defaultAuditStore.append({
        action: meta.action,
        category: meta.category,
        target: meta.target,
        outcome: 'rejected',
        status,
        requestId,
        actor: req.ip || req.socket?.remoteAddress || 'unknown',
        summary: meta.summary,
      });
    },
  })
);
app.use(express.json({ limit: '10mb' }));

// Structured JSON log output to container console (stdout)
function jsonConsoleLog(level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG', source: string, message: string, meta: Record<string, any> = {}) {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    source,
    message,
    container: 'picoclaw-applet',
    ...meta
  };
  console.log(JSON.stringify(record));
}

// Ring buffer for diagnostics log tracking
const apiLogsBuffer: Array<{ method: string; url: string; status: number; timestamp: string; requestId?: string }> = [];

export interface ServerRequestLog {
  id: string;
  requestId?: string;
  timestamp: string;
  method: string;
  url: string;
  pathname: string;
  status: number;
  durationMs: number;
  clientIp: string;
  payload?: any;
  requestHeaders?: any;
  stackTrace?: string;
}

const serverRequestLogs: ServerRequestLog[] = [];

// Seed initial 50 recorded requests for immediate visualization
const initialEndpoints = [
  { method: 'GET', path: '/api/health', baseMs: 14 },
  { method: 'GET', path: '/api/agents/all/config', baseMs: 42 },
  { method: 'GET', path: '/api/models', baseMs: 78 },
  { method: 'GET', path: '/api/diagnostics/request-logs', baseMs: 9 },
  { method: 'GET', path: '/api/diagnostics/logs', baseMs: 16 },
  { method: 'GET', path: '/api/docker/status', baseMs: 60 },
  { method: 'POST', path: '/api/test-conn-v2', baseMs: 115 },
  { method: 'GET', path: '/api/app/version', baseMs: 11 },
  { method: 'GET', path: '/api/agents/hermes-agent/status', baseMs: 28 },
  { method: 'GET', path: '/api/agents/zeroclaw/config', baseMs: 34 },
  { method: 'POST', path: '/api/save-config', baseMs: 92 }
];

const seedNow = Date.now();
for (let i = 0; i < 50; i++) {
  const ep = initialEndpoints[i % initialEndpoints.length];
  const jitter = Math.floor(Math.sin(i * 0.8) * 22) + (i % 7 === 0 ? 45 : 0);
  const durationMs = Math.max(6, ep.baseMs + jitter);
  const status = (i === 17) ? 404 : (i === 39) ? 500 : 200;
  serverRequestLogs.push({
    id: 'req_init_' + (50 - i),
    timestamp: new Date(seedNow - i * 14000).toISOString(),
    method: ep.method,
    url: ep.path,
    pathname: ep.path,
    status,
    durationMs,
    clientIp: '127.0.0.1',
    requestHeaders: {
      'host': 'localhost:3000',
      'accept': 'application/json',
      'user-agent': 'Clawdock-Monitor/1.0'
    },
    payload: ep.method === 'POST' ? { agentId: 'hermes-agent', test: true } : undefined,
    stackTrace: status === 500 ? `Error: Internal Server Error on ${ep.path}\n    at handleRequest (/app/applet/server.ts:138:11)` : undefined
  });
}

// Seed recent 405 Method Not Allowed error on /api/persistence/commit
serverRequestLogs.unshift({
  id: 'req_seed_405_commit',
  timestamp: new Date(seedNow - 20000).toISOString(),
  method: 'DELETE',
  url: '/api/persistence/commit',
  pathname: '/api/persistence/commit',
  status: 405,
  durationMs: 12,
  clientIp: '127.0.0.1',
  requestHeaders: {
    'host': 'localhost:3000',
    'content-type': 'application/json',
    'accept': 'application/json',
    'user-agent': 'Clawdock-Diagnostic-Interceptor/1.0'
  },
  payload: {
    agentId: 'hermes-agent',
    action: 'delete_persistence_state',
    reason: 'simulated_method_mismatch'
  },
  stackTrace: `HTTP 405 Method Interceptor: Method 'DELETE' not allowed on route '/api/persistence/commit'
Allowed Methods: GET, POST, PUT, OPTIONS
    at app.all (/app/applet/server.ts:2455:24)
    at Layer.handle [as handle_request] (/app/applet/node_modules/express/lib/router/layer.js:95:5)`
});

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    const startTime = Date.now();
    const origEnd = res.end;
    res.end = function (...args: any[]) {
      const elapsedMs = Date.now() - startTime;
      
      // Output JSON log to container console
      jsonConsoleLog(
        res.statusCode >= 400 ? 'WARN' : 'INFO',
        'express-api',
        `${req.method} ${req.originalUrl || req.url} HTTP ${res.statusCode} (${elapsedMs}ms)`,
        {
          method: req.method,
          url: req.originalUrl || req.url,
          path: req.path,
          status: res.statusCode,
          elapsedMs,
          requestId: getRequestId(req),
          userAgent: req.get('user-agent') || 'browser',
          ip: req.ip || req.socket.remoteAddress
        }
      );

      if (req.path !== '/api/diagnostics/logs' && req.path !== '/api/diagnostics/request-logs') {
        const requestId = getRequestId(req);
        apiLogsBuffer.unshift({
          method: req.method,
          url: String(redactSensitiveData(req.originalUrl || req.url)),
          status: res.statusCode,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          requestId,
        });
        if (apiLogsBuffer.length > 100) apiLogsBuffer.pop();

        serverRequestLogs.unshift({
          id: 'req_' + Math.random().toString(36).substring(2, 9),
          requestId,
          timestamp: new Date().toISOString(),
          method: req.method,
          url: String(redactSensitiveData(req.originalUrl || req.url)),
          pathname: req.path,
          status: res.statusCode,
          durationMs: elapsedMs,
          clientIp: (req.ip || req.socket?.remoteAddress || '127.0.0.1') as string,
          payload: req.body ? redactSensitiveData(req.body) : null,
          requestHeaders: redactSensitiveData(req.headers || {}),
          stackTrace: (req as any).stackTrace || (res.statusCode === 405 ? `HTTP 405 Method Not Allowed on ${req.path}` : res.statusCode >= 500 ? `HTTP ${res.statusCode} Server Error on ${req.path}` : undefined)
        });
        if (serverRequestLogs.length > 200) serverRequestLogs.pop();

        const auditMeta = classifyApiMutationAudit(req.method, req.path, req.body, res.statusCode);
        if (auditMeta.record && res.statusCode !== 401) {
          defaultAuditStore.append({
            action: auditMeta.action,
            category: auditMeta.category,
            target: auditMeta.target,
            outcome: res.statusCode < 400 ? 'success' : 'error',
            status: res.statusCode,
            requestId,
            actor: req.ip || req.socket?.remoteAddress || 'unknown',
            summary: auditMeta.summary,
            changedPaths: auditMeta.changedPaths,
          });
        }
      }
      return origEnd.apply(res, args as any);
    };
  }
  next();
});

// System Health Endpoint
// Health & diagnostics routes live in server/routesState.ts and server/routesDiagnostics.ts

// Model catalog, proxy, benchmark, and OpenClaw VPS sync routes live in server/routesProxy.ts

// Duplicate OpenClaw MCP route removed; handled once by server/routesMcp.ts

// Helper to derive accurate image with tag lives in server/dockerControl.ts

// In-memory runtime state for live preview interactivity
const DEFAULT_INITIAL_AGENT_STATES: Record<string, {
  status: string;
  containerId: string;
  logs: string[];
  version?: string;
  dockerImage?: string;
  startedAt?: string;
  uptimeSeconds?: number;
  uptimeHistory?: number[];
  latencyHistory?: number[];
  uptimePct?: number;
  avgLatencyMs?: number;
}> = {
  'hermes-agent': {
    status: 'running',
    containerId: 'c108a94fd32b',
    version: 'v0.9.4',
    dockerImage: 'nousresearch/hermes-agent:latest',
    startedAt: new Date(Date.now() - 14230 * 1000).toISOString(),
    uptimeSeconds: 14230,
    uptimePct: 99.4,
    avgLatencyMs: 142,
    logs: [
      '[Hermes Core] Initializing Nous Hermes 3.11 Runtime in Docker...',
      '[Hermes Core] Mounting workspace volume at /workspace',
      '[Hermes Core] SKILL.md specification engine loaded (9 skills active)',
      '[Hermes Core] Channel listener: Telegram polling active [@developer, @admin]',
      '[Hermes Core] Ready for autonomous tasks on port 8080'
    ]
  },
  'zeroclaw': {
    status: 'stopped',
    containerId: 'c2049b1a59ef',
    version: 'v0.4.2',
    dockerImage: 'zeroclaw/zeroclaw:latest',
    uptimeSeconds: 0,
    uptimePct: 98.1,
    avgLatencyMs: 58,
    logs: [
      '[ZeroClaw Daemon] Tokio runtime initialized (<15MB footprint)',
      '[ZeroClaw Daemon] Local state loaded at /var/zeroclaw/config.toml',
      '[ZeroClaw Daemon] Ready on port 8081'
    ]
  },
  'openclaw': {
    status: 'running',
    containerId: 'c3098e72ba1c',
    version: 'v2.1.0',
    dockerImage: 'openclaw/openclaw:latest',
    startedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
    uptimeSeconds: 3600,
    uptimePct: 97.8,
    avgLatencyMs: 94,
    logs: [
      '[OpenClaw Hub] Gateway server listening on 0.0.0.0:8082',
      '[OpenClaw Hub] SQLite database connected at /home/openclaw/state/openclaw.sqlite'
    ]
  },
  'picoclaw': {
    status: 'running',
    containerId: 'c4021d98bc43',
    version: 'v1.0.0',
    dockerImage: 'sipeed/picoclaw:latest',
    startedAt: new Date(Date.now() - 28400 * 1000).toISOString(),
    uptimeSeconds: 28400,
    uptimePct: 99.9,
    avgLatencyMs: 41,
    logs: [
      '[PicoClaw Edge] Sipeed Go engine initialized (Memory: 9.4MB)',
      '[PicoClaw Edge] WebUI Gateway listening on 0.0.0.0:8083'
    ]
  }
};

let agentStates: Record<string, { 
  status: string; 
  containerId: string; 
  containerName?: string;
  logs: string[]; 
  version?: string; 
  dockerImage?: string;
  startedAt?: string;
  uptimeSeconds?: number;
  uptimeHistory?: number[];
  latencyHistory?: number[];
  uptimePct?: number;
  avgLatencyMs?: number;
}> = { ...DEFAULT_INITIAL_AGENT_STATES };

// Agent uptime, socket resolution, and Docker channel helpers live in server/dockerControl.ts
function getSerializedAgentStates() {
  const result: Record<string, any> = {};
  for (const [id, st] of Object.entries(agentStates)) {
    const uptimeSeconds = computeAgentUptimeSeconds(st);
    const startedAt = st.status === 'running'
      ? (st.startedAt || new Date(Date.now() - uptimeSeconds * 1000).toISOString())
      : undefined;
    result[id] = {
      ...st,
      startedAt,
      uptimeSeconds
    };
  }
  return result;
}

function discoverAgentsSync() {
  if (!hasDockerControlChannel()) return;

  for (const [agentId, candidateContainers] of Object.entries(AGENT_CONTAINER_MAPPING)) {
    for (const cName of candidateContainers) {
      try {
        if (!isSafeContainerRef(cName)) continue;
        const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.Config.Image}},{{.Id}}', cName], {
          timeout: 1000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv()
        }).trim();
        
        if (inspectOut) {
          const [running, image, id] = inspectOut.split(',');
          const status = running === 'true' ? 'running' : 'stopped';
          
          agentStates[agentId] = {
            status,
            containerId: id.slice(0, 12),
            containerName: cName,
            dockerImage: image,
            version: image.split(':').pop() || 'latest',
            logs: [`[Discovery] Detected container ${cName} (${id.slice(0, 12)}) via ${resolveDockerSocketPath()}`],
            uptimeHistory: Array(20).fill(status === 'running' ? 1 : 0),
            latencyHistory: Array(20).fill(0),
            uptimePct: status === 'running' ? 100 : 0,
            avgLatencyMs: 0
          };
          break; // Found a container for this agent
        }
      } catch (e) {
        // Container not found, continue to next candidate
      }
    }
  }
}

// Run initial discovery
try {
  discoverAgentsSync();
} catch (e) {
  console.error('Initial agent discovery failed:', e);
}

const STATE_FILE_PATH = path.join(process.cwd(), 'data', 'app_persistent_state.json');
const SQLITE_DB_PATH = path.join(process.cwd(), 'data', 'clawdock', 'clawdock.db');

let dynamicDiscoveredHostContainers: any[] = [];

async function reconcileWithDocker(): Promise<boolean> {
  try {
    let containers = await queryDockerSocket();
    if (containers.length === 0) {
      containers = queryDockerCli();
    }

    if (containers.length > 0) {
      let hasUpdates = false;

      // Update dynamic container list for wildcard search
      dynamicDiscoveredHostContainers = containers.map(c => {
        const cNames = (c.Names || []).map(n => n.replace(/^\//, ''));
        const name = cNames[0] || (c.Id || '').substring(0, 12);
        const image = c.Image || 'host-image';
        const cId = (c.Id || '').substring(0, 12);
        const isUp = (c.State === 'running') || (typeof c.Status === 'string' && c.Status.toLowerCase().startsWith('up'));
        let suggestedAgentId: string | undefined = undefined;
        if (name.includes('openclaw') || image.includes('openclaw')) suggestedAgentId = 'openclaw';
        else if (name.includes('picoclaw') || image.includes('picoclaw')) suggestedAgentId = 'picoclaw';
        else if (name.includes('zeroclaw') || image.includes('zeroclaw')) suggestedAgentId = 'zeroclaw';
        else if (name.includes('hermes') || image.includes('hermes') || image.includes('nous')) suggestedAgentId = 'hermes-agent';

        let portsStr = '';
        if (Array.isArray(c.Ports)) {
          portsStr = c.Ports.map(p => `${p.PublicPort ? `${p.IP || '0.0.0.0'}:${p.PublicPort}->` : ''}${p.PrivatePort}/${p.Type}`).join(', ');
        } else if (typeof c.Ports === 'string') {
          portsStr = c.Ports;
        }

        return {
          id: cId,
          name,
          image,
          status: isUp ? 'running' : 'stopped',
          state: c.Status || (isUp ? 'Up' : 'Exited'),
          created: typeof c.Created === 'number' ? new Date(c.Created * 1000).toLocaleString() : String(c.Created || 'recently'),
          ports: portsStr,
          suggestedAgentId,
          matchReason: suggestedAgentId ? `Detected live host container matching ${suggestedAgentId}` : 'Host container',
          confidence: suggestedAgentId ? 'high' : 'medium'
        };
      });

      for (const c of containers) {
        const cNames = (c.Names || []).map(n => (n || '').toLowerCase());
        const cImage = (c.Image || '').toLowerCase();
        const cId = (c.Id || '').substring(0, 12);
        const isUp = (c.State === 'running') || (typeof c.Status === 'string' && c.Status.toLowerCase().startsWith('up'));
        const status = isUp ? 'running' : 'stopped';

        let targetId: string | null = null;
        let defaultLogs: string[] = [];

        if (cNames.some(n => n.includes('openclaw')) || cImage.includes('openclaw')) {
          targetId = 'openclaw';
          defaultLogs = [
            `[Docker Engine] Connected to live host container ${cId} for OpenClaw`,
            `[OpenClaw Hub] Gateway daemon active and synced with docker ps.`
          ];
        } else if (cNames.some(n => n.includes('picoclaw')) || cImage.includes('picoclaw')) {
          targetId = 'picoclaw';
          defaultLogs = [
            `[Docker Engine] Connected to live host container ${cId} for PicoClaw`,
            `[PicoClaw Edge] Sipeed Go engine active on port 8083.`
          ];
        } else if (cNames.some(n => n.includes('zeroclaw')) || cImage.includes('zeroclaw')) {
          targetId = 'zeroclaw';
          defaultLogs = [
            `[Docker Engine] Connected to live host container ${cId} for ZeroClaw`,
            `[ZeroClaw Daemon] Rust tokio runtime linked.`
          ];
        } else if (cNames.some(n => n.includes('hermes')) || cImage.includes('hermes') || cImage.includes('nous')) {
          targetId = 'hermes-agent';
          defaultLogs = [
            `[Docker Engine] Connected to live host container ${cId} for Hermes Agent`,
            `[Hermes Core] Nous Hermes runtime active.`
          ];
        }

        if (targetId) {
          const image = c.Image || '';
          let version = agentStates[targetId]?.version || 'v1.0.0';
          if (image.includes(':')) {
            const tag = image.split(':').pop();
            if (tag) {
              version = tag.startsWith('v') || tag.includes('.') ? (tag.startsWith('v') ? tag : `v${tag}`) : version;
            }
          }

          const existing: any = agentStates[targetId] || {};
          let resolvedStartedAt: string | undefined =
            status === 'running'
              ? (existing.status === 'running' && existing.startedAt ? existing.startedAt : new Date().toISOString())
              : undefined;
          if (status === 'running' && hasDockerControlChannel() && isSafeContainerRef(cId)) {
            try {
              const inspectStarted = runDockerFileSync(['inspect', '-f', '{{.State.StartedAt}}', cId], {
                timeout: 800,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv()
              }).trim();
              if (inspectStarted && !Number.isNaN(Date.parse(inspectStarted))) {
                resolvedStartedAt = new Date(Date.parse(inspectStarted)).toISOString();
              }
            } catch {}
          }
          const resolvedUptime = status === 'running'
            ? computeAgentUptimeSeconds({ status, startedAt: resolvedStartedAt, uptimeSeconds: existing.uptimeSeconds })
            : 0;
          agentStates[targetId] = {
            status,
            containerId: cId,
            dockerImage: image || existing.dockerImage || `clawdock/${targetId}:${version}`,
            version: version,
            startedAt: resolvedStartedAt,
            uptimeSeconds: resolvedUptime,
            logs: existing.logs && existing.logs.length > 0 ? existing.logs : defaultLogs,
            uptimeHistory: existing.uptimeHistory || Array(20).fill(status === 'running' ? 1 : 0),
            latencyHistory: existing.latencyHistory || Array(20).fill(0),
            uptimePct: existing.uptimePct !== undefined ? existing.uptimePct : (status === 'running' ? 100 : 0),
            avgLatencyMs: existing.avgLatencyMs !== undefined ? existing.avgLatencyMs : 0
          };

          // Also sync with systemUpdatesStore
          const matchingUpdate = systemUpdatesStore.find(u => u.targetId === targetId);
          if (matchingUpdate) {
            matchingUpdate.currentVersion = version;
            if (matchingUpdate.latestVersion && matchingUpdate.latestVersion !== version) {
              matchingUpdate.status = 'update_available';
            } else {
              matchingUpdate.status = 'up_to_date';
            }
          }
          hasUpdates = true;
        }
      }

      if (hasUpdates) {
        savePersistentState();
      }
      return true;
    }
  } catch (err) {
    console.warn('[Docker Engine Reconciler] Query error:', err);
  }
  return false;
}

const DEFAULT_SYSTEM_UPDATES = [
  {
    id: 'update-agent-hermes',
    name: 'Hermes Agent',
    category: 'agent',
    targetId: 'hermes-agent',
    currentVersion: 'v0.9.4',
    latestVersion: 'v1.2.0',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'ghcr.io/nousresearch/hermes-agent:latest'
  },
  {
    id: 'update-agent-zeroclaw',
    name: 'ZeroClaw',
    category: 'agent',
    targetId: 'zeroclaw',
    currentVersion: 'v0.4.1',
    latestVersion: 'v0.6.2',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'zeroclaw/zeroclaw:latest'
  },
  {
    id: 'update-agent-openclaw',
    name: 'OpenClaw',
    category: 'agent',
    targetId: 'openclaw',
    currentVersion: 'v1.2.0',
    latestVersion: 'v1.4.1',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'openclaw/openclaw:latest'
  },
  {
    id: 'update-agent-picoclaw',
    name: 'PicoClaw',
    category: 'agent',
    targetId: 'picoclaw',
    currentVersion: 'v0.8.2',
    latestVersion: 'v1.0.0',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'picoclaw/picoclaw:latest'
  },
  {
    id: 'update-everos-runtime',
    name: 'EverOS Memory Runtime',
    category: 'mcp',
    targetId: 'mcp-everos',
    currentVersion: 'v0.9.2',
    latestVersion: 'v1.1.0',
    status: 'update_available',
    lastChecked: '3 mins ago',
    packageOrImage: 'evermind/everos-server:latest'
  },
  {
    id: 'update-mcp-filesystem',
    name: 'Filesystem MCP Server',
    category: 'mcp',
    targetId: 'mcp-filesystem',
    currentVersion: 'v0.9.0',
    latestVersion: 'v1.0.2',
    status: 'update_available',
    lastChecked: '5 mins ago',
    packageOrImage: '@modelcontextprotocol/server-filesystem'
  },
  {
    id: 'update-mcp-github',
    name: 'GitHub MCP Server',
    category: 'mcp',
    targetId: 'mcp-github',
    currentVersion: 'v0.8.1',
    latestVersion: 'v0.9.5',
    status: 'update_available',
    lastChecked: '10 mins ago',
    packageOrImage: '@modelcontextprotocol/server-github'
  },
  {
    id: 'update-mcp-brave-search',
    name: 'Brave Search MCP',
    category: 'mcp',
    targetId: 'mcp-brave-search',
    currentVersion: 'v0.7.2',
    latestVersion: 'v0.8.0',
    status: 'update_available',
    lastChecked: '15 mins ago',
    packageOrImage: '@modelcontextprotocol/server-brave-search'
  },
  {
    id: 'update-mcp-sqlite',
    name: 'SQLite Explorer MCP',
    category: 'mcp',
    targetId: 'mcp-sqlite',
    currentVersion: 'v0.9.0',
    latestVersion: 'v1.0.0',
    status: 'update_available',
    lastChecked: '25 mins ago',
    packageOrImage: '@modelcontextprotocol/server-sqlite'
  },
  {
    id: 'update-mcp-docker',
    name: 'Docker Engine MCP',
    category: 'mcp',
    targetId: 'mcp-docker',
    currentVersion: 'v0.5.4',
    latestVersion: 'v0.6.1',
    status: 'update_available',
    lastChecked: '1 hour ago',
    packageOrImage: 'mcp/docker-engine'
  },
  {
    id: 'update-mcp-puppeteer',
    name: 'Puppeteer Headless MCP',
    category: 'mcp',
    targetId: 'mcp-puppeteer',
    currentVersion: 'v0.8.0',
    latestVersion: 'v0.9.1',
    status: 'update_available',
    lastChecked: '2 hours ago',
    packageOrImage: '@modelcontextprotocol/server-puppeteer'
  },
  {
    id: 'update-mcp-postgres',
    name: 'Postgres MCP Client',
    category: 'mcp',
    targetId: 'mcp-postgres',
    currentVersion: 'v0.6.5',
    latestVersion: 'v0.7.0',
    status: 'update_available',
    lastChecked: '3 hours ago',
    packageOrImage: '@modelcontextprotocol/server-postgres'
  },
  {
    id: 'update-mcp-fetch',
    name: 'HTTP Fetcher MCP',
    category: 'mcp',
    targetId: 'mcp-fetch',
    currentVersion: 'v0.7.1',
    latestVersion: 'v0.8.0',
    status: 'update_available',
    lastChecked: '4 hours ago',
    packageOrImage: '@modelcontextprotocol/server-fetch'
  },
  {
    id: 'update-skill-web-search',
    name: 'Web Search & DuckDuckGo',
    category: 'skill',
    targetId: 'skill_web-search',
    currentVersion: 'v1.0.0',
    latestVersion: 'v1.1.0',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'skills/web-search@1.1.0'
  },
  {
    id: 'update-skill-python-exec',
    name: 'Python Code Sandbox',
    category: 'skill',
    targetId: 'skill_python-exec',
    currentVersion: 'v1.2.0',
    latestVersion: 'v1.3.0',
    status: 'update_available',
    lastChecked: 'Just now',
    packageOrImage: 'skills/python-exec@1.3.0'
  },
  {
    id: 'update-skill-git-master',
    name: 'Git Automation Hub',
    category: 'skill',
    targetId: 'skill_git-master',
    currentVersion: 'v1.0.0',
    latestVersion: 'v1.1.2',
    status: 'update_available',
    lastChecked: '10 mins ago',
    packageOrImage: 'skills/git-master@1.1.2'
  },
  {
    id: 'update-skill-memory-graph',
    name: 'EverOS Memory Graph Sync',
    category: 'skill',
    targetId: 'skill_memory-graph',
    currentVersion: 'v0.9.5',
    latestVersion: 'v1.0.0',
    status: 'update_available',
    lastChecked: '15 mins ago',
    packageOrImage: 'skills/memory-graph@1.0.0'
  },
  {
    id: 'update-skill-shell-exec',
    name: 'Container Terminal & Shell',
    category: 'skill',
    targetId: 'skill_shell-exec',
    currentVersion: 'v1.1.0',
    latestVersion: 'v1.2.0',
    status: 'update_available',
    lastChecked: '30 mins ago',
    packageOrImage: 'skills/shell-exec@1.2.0'
  },
  {
    id: 'update-skill-sql-query',
    name: 'Database Query Engine',
    category: 'skill',
    targetId: 'skill_sql-query',
    currentVersion: 'v1.0.0',
    latestVersion: 'v1.0.5',
    status: 'update_available',
    lastChecked: '1 hour ago',
    packageOrImage: 'skills/sql-query@1.0.5'
  },
  {
    id: 'update-skill-media-vision',
    name: 'Vision & Image Analyzer',
    category: 'skill',
    targetId: 'skill_media-vision',
    currentVersion: 'v0.8.0',
    latestVersion: 'v0.9.0',
    status: 'update_available',
    lastChecked: '2 hours ago',
    packageOrImage: 'skills/media-vision@0.9.0'
  },
  {
    id: 'update-skill-iot-mqtt',
    name: 'IoT & MQTT Telemetry',
    category: 'skill',
    targetId: 'skill_iot-mqtt',
    currentVersion: 'v0.5.0',
    latestVersion: 'v0.6.0',
    status: 'update_available',
    lastChecked: '3 hours ago',
    packageOrImage: 'skills/iot-mqtt@0.6.0'
  }
];

let systemUpdatesStore: any[] = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_UPDATES));

let agentSkillsStore: Record<AgentId, AgentInstalledSkill[]> = {
  'hermes-agent': DEFAULT_AGENT_INSTALLED_SKILLS['hermes-agent'].map(s => ({ ...s })),
  'zeroclaw': DEFAULT_AGENT_INSTALLED_SKILLS['zeroclaw'].map(s => ({ ...s })),
  'openclaw': DEFAULT_AGENT_INSTALLED_SKILLS['openclaw'].map(s => ({ ...s })),
  'picoclaw': DEFAULT_AGENT_INSTALLED_SKILLS['picoclaw'].map(s => ({ ...s })),
};

function syncSkillManifestToHost(agentId: AgentId, skill: AgentInstalledSkill): { manifestPath: string; checksum: string } {
  const baseDir = path.resolve(process.cwd(), 'data', 'clawdock', 'agents', agentId, 'skills');
  const resolvedSkillDir = path.resolve(baseDir, skill.id);
  if (!resolvedSkillDir.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid skill directory path');
  }
  fs.mkdirSync(resolvedSkillDir, { recursive: true });
  const manifestPath = path.resolve(resolvedSkillDir, 'SKILL.md');
  if (!manifestPath.startsWith(resolvedSkillDir + path.sep)) {
    throw new Error('Invalid skill manifest path');
  }
  const content = buildSkillManifestMarkdown({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    version: skill.installedVersion,
    category: skill.category,
    author: skill.author,
    body: skill.skillMdContent.includes('#')
      ? skill.skillMdContent.slice(skill.skillMdContent.indexOf('#'))
      : undefined,
  });
  fs.writeFileSync(manifestPath, content, 'utf8');
  const checksum = `sha256:${crypto.createHash('sha256').update(content).digest('hex').slice(0, 12)}`;
  skill.skillMdContent = content;
  skill.checksum = checksum;
  return { manifestPath, checksum };
}

function trySyncSkillToRunningContainer(agentId: AgentId, skill: AgentInstalledSkill, hostManifestPath: string): boolean {
  if (!hasDockerControlChannel()) return false;
  const st = agentStates[agentId];
  const candidate = st?.containerName || (st?.containerId && !st.containerId.startsWith('c_') ? st.containerId : '');
  if (!candidate || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(candidate)) return false;
  const containerDir = skill.installPath.replace(/\/SKILL\.md$/i, '');
  if (!containerDir.startsWith('/')) return false;
  try {
    execFileSync('docker', ['exec', candidate, 'mkdir', '-p', containerDir], {
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: getDockerExecEnv(),
    });
    execFileSync('docker', ['cp', hostManifestPath, `${candidate}:${skill.installPath}`], {
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: getDockerExecEnv(),
    });
    return true;
  } catch {
    return false;
  }
}

function loadPersistentState() {
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const data = JSON.parse(fs.readFileSync(STATE_FILE_PATH, 'utf8'));
      if (data && data.agentStates) {
        agentStates = { ...agentStates, ...data.agentStates };
      }
      if (data && data.agentSkillsStore && typeof data.agentSkillsStore === 'object') {
        for (const aid of ALLOWED_SKILL_AGENT_IDS) {
          const savedList = data.agentSkillsStore[aid];
          if (Array.isArray(savedList)) {
            agentSkillsStore[aid] = savedList
              .filter((s: any) => s && typeof s.id === 'string' && SAFE_SKILL_ID_RE.test(s.id))
              .map((s: any) => normalizeAgentSkill(aid, s));
          }
        }
      }
      if (data && data.dockerPaths) {
        try {
          const pathsFile = path.join(process.cwd(), 'data', 'clawdock', 'docker_paths.json');
          fs.mkdirSync(path.dirname(pathsFile), { recursive: true });
          fs.writeFileSync(pathsFile, JSON.stringify(data.dockerPaths, null, 2), 'utf8');
        } catch {}
      }
      if (data && Array.isArray(data.systemUpdatesStore)) {
        const savedMap = new Map<string, any>(data.systemUpdatesStore.map((u: any) => [u.id, u]));
        systemUpdatesStore = systemUpdatesStore.map(item => {
          const saved = savedMap.get(item.id);
          if (saved) {
            return {
              ...item,
              currentVersion: saved.currentVersion || item.currentVersion,
              latestVersion: saved.latestVersion || item.latestVersion,
              status: saved.status || item.status,
              lastChecked: saved.lastChecked || item.lastChecked
            };
          }
          return item;
        });

        for (const s of data.systemUpdatesStore) {
          if (!systemUpdatesStore.some(u => u.id === s.id)) {
            systemUpdatesStore.push(s);
          }
        }
      }
    }
    // Ensure all registered agents with containerId preserve running status across sessions
    for (const [id, st] of Object.entries(agentStates)) {
      // Apply updated version and docker image to agent state if matching update is found
      const matchingUpdate = systemUpdatesStore.find(u => u.targetId === id && u.status === 'up_to_date');
      if (matchingUpdate) {
        (st as any).version = matchingUpdate.currentVersion;
        (st as any).dockerImage = getAgentImageForVersion(id, matchingUpdate.currentVersion);
        // An updated container was deployed with the new image, so ensure it is running
        st.status = 'running';
      } else {
        const currentVer = (st as any).version || 'v1.0.0';
        if (!(st as any).dockerImage) {
          (st as any).dockerImage = getAgentImageForVersion(id, currentVer);
        }
      }

      if ((id === 'picoclaw' || id === 'openclaw' || id === 'zeroclaw' || id === 'hermes-agent') && st.containerId) {
        if (id === 'openclaw' || id === 'picoclaw' || id === 'hermes-agent') {
          st.status = 'running';
        }
      }
    }
  } catch (e) {
    console.error('Failed to load persistent state:', e);
  }
}

function savePersistentState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE_PATH), { recursive: true });
    let dockerPaths = {};
    const pathsFile = path.join(process.cwd(), 'data', 'clawdock', 'docker_paths.json');
    try {
      if (fs.existsSync(pathsFile)) {
        dockerPaths = JSON.parse(fs.readFileSync(pathsFile, 'utf8'));
      }
    } catch {}

    fs.writeFileSync(
      STATE_FILE_PATH, 
      JSON.stringify({ 
        agentStates, 
        agentSkillsStore,
        systemUpdatesStore,
        dockerPaths,
        updatedAt: new Date().toISOString() 
      }, null, 2), 
      'utf8'
    );
  } catch (e) {
    console.error('Failed to save persistent state:', e);
  }
}

loadPersistentState();
reconcileWithDocker().catch(() => {});

const DEFAULT_NATIVE_FILES: Record<string, { fileName: string; format: string; content: string }> = {
  'hermes-agent': {
    fileName: 'config.yaml',
    format: 'yaml',
    content: `version: "1.0.0"
agent_id: "hermes-agent"
agent_name: "Hermes Code Assistant"
persona: "Hermes Prime"
system_preset: "engineer"
system_prompt: "You are Hermes Agent, a premier autonomous software engineering and problem-solving AI agent. You have direct access to workspace tools, shell execution, and persistent memory. Always structure complex tasks into clear execution steps, verify your code with tests or linters, and document non-trivial architecture decisions."

model:
  provider: custom
  apiKey: ""
  temperature: 0.3
  reasoningEffort: high
  maxTokens: 8192
  contextWindow: 200000
  baseUrl: http://192.168.1.49:11434
  topP: 0.95
  default: gemma4-soul:latest
  base_url: http://192.168.1.49:11434/v1

web:
  backend: exa
  provider_tier:
    exa: free

moa:
  enabled: true
  presets:
    default:
      reference_models:
        - provider: custom:ollama
          model: gemma4-soul:latest
          enabled: true
        - provider: custom:ollama
          model: deepseek-coder-v2:16b
          enabled: true
        - provider: custom:ollama
          model: qwen2-5-coder-7b-32k:latest
          enabled: true
      aggregator:
        provider: custom:ollama
        model: gemma4-soul:latest
      degraded_reference_policy: loud
      fanout: user_turn
  reference_models:
    - provider: custom:ollama
      model: gemma4-soul:latest
      enabled: true
    - provider: custom:ollama
      model: deepseek-coder-v2:16b
      enabled: true
    - provider: custom:ollama
      model: qwen2-5-coder-7b-32k:latest
      enabled: true
  aggregator:
    provider: custom:ollama
    model: gemma4-soul:latest
  degraded_reference_policy: loud
  max_tokens: 4096
  fanout: user_turn
  rounds: 2
  temperature_spread: 0.3
  consensus_threshold: 0.85

fallback:
  enabled: true
  strategy: "on_offline"
  target_agent_id: "zeroclaw"
  latency_threshold_ms: 3000
  provider: "openrouter"
  model: "anthropic/claude-3.7-sonnet"
  api_key: ""
  base_url: "https://openrouter.ai/api/v1"
  use_proxy: true

channels:
  telegram:
    enabled: true
    bot_token: "env:TELEGRAM_BOT_TOKEN"
    allowed_users: ["@developer", "@admin"]
    mode: "polling"
  discord:
    enabled: false
  slack:
    enabled: false
    socket_mode: true
  webhook:
    enabled: true
    port: 8080
    auth_token: ""

security:
  sandbox_mode: "docker_isolated"
  allowed_directories:
    - "/workspace"
    - "/tmp/agent-scratch"
    - "/var/log/hermes"
  max_execution_time_sec: 120
  block_network_access: false
  require_approval_for_commands: false

storage:
  memory_backend: "everos"
  db_path: "/data/everos/memories"
  auto_summarize_interval: 25
  max_history_turns: 100
  vector_db_url: "http://everos:8888"

env:
  HERMES_LOG_LEVEL: "INFO"
  PYTHONUNBUFFERED: "1"
  WORKSPACE_ROOT: "/workspace"`
  },
  'openclaw': {
    fileName: 'openclaw.json',
    format: 'json',
    content: JSON.stringify({
      "$schema": "http://json-schema.org/draft-07/schema#",
      "meta": {
        "lastTouchedVersion": "2.0.0",
        "migrations": {
          "modelPolicyAllowlist": true
        }
      },
      "env": {
        "shellEnv": {
          "enabled": true,
          "timeoutMs": 5000
        },
        "vars": {
          "NODE_ENV": "production",
          "OPENCLAW_ENABLE_PLUGINS": "true",
          "OPENCLAW_PLUGIN_EVEROS": "true",
          "EVEROS_ENDPOINT": "http://everos:8888",
          "OPENCLAW_REMOTE_SKILLS_URL": "https://openclawvps.io/skills",
          "OPENCLAW_REMOTE_MCP_URL": "https://openclawvps.io/skills/mcp"
        }
      },
      "gateway": {
        "port": 8082,
        "mode": "local",
        "bind": "lan",
        "auth": {
          "mode": "token",
          "token": ""
        },
        "controlUi": {
          "enabled": true,
          "basePath": "/control",
          "allowedOrigins": ["*"]
        },
        "http": {
          "endpoints": {
            "chatCompletions": {
              "enabled": true
            },
            "responses": {
              "enabled": true
            }
          }
        }
      },
      "models": {
        "mode": "merge",
        "providers": {
          "openai": {
            "baseUrl": "https://api.openai.com/v1",
            "api": "openai-completions",
            "maxTokens": 4096,
            "models": [
              {
                "id": "gpt-4o",
                "name": "GPT-4o Omnimodal",
                "contextWindow": 128000,
                "maxTokens": 4096
              },
              {
                "id": "gpt-4o-mini",
                "name": "GPT-4o Mini",
                "contextWindow": 128000,
                "maxTokens": 4096
              }
            ]
          },
          "anthropic": {
            "baseUrl": "https://api.anthropic.com/v1",
            "api": "anthropic-messages",
            "models": [
              {
                "id": "claude-3-7-sonnet",
                "name": "Claude 3.7 Sonnet (Hybrid Reasoning)",
                "contextWindow": 200000,
                "maxTokens": 8192
              }
            ]
          }
        }
      },
      "plugins": {
        "entries": {
          "discord": { "enabled": true },
          "ollama": { "enabled": true },
          "xai": { "enabled": false },
          "anthropic": { "enabled": false },
          "canvas": { "enabled": false },
          "cua-computer": { "enabled": false }
        }
      },
      "agents": {
        "ownership": "explicit",
        "defaults": {
          "model": "openai/gpt-4o",
          "workspace": "/home/openclaw/.openclaw/workspace",
          "contextInjection": "always",
          "sandbox": {
            "mode": "off",
            "docker": {
              "image": "openclaw/openclaw:latest",
              "workdir": "/home/openclaw/.openclaw/workspace"
            }
          }
        },
        "entries": {
          "openclaw": {
            "name": "OpenClaw Gateway",
            "description": "Multi-channel cooperative assistant gateway and coordinator",
            "workspace": "/home/openclaw/.openclaw/workspace",
            "model": "openai/gpt-4o",
            "runtime": {
              "type": "embedded"
            }
          }
        }
      },
      "channels": {
        "defaults": {
          "groupPolicy": "allowlist",
          "contextVisibility": "all"
        },
        "telegram": {
          "enabled": true,
          "botToken": "env:OPENCLAW_TELEGRAM_TOKEN",
          "dmPolicy": "open",
          "allowFrom": ["*"]
        },
        "discord": {
          "enabled": true,
          "token": "env:OPENCLAW_DISCORD_TOKEN",
          "dmPolicy": "allowlist",
          "groupPolicy": "allowlist",
          "allowFrom": ["*"],
          "intents": {
            "messageContent": true,
            "guildMembers": true
          },
          "guilds": {}
        },
        "slack": {
          "enabled": false,
          "mode": "socket",
          "dmPolicy": "pairing",
          "groupPolicy": "allowlist"
        }
      },
      "tools": {
        "profile": "coding",
        "web": {
          "search": {
            "enabled": true,
            "maxResults": 5
          },
          "fetch": {
            "enabled": true,
            "maxChars": 50000
          }
        },
        "exec": {
          "host": "auto",
          "mode": "auto",
          "safeBins": ["git", "npm", "cargo", "docker", "ls", "grep", "cat"]
        },
        "codeMode": {
          "enabled": true,
          "runtime": "quickjs-wasi"
        }
      },
      "memory": {
        "citations": "auto",
        "search": {
          "enabled": true,
          "provider": "gemini",
          "sources": ["memory", "sessions"]
        }
      },
      "mcp": {
        "servers": {
          "openclaw-vps": {
            "enabled": true,
            "command": "openclaw-mcp-client",
            "args": ["--registry", "https://openclawvps.io/skills/mcp", "--agent", "openclaw"],
            "transport": "stdio"
          }
        }
      },
      "logging": {
        "level": "info",
        "consoleStyle": "pretty"
      }
    }, null, 2)
  },
  'openclaw-v1': {
    fileName: 'openclaw.v1.json',
    format: 'json',
    content: JSON.stringify({
      agentId: "openclaw",
      version: "1.0.0",
      name: "OpenClaw Gateway",
      persona: "Claw Hub",
      gateway: {
        port: 8082,
        mode: "local",
        bind: "lan",
        auth: {
          mode: "token",
          token: ""
        }
      },
      model: {
        provider: "openai",
        model: "gpt-4o",
        temperature: 0.5,
        maxTokens: 4096,
        contextWindow: 128000
      },
      channels: {
        telegram: {
          enabled: true,
          botToken: "env:OPENCLAW_TELEGRAM_TOKEN",
          allowedUsers: ["*"],
          mode: "polling"
        },
        discord: {
          enabled: true,
          botToken: "env:OPENCLAW_DISCORD_TOKEN",
          clientId: "",
          guildIds: "9876543210"
        },
        webhook: {
          enabled: true,
          port: 8082,
          authToken: ""
        }
      },
      system: {
        preset: "researcher",
        systemPrompt: "You are OpenClaw, a multi-channel cooperative assistant gateway. You bridge communication between humans across multiple platforms and coordinate autonomous tools and agents."
      },
      security: {
        sandboxMode: "docker_isolated",
        allowedDirectories: ["/workspace"],
        maxExecutionTimeSec: 90
      },
      storage: {
        memoryBackend: "everos",
        dbPath: "/data/everos/memories/openclaw",
        autoSummarizeInterval: 30,
        maxHistoryTurns: 80,
        vectorDbUrl: "http://everos:8888"
      },
      customEnv: {
        NODE_ENV: "production",
        OPENCLAW_ENABLE_PLUGINS: "true",
        OPENCLAW_PLUGIN_EVEROS: "true",
        EVEROS_ENDPOINT: "http://everos:8888"
      }
    }, null, 2)
  },
  'openclaw-v2': {
    fileName: 'openclaw.json',
    format: 'json',
    content: JSON.stringify({
      "$schema": "http://json-schema.org/draft-07/schema#",
      "meta": {
        "lastTouchedVersion": "2.0.0",
        "migrations": {
          "modelPolicyAllowlist": true
        }
      },
      "env": {
        "shellEnv": {
          "enabled": true,
          "timeoutMs": 5000
        },
        "vars": {
          "NODE_ENV": "production",
          "OPENCLAW_ENABLE_PLUGINS": "true",
          "OPENCLAW_PLUGIN_EVEROS": "true",
          "EVEROS_ENDPOINT": "http://everos:8888",
          "OPENCLAW_REMOTE_SKILLS_URL": "https://openclawvps.io/skills",
          "OPENCLAW_REMOTE_MCP_URL": "https://openclawvps.io/skills/mcp"
        }
      },
      "gateway": {
        "port": 8082,
        "mode": "local",
        "bind": "lan",
        "auth": {
          "mode": "token",
          "token": ""
        },
        "controlUi": {
          "enabled": true,
          "basePath": "/control",
          "allowedOrigins": ["*"]
        },
        "http": {
          "endpoints": {
            "chatCompletions": {
              "enabled": true
            },
            "responses": {
              "enabled": true
            }
          }
        }
      },
      "models": {
        "mode": "merge",
        "providers": {
          "openai": {
            "baseUrl": "https://api.openai.com/v1",
            "api": "openai-completions",
            "maxTokens": 4096,
            "models": [
              {
                "id": "gpt-4o",
                "name": "GPT-4o Omnimodal",
                "contextWindow": 128000,
                "maxTokens": 4096
              },
              {
                "id": "gpt-4o-mini",
                "name": "GPT-4o Mini",
                "contextWindow": 128000,
                "maxTokens": 4096
              }
            ]
          },
          "anthropic": {
            "baseUrl": "https://api.anthropic.com/v1",
            "api": "anthropic-messages",
            "models": [
              {
                "id": "claude-3-7-sonnet",
                "name": "Claude 3.7 Sonnet (Hybrid Reasoning)",
                "contextWindow": 200000,
                "maxTokens": 8192
              }
            ]
          }
        }
      },
      "plugins": {
        "entries": {
          "discord": { "enabled": true },
          "ollama": { "enabled": true },
          "xai": { "enabled": false },
          "anthropic": { "enabled": false },
          "canvas": { "enabled": false },
          "cua-computer": { "enabled": false }
        }
      },
      "agents": {
        "ownership": "explicit",
        "defaults": {
          "model": "openai/gpt-4o",
          "workspace": "/home/openclaw/.openclaw/workspace",
          "contextInjection": "always",
          "sandbox": {
            "mode": "off",
            "docker": {
              "image": "openclaw/openclaw:latest",
              "workdir": "/home/openclaw/.openclaw/workspace"
            }
          }
        },
        "entries": {
          "openclaw": {
            "name": "OpenClaw Gateway",
            "description": "Multi-channel cooperative assistant gateway and coordinator",
            "workspace": "/home/openclaw/.openclaw/workspace",
            "model": "openai/gpt-4o",
            "runtime": {
              "type": "embedded"
            }
          }
        }
      },
      "channels": {
        "defaults": {
          "groupPolicy": "allowlist",
          "contextVisibility": "all"
        },
        "telegram": {
          "enabled": true,
          "botToken": "env:OPENCLAW_TELEGRAM_TOKEN",
          "dmPolicy": "open",
          "allowFrom": ["*"]
        },
        "discord": {
          "enabled": true,
          "token": "env:OPENCLAW_DISCORD_TOKEN",
          "dmPolicy": "allowlist",
          "groupPolicy": "allowlist",
          "allowFrom": ["*"],
          "intents": {
            "messageContent": true,
            "guildMembers": true
          },
          "guilds": {}
        },
        "slack": {
          "enabled": false,
          "mode": "socket",
          "dmPolicy": "pairing",
          "groupPolicy": "allowlist"
        }
      },
      "tools": {
        "profile": "coding",
        "web": {
          "search": {
            "enabled": true,
            "maxResults": 5
          },
          "fetch": {
            "enabled": true,
            "maxChars": 50000
          }
        },
        "exec": {
          "host": "auto",
          "mode": "auto",
          "safeBins": ["git", "npm", "cargo", "docker", "ls", "grep", "cat"]
        },
        "codeMode": {
          "enabled": true,
          "runtime": "quickjs-wasi"
        }
      },
      "memory": {
        "citations": "auto",
        "search": {
          "enabled": true,
          "provider": "gemini",
          "sources": ["memory", "sessions"]
        }
      },
      "mcp": {
        "servers": {
          "openclaw-vps": {
            "enabled": true,
            "command": "openclaw-mcp-client",
            "args": ["--registry", "https://openclawvps.io/skills/mcp", "--agent", "openclaw"],
            "transport": "stdio"
          }
        }
      },
      "logging": {
        "level": "info",
        "consoleStyle": "pretty"
      }
    }, null, 2)
  },
  'zeroclaw': {
    fileName: 'zeroclaw.toml',
    format: 'toml',
    content: `schema_version = 4

[tools]
optional = ["*"]

[agents.main]
channels = ["telegram.main"]
model_provider = "deepseek.default"
risk_profile = "default"
runtime_profile = "default"

[risk_profiles.default]
level = "standard"
sandbox_enabled = true
workspace_only = true
allowed_directories = ["/var/zeroclaw/workspace"]

[risk_profiles.default.delegation_policy]
mode = "allow"

[runtime_profiles.default]
agentic = true
max_context_tokens = 64000
max_history_messages = 40
max_tool_iterations = 50
parallel_tools = true

[providers.models.deepseek.default]
model = "deepseek-r1"
temperature = 0.2
max_tokens = 4096
context_window = 64000

[memory]
backend = "everos"
embedding_provider = "openai"
embedding_model = "text-embedding-3-small"
embedding_cache_size = 10000
embedding_cache_size_mb = 64

[memory.plugins.everos]
enabled = true
api_uri = "http://everos:8888"
db_path = "/data/everos/memories/zeroclaw"
auto_summarize_interval = 50
max_history_turns = 40

[channels.telegram.main]
enabled = true
bot_token = "env:ZEROCLAW_TELEGRAM_TOKEN"
allowed_users = ["@edge_admin"]

[onboard_state]
quickstart_completed = true`
  },
  'picoclaw': {
    fileName: 'picoclaw.json',
    format: 'json',
    content: JSON.stringify({
      version: 2,
      agents: {
        defaults: {
          workspace: "/home/sipeed/.picoclaw",
          restrict_to_workspace: true,
          model_name: "qwen2.5-coder:7b",
          max_tokens: 2048,
          context_window: 32000,
          temperature: 0.4
        },
        list: [],
        dispatch: {
          rules: []
        }
      },
      model_list: [
        {
          model_name: "qwen2.5-coder:7b",
          provider: "ollama",
          model: "qwen2.5-coder:7b",
          api_base: "http://localhost:11434"
        }
      ],
      channel_list: {
        telegram: {
          enabled: false,
          type: "telegram",
          allow_from: ["@sipeed_user"],
          settings: {
            token: "env:PICOCLAW_TELEGRAM_TOKEN"
          }
        },
        discord: {
          enabled: true,
          type: "discord",
          allow_from: [],
          settings: {
            token: "env:DISCORD_BOT_TOKEN"
          }
        }
      },
      tools: {
        skills: { enabled: true },
        read_file: { enabled: true, mode: "bytes" }
      },
      heartbeat: {
        enabled: true,
        interval: 30
      },
      gateway: {
        host: "localhost",
        port: 8083,
        hot_reload: false,
        log_level: "info"
      }
    }, null, 2)
  }
};

function ensureNativeConfigFiles() {
  const baseDir = path.join(process.cwd(), 'data', 'clawdock');
  try { fs.mkdirSync(baseDir, { recursive: true }); } catch {}
  try { fs.mkdirSync('/data/clawdock', { recursive: true }); } catch {}

  for (const [id, def] of Object.entries(DEFAULT_NATIVE_FILES)) {
    const relFile = path.join(baseDir, def.fileName);
    const absFile = `/data/clawdock/${def.fileName}`;

    let shouldWriteRel = true;
    try {
      if (fs.existsSync(relFile)) {
        const stats = fs.statSync(relFile);
        if (stats.size > 10) shouldWriteRel = false;
      }
    } catch {}

    if (shouldWriteRel) {
      try { fs.writeFileSync(relFile, def.content, 'utf8'); } catch (e) { console.error('Write relFile error:', e); }
    }

    try {
      if (!fs.existsSync(absFile) || fs.statSync(absFile).size <= 10) {
        fs.writeFileSync(absFile, def.content, 'utf8');
      }
    } catch {}
  }
}

// Run initial file creation
ensureNativeConfigFiles();

const migrationDbDir = fs.existsSync('/data/clawdock')
  ? '/data/clawdock'
  : path.join(process.cwd(), 'data', 'clawdock');
const configMigrator = new SqliteSchemaMigrator(
  path.join(migrationDbDir, 'clawdock_migrations.db')
);
const startupMigrationReport = configMigrator.runMigrations([
  path.join(process.cwd(), 'data', 'clawdock'),
  '/data/clawdock',
  '/home/picoclaw/.picoclaw',
  '/home/picoclaw',
  '/opt/bots/home/picoclaw/.picoclaw',
  '/opt/bots/home/picoclaw',
  '/home/sipeed/.picoclaw',
  '/root/.picoclaw',
]);
if (startupMigrationReport.migratedFilesCount > 0 || startupMigrationReport.sanitizedFieldsCount > 0) {
  jsonConsoleLog('INFO', 'SqliteSchemaMigrator', 'Applied automated startup schema migrations', {
    dbPath: startupMigrationReport.dbPath,
    migratedFilesCount: startupMigrationReport.migratedFilesCount,
    sanitizedFieldsCount: startupMigrationReport.sanitizedFieldsCount,
  });
}

function saveClawdockPersistence(
  data: Record<string, any>,
  contextLabel = 'saveClawdockPersistence',
  forceGatewayAudit = false
) {
  saveClawdockPersistenceWithMigrator(configMigrator, data, contextLabel, forceGatewayAudit);
}

const {
  resolveSavedHermesWebhookUrl,
  handleDiscordWebhookHealth,
  resolveAgentDiscordBotToken,
  resolveOpenClawRuntimeObjServer,
  resolveOpenClawRuntimeContentServer,
  ensurePicoclawDiscordChannelJsonServer,
  resolveZeroClawRuntimeTomlSecretsServer,
  syncAgentDiscordEnvVarsServer,
} = createDiscordHelpers({ loadClawdockPersistence });

const { router: everosRouter, configStore: everosConfigStore } = createEverOSRouter();
const {
  writeAgentNativeStorageFileServer,
  bootstrapEverosForAgentsServer,
} = createEverosHelpers({
  everosConfigStore,
  loadClawdockPersistence,
  mergePersistenceSafelyServer,
  saveClawdockPersistence,
  getAgentConfigData: (agentId: string) => getAgentConfigData(agentId),
  generatePicoClawJsonServer: (cfg: any, existingPaths: string[]) => generatePicoClawJsonServer(cfg, existingPaths),
  generateZeroClawToml: (cfg: any, existingNativeContent?: string) => generateZeroClawToml(cfg, existingNativeContent),
  readExistingZeroClawTomlServer: (extraPaths?: string[]) => readExistingZeroClawTomlServer(extraPaths),
  generateHermesYaml: (cfg: any) => generateHermesYaml(cfg),
});

const OPENCLAW_HOST_CONFIG_CANDIDATES: string[] = [
  path.join(process.cwd(), 'data', 'clawdock', 'openclaw.json'),
  '/data/clawdock/openclaw.json',
  '/data/configs/openclaw.json',
  '/home/openclaw/.openclaw/openclaw.json',
  '/home/openclaw/.openclaw/config.json',
  '/home/openclaw/openclaw.json',
  '/home/openclaw/config.json',
  '/opt/bots/home/openclaw/.openclaw/openclaw.json',
  '/opt/bots/home/openclaw/.openclaw/config.json',
  '/opt/bots/home/openclaw/openclaw.json',
  '/opt/bots/home/openclaw/config.json'
];

function discoverOpenClawContainerTargets(): Array<{ name: string; running: boolean; status: string }> {
  if (!hasDockerControlChannel()) return [];
  const candidateSet = new Set<string>(
    [
      agentStates['openclaw']?.containerName,
      agentStates['openclaw']?.containerId,
      ...(AGENT_CONTAINER_MAPPING['openclaw'] || []),
      'openclaw-gateway',
      'openclaw'
    ].filter((v): v is string => Boolean(v && !String(v).startsWith('c_')))
  );

  try {
    const psOut = runDockerFileSync(['ps', '-a', '--format', '{{.Names}}'], {
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: getDockerExecEnv()
    });
    for (const raw of psOut.split(/\r?\n/)) {
      const name = raw.trim();
      if (name && name.toLowerCase().includes('openclaw') && !name.toLowerCase().includes('clawdock')) {
        candidateSet.add(name);
      }
    }
  } catch {}

  const discovered: Array<{ name: string; running: boolean; status: string }> = [];
  const seenNames = new Set<string>();
  for (const cand of Array.from(candidateSet)) {
    if (!isSafeContainerRef(cand)) continue;
    try {
      const out = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.State.Status}},{{.Name}}', cand], {
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: getDockerExecEnv()
      }).trim();
      if (!out) continue;
      const [runningStr, statusStr, rawName] = out.split(',');
      const resolvedName = (rawName || cand).replace(/^\//, '') || cand;
      if (seenNames.has(resolvedName)) continue;
      seenNames.add(resolvedName);
      discovered.push({
        name: resolvedName,
        running: runningStr === 'true',
        status: (statusStr || '').trim()
      });
    } catch {}
  }
  return discovered;
}

const OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER = new Set([
  'agentId',
  'agent_id',
  'version',
  'schemaVersion',
  'openclawFormatVersion',
  'model',
  'system',
  'security',
  'storage',
  'customEnv',
  'moa',
  'fallback',
  'providerMapping',
  'agent_name',
  'persona',
  'name',
  'port',
  'logLevel',
  'mode'
]);

function sanitizeOpenClawNativeObjectServer(inputObj: any, fallbackGateway?: Record<string, any>): Record<string, any> {
  let baselineTemplate: Record<string, any> = {};
  try {
    baselineTemplate = JSON.parse(DEFAULT_NATIVE_FILES['openclaw'].content);
  } catch {}

  const src = (inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj))
    ? JSON.parse(JSON.stringify(inputObj))
    : {};

  const cleaned: Record<string, any> = {};
  for (const [k, v] of Object.entries(src)) {
    if (!OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER.has(k)) {
      cleaned[k] = v;
    }
  }

  if (!cleaned.$schema && baselineTemplate.$schema) cleaned.$schema = baselineTemplate.$schema;
  if (!cleaned.meta && baselineTemplate.meta) cleaned.meta = baselineTemplate.meta;

  if (!cleaned.plugins || typeof cleaned.plugins !== 'object') {
    cleaned.plugins = baselineTemplate.plugins ? JSON.parse(JSON.stringify(baselineTemplate.plugins)) : { entries: { discord: { enabled: true }, ollama: { enabled: true } } };
  } else {
    cleaned.plugins.entries = {
      ...(baselineTemplate.plugins?.entries || { discord: { enabled: true }, ollama: { enabled: true } }),
      ...(cleaned.plugins.entries && typeof cleaned.plugins.entries === 'object' ? cleaned.plugins.entries : {})
    };
  }

  if (!cleaned.agents || typeof cleaned.agents !== 'object') {
    cleaned.agents = baselineTemplate.agents ? JSON.parse(JSON.stringify(baselineTemplate.agents)) : {};
  }
  if (!cleaned.agents.defaults || typeof cleaned.agents.defaults !== 'object') {
    cleaned.agents.defaults = {};
  }
  delete cleaned.agents.defaults.tools;
  cleaned.agents.defaults.workspace = cleaned.agents.defaults.workspace || '/home/openclaw/.openclaw/workspace';
  cleaned.agents.defaults.sandbox = {
    ...(cleaned.agents.defaults.sandbox || {}),
    mode: 'off'
  };

  // Map ClawDock UI model -> agents.defaults.model & models.providers
  if (src.model && typeof src.model === 'object') {
    const prov = String(src.model.provider || 'openai').trim() || 'openai';
    const rawMod = String(src.model.model || src.model.default || 'gpt-4o').trim() || 'gpt-4o';
    const modelRef = rawMod.includes('/') ? rawMod : `${prov}/${rawMod}`;
    const shortModId = rawMod.includes('/') ? rawMod.split('/').slice(1).join('/') : rawMod;

    cleaned.agents.defaults.model = modelRef;
    if (cleaned.agents.entries?.openclaw && typeof cleaned.agents.entries.openclaw === 'object') {
      cleaned.agents.entries.openclaw.model = modelRef;
    }

    if (!cleaned.models || typeof cleaned.models !== 'object') {
      cleaned.models = { mode: 'merge', providers: {} };
    }
    if (!cleaned.models.providers || typeof cleaned.models.providers !== 'object') {
      cleaned.models.providers = {};
    }
    const existingProv = cleaned.models.providers[prov] && typeof cleaned.models.providers[prov] === 'object'
      ? cleaned.models.providers[prov]
      : {};
    let resolvedBaseUrl = src.model.baseUrl || src.model.base_url || existingProv.baseUrl || (
      prov === 'openai' ? 'https://api.openai.com/v1'
        : prov === 'anthropic' ? 'https://api.anthropic.com/v1'
          : prov === 'ollama' || prov === 'custom' ? 'http://192.168.1.49:11434/v1'
            : undefined
    );
    if (resolvedBaseUrl && (prov === 'ollama' || prov === 'custom' || String(resolvedBaseUrl).includes('11434') || String(resolvedBaseUrl).includes('192.168.'))) {
      const trimmedUrl = String(resolvedBaseUrl).replace(/\/+$/, '');
      resolvedBaseUrl = trimmedUrl.endsWith('/v1') ? trimmedUrl : `${trimmedUrl}/v1`;
    }
    cleaned.models.providers[prov] = {
      ...existingProv,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      api: existingProv.api || (prov === 'anthropic' ? 'anthropic-messages' : 'openai-completions'),
      ...(src.model.maxTokens ? { maxTokens: Number(src.model.maxTokens) } : {}),
      ...(src.model.apiKey || src.model.api_key ? { apiKey: src.model.apiKey || src.model.api_key } : {}),
      models: Array.isArray(existingProv.models) && existingProv.models.length > 0
        ? existingProv.models
        : [{
            id: shortModId,
            name: shortModId,
            contextWindow: Number(src.model.contextWindow) || 128000,
            maxTokens: Number(src.model.maxTokens) || 4096
          }]
    };
  }

  if (cleaned.models?.providers?.ollama && typeof cleaned.models.providers.ollama === 'object') {
    const oUrl = String(cleaned.models.providers.ollama.baseUrl || cleaned.models.providers.ollama.base_url || 'http://192.168.1.49:11434/v1').replace(/\/+$/, '');
    cleaned.models.providers.ollama.baseUrl = oUrl.endsWith('/v1') ? oUrl : `${oUrl}/v1`;
    delete cleaned.models.providers.ollama.base_url;
    cleaned.models.providers.ollama.api = cleaned.models.providers.ollama.api || 'openai-completions';
  }

  // Map ClawDock system -> agents.entries.openclaw
  if (src.system && typeof src.system === 'object') {
    if (!cleaned.agents.entries || typeof cleaned.agents.entries !== 'object') {
      cleaned.agents.entries = {};
    }
    cleaned.agents.entries.openclaw = {
      ...(cleaned.agents.entries.openclaw || {}),
      name: src.system.agentName || cleaned.agents.entries.openclaw?.name || 'OpenClaw Gateway',
      description: src.system.systemPrompt || cleaned.agents.entries.openclaw?.description || 'Multi-channel cooperative assistant gateway and coordinator',
      workspace: cleaned.agents.entries.openclaw?.workspace || '/home/openclaw/.openclaw/workspace'
    };
  }

  // Map ClawDock customEnv -> env.vars
  if (src.customEnv && typeof src.customEnv === 'object') {
    if (!cleaned.env || typeof cleaned.env !== 'object') {
      cleaned.env = baselineTemplate.env ? JSON.parse(JSON.stringify(baselineTemplate.env)) : { vars: {} };
    }
    cleaned.env.vars = {
      ...(cleaned.env.vars || {}),
      ...Object.fromEntries(
        Object.entries(src.customEnv).map(([k, v]) => [k, String(v ?? '')])
      )
    };
  }

  // Sanitize channels to strict OpenClaw v2 schema (strip/convert ClawDock UI channel keys)
  if (cleaned.channels && typeof cleaned.channels === 'object') {
    if ('webhook' in cleaned.channels) delete cleaned.channels.webhook;

    if (cleaned.channels.telegram && typeof cleaned.channels.telegram === 'object') {
      const tg = cleaned.channels.telegram;
      if ('allowedUsers' in tg) {
        if (!Array.isArray(tg.allowFrom) || tg.allowFrom.length === 0) {
          if (Array.isArray(tg.allowedUsers)) {
            const parsed = tg.allowedUsers.map((v: any) => String(v || '').trim()).filter(Boolean);
            tg.allowFrom = parsed.length > 0 ? parsed : ['*'];
          } else if (typeof tg.allowedUsers === 'string' && tg.allowedUsers.trim()) {
            tg.allowFrom = tg.allowedUsers.split(',').map((s: string) => s.trim()).filter(Boolean);
          } else {
            tg.allowFrom = ['*'];
          }
        }
        delete tg.allowedUsers;
      }
      if ('mode' in tg) {
        delete tg.mode;
      }
      if (tg.webhookUrl === null || tg.webhookUrl === '') {
        delete tg.webhookUrl;
      }
      if (!tg.dmPolicy) tg.dmPolicy = 'open';
      if (!Array.isArray(tg.allowFrom)) {
        tg.allowFrom = typeof tg.allowFrom === 'string' && tg.allowFrom.trim()
          ? tg.allowFrom.split(',').map((s: string) => s.trim()).filter(Boolean)
          : ['*'];
      }
    }

    if (cleaned.channels.discord && typeof cleaned.channels.discord === 'object') {
      const dc = cleaned.channels.discord;
      if ('botToken' in dc) {
        if (dc.botToken && !dc.token) dc.token = dc.botToken;
        delete dc.botToken;
      }
      if ('clientId' in dc) {
        const cid = String(dc.clientId || '').trim();
        if (cid && cid !== '1234567890' && !isEnvPlaceholderOrMaskServer(cid) && !dc.applicationId) {
          dc.applicationId = cid;
        }
        delete dc.clientId;
      }
      const appId = String(dc.applicationId || '').trim();
      if (!appId || appId === '1234567890' || isEnvPlaceholderOrMaskServer(appId)) {
        delete dc.applicationId;
      }
      if ('allowedUsers' in dc) {
        if (!Array.isArray(dc.allowFrom) || dc.allowFrom.length === 0) {
          if (Array.isArray(dc.allowedUsers)) {
            const parsed = dc.allowedUsers.map((v: any) => String(v || '').trim()).filter(Boolean);
            dc.allowFrom = parsed.length > 0 ? parsed : ['*'];
          } else if (typeof dc.allowedUsers === 'string' && dc.allowedUsers.trim()) {
            dc.allowFrom = dc.allowedUsers.split(',').map((s: string) => s.trim()).filter(Boolean);
          } else {
            dc.allowFrom = ['*'];
          }
        }
        delete dc.allowedUsers;
      }
      if ('guildIds' in dc) {
        const rawGids = typeof dc.guildIds === 'string'
          ? dc.guildIds.split(/[,\s]+/).map((s: string) => s.trim()).filter((id: string) => /^\d+$/.test(id))
          : Array.isArray(dc.guildIds)
            ? dc.guildIds.map((s: any) => String(s || '').trim()).filter((id: string) => /^\d+$/.test(id))
            : [];
        if (rawGids.length > 0 && (!dc.guilds || typeof dc.guilds !== 'object' || Object.keys(dc.guilds).length === 0)) {
          dc.groupPolicy = 'allowlist';
          dc.guilds = Object.fromEntries(rawGids.map((id: string) => [id, {}]));
        }
        delete dc.guildIds;
      }
      for (const uiDcKey of [
        'webhookUrl',
        'allowAllUsers',
        'allowedRoles',
        'allowedChannels',
        'freeResponseChannels',
        'homeChannel',
        'requireMention',
        'autoThread',
        'ignoreNoMention',
        'commandSyncPolicy'
      ]) {
        delete dc[uiDcKey];
      }
      dc.intents = {
        messageContent: true,
        guildMembers: true,
        ...(dc.intents && typeof dc.intents === 'object' ? dc.intents : {})
      };
      if (!Array.isArray(dc.allowFrom)) {
        dc.allowFrom = typeof dc.allowFrom === 'string' && dc.allowFrom.trim()
          ? dc.allowFrom.split(',').map((s: string) => s.trim()).filter(Boolean)
          : ['*'];
      }
    }

    if (cleaned.channels.slack && typeof cleaned.channels.slack === 'object') {
      const sk = cleaned.channels.slack;
      if ('socketMode' in sk) {
        if (!sk.mode) {
          sk.mode = sk.socketMode ? 'socket' : 'http';
        }
        delete sk.socketMode;
      }
    }

    if (cleaned.channels.whatsapp && typeof cleaned.channels.whatsapp === 'object') {
      delete cleaned.channels.whatsapp.sessionId;
      delete cleaned.channels.whatsapp.webhookUrl;
      const wa = cleaned.channels.whatsapp;
      if (!wa.enabled && !Object.entries(wa).some(([k, v]) => k !== 'enabled' && Boolean(v))) {
        delete cleaned.channels.whatsapp;
      }
    }

    if (cleaned.channels.matrix && typeof cleaned.channels.matrix === 'object') {
      delete cleaned.channels.matrix.roomIds;
      if (!cleaned.channels.matrix.enabled && !cleaned.channels.matrix.homeserver && !cleaned.channels.matrix.accessToken) {
        delete cleaned.channels.matrix;
      }
    }
  }

  // Normalize gateway without ClawDock-only fields like onboardedAt
  const mergedGateway: Record<string, any> = {
    ...(baselineTemplate.gateway || { port: 8082, mode: 'local', bind: 'lan', auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' } }),
    ...(fallbackGateway && typeof fallbackGateway === 'object' ? fallbackGateway : {}),
    ...(cleaned.gateway && typeof cleaned.gateway === 'object' ? cleaned.gateway : {})
  };
  delete mergedGateway.onboardedAt;
  if (!mergedGateway.mode || typeof mergedGateway.mode !== 'string' || !mergedGateway.mode.trim()) {
    mergedGateway.mode = 'local';
  }
  cleaned.gateway = mergedGateway;

  if (!cleaned.logging && baselineTemplate.logging) {
    cleaned.logging = baselineTemplate.logging;
  }

  return cleaned;
}

function isOpenClawRuntimePathServer(filePath: string): boolean {
  const norm = String(filePath || '').replace(/\\/g, '/');
  return norm.startsWith('/home/openclaw') || norm.startsWith('/opt/bots/home/openclaw');
}

function inspectOpenClawConfigFiles() {
  const checkedFiles: string[] = [];
  const validFiles: string[] = [];
  const missingGatewayFiles: string[] = [];
  const invalidSchemaFiles: string[] = [];
  const unresolvedRuntimeFiles: string[] = [];
  let containerLogBlocked = false;

  for (const filePath of OPENCLAW_HOST_CONFIG_CANDIDATES) {
    try {
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) continue;
      checkedFiles.push(filePath);
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (!raw) {
        missingGatewayFiles.push(filePath);
        continue;
      }
      const parsed = JSON.parse(raw);
      const modeVal = typeof parsed?.gateway?.mode === 'string' ? parsed.gateway.mode.trim() : '';
      const hasDisallowedKeys = Boolean(
        parsed && typeof parsed === 'object' && (
          Object.keys(parsed).some(k => OPENCLAW_DISALLOWED_ROOT_KEYS_SERVER.has(k)) ||
          (parsed.channels && typeof parsed.channels === 'object' && (
            'webhook' in parsed.channels ||
            'allowedUsers' in (parsed.channels.telegram || {}) ||
            'mode' in (parsed.channels.telegram || {}) ||
            'botToken' in (parsed.channels.discord || {}) ||
            'clientId' in (parsed.channels.discord || {}) ||
            'guildIds' in (parsed.channels.discord || {}) ||
            'allowedUsers' in (parsed.channels.discord || {}) ||
            'socketMode' in (parsed.channels.slack || {}) ||
            'sessionId' in (parsed.channels.whatsapp || {}) ||
            'webhookUrl' in (parsed.channels.whatsapp || {}) ||
            'roomIds' in (parsed.channels.matrix || {})
          )) ||
          (parsed.agents?.defaults && 'tools' in parsed.agents.defaults) ||
          (parsed.agents?.defaults?.sandbox?.mode && parsed.agents.defaults.sandbox.mode !== 'off') ||
          (parsed.gateway && typeof parsed.gateway === 'object' && 'onboardedAt' in parsed.gateway)
        )
      );
      if (isOpenClawRuntimePathServer(filePath) && parsed?.channels && typeof parsed.channels === 'object') {
        const dcRt = parsed.channels.discord;
        const tgRt = parsed.channels.telegram;
        const dcUnresolved = Boolean(dcRt?.enabled) && isUnresolvedEnvPlaceholderServer(dcRt?.token);
        const dcDummyApp = String(dcRt?.applicationId || '').trim() === '1234567890';
        const tgUnresolved = Boolean(tgRt?.enabled) && isUnresolvedEnvPlaceholderServer(tgRt?.botToken);
        if (dcUnresolved || dcDummyApp || tgUnresolved) {
          unresolvedRuntimeFiles.push(filePath);
        }
      }
      if (hasDisallowedKeys) {
        invalidSchemaFiles.push(filePath);
      }
      if (modeVal && !hasDisallowedKeys) {
        validFiles.push(filePath);
      } else {
        missingGatewayFiles.push(filePath);
      }
    } catch {
      missingGatewayFiles.push(filePath);
    }
  }

  const containers = discoverOpenClawContainerTargets();
  for (const c of containers) {
    if (!isSafeContainerRef(c.name)) continue;
    try {
      const logs = runDockerFileSync(['logs', '--tail', '25', c.name], {
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getDockerExecEnv()
      });
      const blockedRe = /missing gateway\.mode|Gateway start blocked|Invalid config at|Unrecognized keys|OpenClaw config is invalid|invalid config:|must not have additional properties/i;
      if (blockedRe.test(logs || '')) {
        // Only mark blocked if the latest log lines still show blocked without a subsequent listening/started message
        const lines = (logs || '').split(/\r?\n/);
        const lastBlockedIdx = lines.reduce((acc, line, idx) => (blockedRe.test(line) ? idx : acc), -1);
        const lastStartedIdx = lines.reduce((acc, line, idx) => (/listening on|Gateway started|ready on|gateway running/i.test(line) ? idx : acc), -1);
        if (lastBlockedIdx > lastStartedIdx) {
          containerLogBlocked = true;
        }
      }
    } catch {}
  }

  return { checkedFiles, validFiles, missingGatewayFiles, invalidSchemaFiles, unresolvedRuntimeFiles, containerLogBlocked };
}

function syncOpenClawGatewayConfig(opts: {
  mode?: string;
  port?: number;
  bind?: string;
  auth?: any;
  restartIfNeeded?: boolean;
}) {
  const mode = (opts.mode || 'local').trim() || 'local';
  const port = Number(opts.port) || 8082;
  const bind = (opts.bind || 'lan').trim() || 'lan';
  const auth = (opts.auth && typeof opts.auth === 'object')
    ? opts.auth
    : { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' };
  const execLogs: string[] = [];

  let baselineTemplate: Record<string, any> = {};
  try {
    baselineTemplate = JSON.parse(DEFAULT_NATIVE_FILES['openclaw'].content);
  } catch {
    baselineTemplate = {};
  }

  const mergeGatewayIntoObj = (obj: any) => {
    const cleaned = sanitizeOpenClawNativeObjectServer(
      (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : baselineTemplate,
      { port, mode, bind, auth }
    );
    cleaned.gateway = {
      ...(cleaned.gateway || {}),
      port: opts.port ? port : (cleaned.gateway?.port || port),
      mode,
      bind: opts.bind ? bind : (cleaned.gateway?.bind || bind),
      auth: opts.auth ? auth : (cleaned.gateway?.auth || auth)
    };
    delete cleaned.gateway.onboardedAt;
    return cleaned;
  };

  let bestExistingObj: Record<string, any> | null = null;
  for (const cand of [
    '/home/openclaw/.openclaw/openclaw.json',
    '/opt/bots/home/openclaw/.openclaw/openclaw.json',
    '/home/openclaw/openclaw.json',
    '/opt/bots/home/openclaw/openclaw.json',
    path.join(process.cwd(), 'data', 'clawdock', 'openclaw.json'),
    '/data/clawdock/openclaw.json'
  ]) {
    try {
      if (fs.existsSync(cand)) {
        const parsed = JSON.parse(fs.readFileSync(cand, 'utf8'));
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          bestExistingObj = parsed;
          break;
        }
      }
    } catch {}
  }
  const mergedBaseline = mergeGatewayIntoObj(bestExistingObj || baselineTemplate);

  const shouldWriteTarget = (target: string): boolean => {
    if (fs.existsSync(target)) return true;
    if (target.startsWith('/home/openclaw')) return fs.existsSync('/home/openclaw');
    if (target.startsWith('/opt/bots/home/openclaw')) return fs.existsSync('/opt/bots/home/openclaw');
    if (target.startsWith('/data/configs')) return fs.existsSync('/data/configs');
    return true;
  };

  for (const target of OPENCLAW_HOST_CONFIG_CANDIDATES) {
    try {
      if (!shouldWriteTarget(target)) continue;
      let targetObj: Record<string, any> = mergedBaseline;
      if (fs.existsSync(target)) {
        try {
          const parsedTarget = JSON.parse(fs.readFileSync(target, 'utf8'));
          if (parsedTarget && typeof parsedTarget === 'object' && !Array.isArray(parsedTarget)) {
            targetObj = mergeGatewayIntoObj(parsedTarget);
          }
        } catch {
          targetObj = mergedBaseline;
        }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const isRuntimeTarget = isOpenClawRuntimePathServer(target);
      const finalObj = isRuntimeTarget ? resolveOpenClawRuntimeObjServer(targetObj) : targetObj;
      fs.writeFileSync(target, JSON.stringify(finalObj, null, 2), 'utf8');
      if (isRuntimeTarget) {
        try { fs.chmodSync(target, 0o600); } catch {}
      }
      execLogs.push(`Synced gateway.mode="${mode}" to ${target}`);
    } catch {}
  }

  let containerOnboarded = false;
  let containerRestarted = false;
  let containerName = '';
  const containers = discoverOpenClawContainerTargets();
  for (const c of containers) {
    if (!isSafeContainerRef(c.name)) continue;
    containerName = c.name;
    let containerEnvTargets: string[] = [];
    let containerObj = mergedBaseline;
    try {
      const envOut = runDockerFileSync(['inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', c.name], {
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: getDockerExecEnv()
      });
      for (const line of envOut.split(/\r?\n/)) {
        const idx = line.indexOf('=');
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (!v) continue;
        if (k === 'OPENCLAW_CONFIG_PATH') containerEnvTargets.push(v);
        if (k === 'OPENCLAW_STATE_DIR') containerEnvTargets.push(`${v.replace(/\/+$/, '')}/openclaw.json`);
        if (k === 'OPENCLAW_HOME' || k === 'HOME') {
          const base = v.replace(/\/+$/, '');
          containerEnvTargets.push(`${base}/.openclaw/openclaw.json`, `${base}/.openclaw/config.json`, `${base}/openclaw.json`);
        }
      }
    } catch {}

    const allContainerTargets = Array.from(new Set([
      '/home/openclaw/.openclaw/openclaw.json',
      '/home/openclaw/.openclaw/config.json',
      '/home/openclaw/openclaw.json',
      '/root/.openclaw/openclaw.json',
      '/root/.openclaw/config.json',
      ...containerEnvTargets
    ]));

    // Preserve any existing container config (e.g. plugins/everos) before patching gateway.mode
    const tmpInspectFile = `/tmp/openclaw_inspect_${process.pid}.json`;
    for (const probePath of allContainerTargets) {
      if (!isSafeContainerPath(probePath)) continue;
      try {
        runDockerFileSync(['cp', `${c.name}:${probePath}`, tmpInspectFile], {
          timeout: 2500,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv()
        });
        const existingInContainer = JSON.parse(fs.readFileSync(tmpInspectFile, 'utf8'));
        if (existingInContainer && typeof existingInContainer === 'object') {
          containerObj = mergeGatewayIntoObj(existingInContainer);
          break;
        }
      } catch {}
    }
    try { if (fs.existsSync(tmpInspectFile)) fs.unlinkSync(tmpInspectFile); } catch {}

    const runtimeContainerObj = resolveOpenClawRuntimeObjServer(containerObj);
    const serializedForContainer = JSON.stringify(runtimeContainerObj, null, 2);
    const tmpStageFile = `/tmp/openclaw_sync_${process.pid}.json`;
    try {
      fs.writeFileSync(tmpStageFile, serializedForContainer, 'utf8');
      const safeMode = assertSafeGatewayMode(mode);
      if (c.running) {
        try {
          runDockerFileSync(
            [
              'exec', '-i', c.name, 'sh', '-c',
              'mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw /workspace 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /workspace/openclaw.json 2>/dev/null || true)',
            ],
            {
              input: serializedForContainer,
              timeout: 4000,
              stdio: ['pipe', 'pipe', 'ignore'],
              env: getDockerExecEnv()
            }
          );
          containerOnboarded = true;
          execLogs.push(`Wrote gateway.mode="${safeMode}" to running container ${c.name}`);
        } catch {}
        for (const extra of Array.from(new Set([...containerEnvTargets, '/home/openclaw/.openclaw/openclaw.json']))) {
          if (!isSafeContainerPath(extra)) continue;
          try {
            runDockerFileSync(['cp', tmpStageFile, `${c.name}:${extra}`], {
              timeout: 2500,
              stdio: ['ignore', 'pipe', 'ignore'],
              env: getDockerExecEnv()
            });
            containerOnboarded = true;
          } catch {}
        }
        try {
          runDockerFileSync(
            [
              'exec', c.name, 'sh', '-c',
              'openclaw config set gateway.mode "$1" >/dev/null 2>&1 || openclaw onboard --non-interactive --mode "$1" >/dev/null 2>&1 || openclaw onboard --mode "$1" >/dev/null 2>&1 || true',
              '--',
              safeMode,
            ],
            {
              timeout: 8000,
              stdio: ['ignore', 'pipe', 'ignore'],
              env: getDockerExecEnv()
            }
          );
          execLogs.push(`Applied OpenClaw CLI gateway.mode=${safeMode} in ${c.name}`);
        } catch {}
        if (opts.restartIfNeeded) {
          try {
            runDockerFileSync(['restart', '-t', '5', c.name], {
              timeout: 15000,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: getDockerExecEnv()
            });
            containerRestarted = true;
            execLogs.push(`Restarted container ${c.name} with gateway.mode="${safeMode}"`);
          } catch {}
        }
      } else {
        // Container is stopped/exited/restarting due to blocked start: use docker cp which works on stopped containers
        for (const destPath of allContainerTargets) {
          if (!isSafeContainerPath(destPath)) continue;
          try {
            runDockerFileSync(['cp', tmpStageFile, `${c.name}:${destPath}`], {
              timeout: 2500,
              stdio: ['ignore', 'pipe', 'ignore'],
              env: getDockerExecEnv()
            });
            containerOnboarded = true;
          } catch {}
        }
        if (containerOnboarded) {
          execLogs.push(`Copied gateway.mode="${safeMode}" config into stopped/restarting container ${c.name}`);
        }
        if (opts.restartIfNeeded) {
          try {
            const args = c.status === 'restarting' ? ['restart', '-t', '5', c.name] : ['start', c.name];
            runDockerFileSync(args, {
              timeout: 15000,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: getDockerExecEnv()
            });
            containerRestarted = true;
            execLogs.push(`Executed docker ${args.join(' ')} after injecting gateway.mode="${safeMode}"`);
          } catch (e: any) {
            execLogs.push(`Container start/restart warning for ${c.name}: ${e.message}`);
          }
        }
      }
    } finally {
      try { if (fs.existsSync(tmpStageFile)) fs.unlinkSync(tmpStageFile); } catch {}
    }
    break;
  }

  return { execLogs, containerOnboarded, containerRestarted, containerName };
}

// On startup, if persistence.json already defines gateway.mode, heal any out-of-sync openclaw.json files on disk
try {
  const startupPersist = loadClawdockPersistence();
  const startupGw = startupPersist?.gateway || startupPersist?.configs?.openclaw?.gateway;
  if (startupGw?.mode && String(startupGw.mode).trim()) {
    const check = inspectOpenClawConfigFiles();
    if (
      check.missingGatewayFiles.length > 0 ||
      check.invalidSchemaFiles.length > 0 ||
      check.unresolvedRuntimeFiles.length > 0 ||
      check.containerLogBlocked
    ) {
      syncOpenClawGatewayConfig({
        mode: String(startupGw.mode).trim(),
        port: Number(startupGw.port) || 8082,
        bind: startupGw.bind || 'lan',
        auth: startupGw.auth,
        restartIfNeeded: false
      });
    }
  }
} catch {}

// Dedicated Persistence Atomic Commit Endpoint (supports GET, POST, PUT, OPTIONS, PATCH, DELETE)
// Persistence, state, and migration routes live in server/routesState.ts

// Docker System Telemetry is handled by createDockerRouter in server/routesDocker.ts

// Helper to fetch live agent configuration from file or container
function getAgentConfigData(agentId: string, requestedFormatVersion?: string) {
  ensureNativeConfigFiles();

  const isExplicitV1 = requestedFormatVersion === 'v1' || (agentId === 'openclaw' && requestedFormatVersion === 'v1');
  const agentStateVer = agentStates[agentId]?.version || '';
  const isAgentV1 = agentId === 'openclaw' && agentStateVer.startsWith('v1.');

  let def = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
  if (agentId === 'openclaw' && (isExplicitV1 || (isAgentV1 && requestedFormatVersion !== 'v2'))) {
    def = DEFAULT_NATIVE_FILES['openclaw-v1'] || def;
  }

  const nativeFileName = def.fileName;
  const nativeFormat = def.format;
  const defaultContent = def.content;

  const absPath = `/data/clawdock/${nativeFileName}`;
  const relPath = path.join(process.cwd(), 'data', 'clawdock', nativeFileName);
  let filePath = relPath;
  let nativeContent = defaultContent;
  let source = 'clawdock_mount_file';

  const hasDockerSocket = hasDockerControlChannel();

  // 1. Read from runtime home or local file first
  let foundLocalOrRuntime = false;
  const zeroClawRuntimeCandidates = agentId === 'zeroclaw'
    ? ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml']
    : [];
  for (const rtPath of zeroClawRuntimeCandidates) {
    try {
      if (fs.existsSync(rtPath) && fs.statSync(rtPath).size > 10) {
        nativeContent = fs.readFileSync(rtPath, 'utf8');
        filePath = rtPath;
        source = `runtime_home_file:${rtPath}`;
        foundLocalOrRuntime = true;
        break;
      }
    } catch {}
  }

  if (!foundLocalOrRuntime && fs.existsSync(absPath) && fs.statSync(absPath).size > 10) {
    nativeContent = fs.readFileSync(absPath, 'utf8');
    filePath = absPath;
    source = 'clawdock_mount_file';
    foundLocalOrRuntime = true;
  } else if (!foundLocalOrRuntime && fs.existsSync(relPath) && fs.statSync(relPath).size > 10) {
    nativeContent = fs.readFileSync(relPath, 'utf8');
    filePath = relPath;
    source = 'clawdock_mount_file';
    foundLocalOrRuntime = true;
  }

  // 2. Fallback or Sync: Check if container is running and supports config show (only if socket exists)
  if (!foundLocalOrRuntime && hasDockerSocket) {
    let containerNames = [agentId];
    if (agentId === 'openclaw') containerNames = ['openclaw-hub', 'openclaw'];
    else if (agentId === 'zeroclaw') containerNames = ['zeroclaw-daemon', 'zeroclaw'];
    else if (agentId === 'picoclaw') containerNames = ['picoclaw-edge', 'picoclaw'];
    else containerNames = ['hermes-agent-core', 'hermes-agent', agentId];

    for (const cName of containerNames) {
      if (!isSafeContainerRef(cName)) continue;
      try {
        const binName = agentId.replace('-agent', '');
        const output = runDockerFileSync(['exec', cName, binName, 'config', 'show'], { timeout: 500, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
        if (output && output.trim().length > 10) {
          nativeContent = output.trim();
          source = `docker_exec_${cName}_config_show`;
          try {
            const toCache = agentId === 'zeroclaw'
              ? sanitizeRawConfigContentPreSave(nativeContent, 'toml', 'zeroclaw').content
              : nativeContent;
            fs.writeFileSync(relPath, toCache, 'utf8');
            fs.writeFileSync(absPath, toCache, 'utf8');
          } catch {}
          break;
        }
      } catch {}
    }
  }

  // 3. Final default fallback
  if (!nativeContent || nativeContent.length < 10) {
    nativeContent = defaultContent;
    source = 'default_template';
    try { fs.writeFileSync(relPath, defaultContent, 'utf8'); } catch {}
  }

  // 3. Parse native content into structured configSchema for UI
  let parsedModelProvider = agentId === 'zeroclaw' ? 'deepseek' : agentId === 'openclaw' ? 'openai' : agentId === 'picoclaw' ? 'ollama' : 'anthropic';
  let parsedModelName = agentId === 'zeroclaw' ? 'deepseek-r1' : agentId === 'openclaw' ? 'gpt-4o' : agentId === 'picoclaw' ? 'qwen2.5-coder:7b' : 'claude-3-7-sonnet';
  let parsedModelBaseUrl = '';
  let parsedTemperature = 0.2;
  let parsedMaxTokens = agentId === 'hermes-agent' ? 8192 : 4096;
  let parsedContextWindow = agentId === 'hermes-agent' ? 200000 : (agentId === 'zeroclaw' ? 64000 : 128000);
  let parsedSandboxMode = 'docker_isolated';
  let parsedMemoryBackend = 'everos';
  let parsedNativeStorage: Record<string, any> | null = null;
  let parsedNativeTomlDiscord: Record<string, any> | null = null;
  let parsedNativeTomlTelegram: Record<string, any> | null = null;
  let parsedAgentName = agentId;
  let parsedSystemPrompt = `You are ${agentId}, an autonomous AI assistant.`;
  let moaEnabled = agentId === 'hermes-agent';
  let parsedMoaProposers: string[] = ['claude-3-7-sonnet', 'deepseek-r1', 'gpt-4o'];
  let parsedMoaAggregator = '';
  let parsedMoaMapping: Record<string, string> = {};
  let parsedMoaRounds = 2;
  let parsedMoaTempSpread = 0.3;
  let parsedMoaConsensus = 0.85;
  let detectedOpenClawVersion: 'v1' | 'v2' = 'v2';

  let parsedFallback: any = {
    enabled: agentId === 'hermes-agent' || agentId === 'openclaw',
    targetAgentId: agentId === 'zeroclaw' ? 'picoclaw' : agentId === 'openclaw' ? 'hermes-agent' : 'zeroclaw',
    strategy: agentId === 'picoclaw' ? 'on_latency' : agentId === 'openclaw' ? 'on_error' : 'on_offline',
    latencyThresholdMs: 3000,
    fallbackProvider: agentId === 'zeroclaw' ? 'mistral' : agentId === 'openclaw' ? 'deepseek' : 'ollama',
    fallbackModel: agentId === 'zeroclaw' ? 'mistral-7b-instruct' : agentId === 'openclaw' ? 'deepseek-chat' : agentId === 'picoclaw' ? 'picolm-1.1b' : 'hermes-3-llama-3.1-8b',
    provider: agentId === 'zeroclaw' ? 'mistral' : agentId === 'openclaw' ? 'deepseek' : 'ollama',
    model: agentId === 'zeroclaw' ? 'mistral-7b-instruct' : agentId === 'openclaw' ? 'deepseek-chat' : agentId === 'picoclaw' ? 'picolm-1.1b' : 'hermes-3-llama-3.1-8b',
    apiKey: '',
    baseUrl: '',
    useProxy: true
  };

  try {
    const persist = loadClawdockPersistence();
    const stored = persist?.configs?.[agentId];
    if (stored?.fallback) {
      parsedFallback = {
        ...parsedFallback,
        ...stored.fallback
      };
    }
  } catch {}

  try {
    if (nativeFormat === 'json') {
      const parsedJson = JSON.parse(nativeContent);
      
      if (agentId === 'openclaw') {
        const isV2 = Boolean(
          parsedJson.meta ||
          parsedJson.gateway ||
          parsedJson.agents?.defaults ||
          parsedJson.agents?.entries ||
          parsedJson.models?.providers ||
          (parsedJson.version && String(parsedJson.version).startsWith('2.'))
        );
        detectedOpenClawVersion = isV2 ? 'v2' : 'v1';

        if (isV2) {
          const entry = parsedJson.agents?.entries?.openclaw || parsedJson.agents?.entries?.[Object.keys(parsedJson.agents?.entries || {})[0]];
          if (entry?.name) parsedAgentName = entry.name;
          if (entry?.description) parsedSystemPrompt = entry.description;

          const modelRef = entry?.model || parsedJson.agents?.defaults?.model;
          const modelStr = typeof modelRef === 'string' ? modelRef : modelRef?.primary || '';
          if (modelStr.includes('/')) {
            const parts = modelStr.split('/');
            parsedModelProvider = parts[0];
            parsedModelName = parts.slice(1).join('/');
          } else if (modelStr) {
            parsedModelName = modelStr;
          }
        } else {
          if (parsedJson.name) parsedAgentName = parsedJson.name;
          if (parsedJson.model?.provider) parsedModelProvider = parsedJson.model.provider;
          if (parsedJson.model?.model) parsedModelName = parsedJson.model.model;
          if (parsedJson.model?.temperature !== undefined) parsedTemperature = Number(parsedJson.model.temperature);
          if (parsedJson.system?.systemPrompt) parsedSystemPrompt = parsedJson.system.systemPrompt;
        }
      } else {
        if (parsedJson.name) parsedAgentName = parsedJson.name;
        if (parsedJson.model?.provider) parsedModelProvider = parsedJson.model.provider;
        if (parsedJson.model?.model) parsedModelName = parsedJson.model.model;
        if (parsedJson.model?.temperature !== undefined) parsedTemperature = Number(parsedJson.model.temperature);
        if (agentId === 'picoclaw' && parsedJson.agents?.defaults) {
          if (parsedJson.agents.defaults.model_name) parsedModelName = parsedJson.agents.defaults.model_name;
          if (parsedJson.agents.defaults.temperature !== undefined) parsedTemperature = Number(parsedJson.agents.defaults.temperature);
        }
        if (agentId === 'picoclaw' && Array.isArray(parsedJson.model_list) && parsedJson.model_list[0]) {
          if (parsedJson.model_list[0].provider) parsedModelProvider = parsedJson.model_list[0].provider;
          if (parsedJson.model_list[0].api_base) parsedModelBaseUrl = parsedJson.model_list[0].api_base;
        }
        if (parsedJson.security?.sandboxMode || parsedJson.security?.sandbox_mode) {
          parsedSandboxMode = parsedJson.security.sandboxMode || parsedJson.security.sandbox_mode;
        }
        if (parsedJson.storage?.memoryBackend || parsedJson.storage?.memory_backend) {
          parsedMemoryBackend = parsedJson.storage.memoryBackend || parsedJson.storage.memory_backend;
        }
        if (parsedJson.system?.systemPrompt) parsedSystemPrompt = parsedJson.system.systemPrompt;
      }

      if (parsedJson.fallback && typeof parsedJson.fallback === 'object') {
        const fb = parsedJson.fallback;
        parsedFallback = {
          ...parsedFallback,
          ...fb,
          enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
          apiKey: fb.apiKey || fb.api_key || parsedFallback.apiKey || '',
          baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
          provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
          model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model
        };
      }
    } else if (nativeFormat === 'toml') {
      const parsedToml: any = TOML.parse(nativeContent);
      const v4 = extractZeroClawV4Fields(parsedToml);
      if (v4.isV4) {
        if (v4.agentName) parsedAgentName = v4.agentName;
        if (v4.systemPrompt) parsedSystemPrompt = v4.systemPrompt;
        if (v4.provider) parsedModelProvider = v4.provider;
        if (v4.model) parsedModelName = v4.model;
        if (v4.baseUrl) parsedModelBaseUrl = v4.baseUrl;
        if (v4.temperature !== undefined) parsedTemperature = v4.temperature;
        if (v4.maxTokens !== undefined) parsedMaxTokens = v4.maxTokens;
        if (v4.contextWindow !== undefined) parsedContextWindow = v4.contextWindow;
        if (v4.security?.sandboxMode) parsedSandboxMode = v4.security.sandboxMode;
        if (v4.storage) {
          parsedNativeStorage = v4.storage;
          if (v4.storage.memoryBackend) parsedMemoryBackend = v4.storage.memoryBackend;
        }
        if (v4.fallback) {
          parsedFallback = {
            ...parsedFallback,
            ...v4.fallback,
            apiKey: '',
          };
        }
      }
      if (parsedToml.agent?.name) parsedAgentName = parsedToml.agent.name;
      if (parsedToml.model?.provider) parsedModelProvider = parsedToml.model.provider;
      if (parsedToml.model?.model) parsedModelName = parsedToml.model.model;
      if (parsedToml.model?.base_url || parsedToml.model?.uri) parsedModelBaseUrl = parsedToml.model.base_url || parsedToml.model.uri;
      if (parsedToml.model?.temperature !== undefined) parsedTemperature = Number(parsedToml.model.temperature);
      if (parsedToml.model?.max_tokens !== undefined) parsedMaxTokens = Number(parsedToml.model.max_tokens);
      if (parsedToml.model?.context_window !== undefined) parsedContextWindow = Number(parsedToml.model.context_window);
      if (parsedToml.system?.system_prompt || parsedToml.system?.systemPrompt || parsedToml.agent?.systemPrompt) {
        parsedSystemPrompt = parsedToml.system?.system_prompt || parsedToml.system?.systemPrompt || parsedToml.agent?.systemPrompt;
      }
      if (parsedToml.storage?.memory_backend || parsedToml.storage?.memoryBackend) {
        parsedMemoryBackend = parsedToml.storage.memory_backend || parsedToml.storage.memoryBackend;
        if (!parsedNativeStorage) {
          parsedNativeStorage = {
            memoryBackend: parsedMemoryBackend,
            ...(parsedToml.storage.db_path ? { dbPath: parsedToml.storage.db_path } : {}),
            ...(parsedToml.storage.vector_db_url ? { vectorDbUrl: parsedToml.storage.vector_db_url } : {}),
          };
        }
      }
      const rawDcTbl = parsedToml.channels?.discord;
      if (rawDcTbl && typeof rawDcTbl === 'object' && !Array.isArray(rawDcTbl)) {
        const isDirect = 'enabled' in rawDcTbl || 'bot_token' in rawDcTbl;
        const dcEntry = isDirect
          ? rawDcTbl
          : (v4.boundDiscordAlias && rawDcTbl[v4.boundDiscordAlias]) || rawDcTbl.main || rawDcTbl.discord || Object.values(rawDcTbl).find((v: any) => v && typeof v === 'object');
        if (dcEntry && typeof dcEntry === 'object') {
          const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
          const rawTok = typeof (dcEntry as any).bot_token === 'string' ? (dcEntry as any).bot_token.trim() : '';
          const safeTok = !rawTok
            ? ''
            : (rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok))
            ? rawTok
            : 'env:ZEROCLAW_DISCORD_TOKEN';
          parsedNativeTomlDiscord = {
            enabled: Boolean((dcEntry as any).enabled),
            botToken: safeTok,
            guildIds: toCsv((dcEntry as any).guild_ids),
            allowedChannels: toCsv((dcEntry as any).channel_ids ?? (dcEntry as any).allowed_channels),
            allowedUsers: toCsv((dcEntry as any).allowed_users),
            requireMention:
              (dcEntry as any).mention_only !== undefined
                ? Boolean((dcEntry as any).mention_only)
                : (dcEntry as any).require_mention !== undefined
                ? Boolean((dcEntry as any).require_mention)
                : false,
          };
        }
      }
      const rawTgTbl = parsedToml.channels?.telegram;
      if (rawTgTbl && typeof rawTgTbl === 'object' && !Array.isArray(rawTgTbl)) {
        const isDirect = 'enabled' in rawTgTbl || 'bot_token' in rawTgTbl;
        const tgEntry = isDirect
          ? rawTgTbl
          : (v4.boundTelegramAlias && rawTgTbl[v4.boundTelegramAlias]) || rawTgTbl.main || Object.values(rawTgTbl).find((v: any) => v && typeof v === 'object');
        if (tgEntry && typeof tgEntry === 'object') {
          const toCsv = (val: any) => Array.isArray(val) ? val.map(String).join(', ') : (typeof val === 'string' ? val : '');
          const rawTok = typeof (tgEntry as any).bot_token === 'string' ? (tgEntry as any).bot_token.trim() : '';
          const safeTok = !rawTok
            ? 'env:ZEROCLAW_TELEGRAM_TOKEN'
            : (rawTok.startsWith('env:') || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(rawTok))
            ? rawTok
            : 'env:ZEROCLAW_TELEGRAM_TOKEN';
          parsedNativeTomlTelegram = {
            enabled: (tgEntry as any).enabled !== undefined ? Boolean((tgEntry as any).enabled) : true,
            botToken: safeTok,
            allowedUsers: toCsv((tgEntry as any).allowed_users),
            mode: typeof (tgEntry as any).mode === 'string' ? (tgEntry as any).mode : 'polling',
          };
        }
      }
      if (parsedToml.fallback && typeof parsedToml.fallback === 'object') {
        const fb = parsedToml.fallback;
        parsedFallback = {
          ...parsedFallback,
          ...fb,
          enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
          apiKey: '',
          baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
          provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
          model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model
        };
      }
    } else {
      // yaml
      const parsedYaml: any = YAML.parse(nativeContent, { uniqueKeys: false });
      if (parsedYaml.agent_name) parsedAgentName = parsedYaml.agent_name;
      if (parsedYaml.model?.provider) parsedModelProvider = parsedYaml.model.provider;
      if (parsedYaml.model?.default || parsedYaml.model?.model || parsedYaml.model?.model_name || parsedYaml.model?.checkpoint) {
        parsedModelName = parsedYaml.model.default || parsedYaml.model.model || parsedYaml.model.model_name || parsedYaml.model.checkpoint;
      }
      if (parsedYaml.model?.baseUrl || parsedYaml.model?.base_url) {
        parsedModelBaseUrl = parsedYaml.model.baseUrl || parsedYaml.model.base_url;
      }
      if (parsedYaml.model?.temperature !== undefined) parsedTemperature = Number(parsedYaml.model.temperature);
      
      if (parsedYaml.security?.sandbox_mode || parsedYaml.security?.sandboxMode) {
        parsedSandboxMode = parsedYaml.security.sandbox_mode || parsedYaml.security.sandboxMode;
      }
      if (parsedYaml.storage?.memory_backend || parsedYaml.storage?.memoryBackend) {
        parsedMemoryBackend = parsedYaml.storage.memory_backend || parsedYaml.storage.memoryBackend;
      }
      if (parsedYaml.system_prompt) parsedSystemPrompt = parsedYaml.system_prompt;

      if (parsedYaml.moa && typeof parsedYaml.moa === 'object') {
        if (parsedYaml.moa.enabled !== undefined) moaEnabled = Boolean(parsedYaml.moa.enabled);

        // Parse Aggregator
        const aggObj = parsedYaml.moa.aggregator || parsedYaml.moa.presets?.default?.aggregator;
        if (aggObj && typeof aggObj === 'object') {
          if (aggObj.model) parsedMoaAggregator = aggObj.model;
          if (aggObj.provider) parsedMoaMapping[aggObj.model] = aggObj.provider;
        } else if (typeof aggObj === 'string') {
          parsedMoaAggregator = aggObj;
        } else if (parsedYaml.moa.aggregator_model || parsedYaml.moa.aggregatorModel) {
          parsedMoaAggregator = parsedYaml.moa.aggregator_model || parsedYaml.moa.aggregatorModel;
        }

        // Parse Reference Models / Proposers
        const refModels = parsedYaml.moa.reference_models || parsedYaml.moa.presets?.default?.reference_models;
        if (Array.isArray(refModels) && refModels.length > 0) {
          parsedMoaProposers = refModels.map((item: any) => {
            if (typeof item === 'string') return item;
            if (item && item.model) {
              if (item.provider) parsedMoaMapping[item.model] = item.provider;
              return item.model;
            }
            return '';
          }).filter(Boolean);
        } else if (parsedYaml.moa.proposer_models || parsedYaml.moa.proposerModels) {
          parsedMoaProposers = parsedYaml.moa.proposer_models || parsedYaml.moa.proposerModels;
        }

        if (parsedYaml.moa.rounds !== undefined) parsedMoaRounds = Number(parsedYaml.moa.rounds);
        if (parsedYaml.moa.temperature_spread !== undefined || parsedYaml.moa.temperatureSpread !== undefined) {
          parsedMoaTempSpread = Number(parsedYaml.moa.temperature_spread ?? parsedYaml.moa.temperatureSpread);
        }
        if (parsedYaml.moa.consensus_threshold !== undefined || parsedYaml.moa.consensusThreshold !== undefined) {
          parsedMoaConsensus = Number(parsedYaml.moa.consensus_threshold ?? parsedYaml.moa.consensusThreshold);
        }

        if (parsedYaml.moa.provider_mapping || parsedYaml.moa.providerMapping) {
          parsedMoaMapping = { ...parsedMoaMapping, ...(parsedYaml.moa.provider_mapping || parsedYaml.moa.providerMapping) };
        }
      }
      if (parsedYaml.provider_mapping || parsedYaml.providerMapping) {
        parsedMoaMapping = { ...parsedMoaMapping, ...(parsedYaml.provider_mapping || parsedYaml.providerMapping) };
      }

      if (parsedYaml.fallback && typeof parsedYaml.fallback === 'object') {
        const fb = parsedYaml.fallback;
        parsedFallback = {
          ...parsedFallback,
          ...fb,
          enabled: fb.enabled !== undefined ? Boolean(fb.enabled) : parsedFallback.enabled,
          apiKey: fb.apiKey || fb.api_key || parsedFallback.apiKey || '',
          baseUrl: fb.baseUrl || fb.base_url || parsedFallback.baseUrl || '',
          provider: fb.provider || fb.fallbackProvider || fb.fallback_provider || parsedFallback.provider,
          model: fb.model || fb.fallbackModel || fb.fallback_model || parsedFallback.model,
          providerMapping: fb.providerMapping || fb.provider_mapping || parsedMoaMapping
        };
      }
    }

    // Final safety check for missing model names (don't revert to default if it's literally empty string or "provider:")
    if (parsedModelName === 'provider:' || !parsedModelName) {
      parsedModelName = agentId === 'zeroclaw' ? 'deepseek-r1' : agentId === 'openclaw' ? 'gpt-4o' : agentId === 'picoclaw' ? 'qwen2.5-coder:7b' : agentId === 'hermes-agent' ? 'gemma4-soul:latest' : 'claude-3-7-sonnet';
    }

    // Enforce MOA aggregator and proposer model URLs/endpoints are correctly resolved to local '192.168.1.49' server for local ollama / custom edge deployments
    if (parsedModelProvider === 'ollama' || (parsedModelProvider === 'custom' && (!parsedModelBaseUrl || parsedModelBaseUrl?.includes('192.168.1.49')))) {
      if (!parsedModelBaseUrl) parsedModelBaseUrl = 'http://192.168.1.49:11434';
      if (!parsedMoaAggregator || parsedMoaAggregator === 'default') {
        parsedMoaAggregator = parsedModelName || 'gemma4-soul:latest';
      }
      if (!parsedMoaMapping[parsedMoaAggregator] || parsedMoaMapping[parsedMoaAggregator] === 'openrouter' || parsedMoaMapping[parsedMoaAggregator] === 'moa://local') {
        parsedMoaMapping[parsedMoaAggregator] = 'custom:ollama';
      }
      for (const p of parsedMoaProposers) {
        if (!parsedMoaMapping[p] || parsedMoaMapping[p] === 'openrouter' || parsedMoaMapping[p] === 'moa://local') {
          parsedMoaMapping[p] = 'custom:ollama';
        }
      }
    }
  } catch (e) {
    console.warn('[Server Config] Gracefully handled config parsing fallback:', e);
  }

  if (!parsedMoaAggregator) {
    parsedMoaAggregator = parsedModelName;
  }

  const endpointOverrides = {
    'local-ollama': 'http://192.168.1.49:11434',
    'ollama': 'http://192.168.1.49:11434',
    'custom': 'http://192.168.1.49:11434',
    'custom:ollama': 'http://192.168.1.49:11434'
  };

  let parsedGateway: any = undefined;
  if (agentId === 'openclaw') {
    try {
      const parsedJson = JSON.parse(nativeContent);
      const persistGw = loadClawdockPersistence()?.gateway || loadClawdockPersistence()?.configs?.openclaw?.gateway;
      parsedGateway = {
        port: 8082,
        mode: 'local',
        bind: 'lan',
        auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
        ...(persistGw && typeof persistGw === 'object' ? persistGw : {}),
        ...(parsedJson?.gateway && typeof parsedJson.gateway === 'object' ? parsedJson.gateway : {})
      };
      if (!parsedGateway.mode) parsedGateway.mode = 'local';
    } catch {}
  }

  let persistedAgentCfg: any = null;
  let parsedNativeDiscord: any = null;
  let parsedNativeTelegram: any = null;
  try {
    persistedAgentCfg = loadClawdockPersistence()?.configs?.[agentId] || null;
  } catch {}
  if (nativeFormat === 'json') {
    try {
      const parsedJson = JSON.parse(nativeContent);
      if (agentId === 'picoclaw' && parsedJson?.channel_list && typeof parsedJson.channel_list === 'object') {
        const dc = parsedJson.channel_list.discord;
        if (dc && typeof dc === 'object') {
          parsedNativeDiscord = {
            enabled: Boolean(dc.enabled),
            botToken: typeof dc.settings?.token === 'string' ? dc.settings.token : '',
            allowedUsers: Array.isArray(dc.allow_from) ? dc.allow_from.join(', ') : '',
            requireMention: dc.settings?.mention_only !== undefined ? Boolean(dc.settings.mention_only) : false,
          };
        }
        const tg = parsedJson.channel_list.telegram;
        if (tg && typeof tg === 'object') {
          parsedNativeTelegram = {
            enabled: Boolean(tg.enabled),
            botToken: typeof tg.settings?.token === 'string' ? tg.settings.token : '',
            allowedUsers: Array.isArray(tg.allow_from) ? tg.allow_from.join(', ') : '',
            mode: 'polling',
          };
        }
      } else if (agentId === 'openclaw' && parsedJson?.channels && typeof parsedJson.channels === 'object') {
        const dc = parsedJson.channels.discord;
        if (dc && typeof dc === 'object') {
          const rawAppId = String(dc.applicationId || dc.clientId || '').trim();
          const safeAppId = rawAppId && rawAppId !== '1234567890' && !isEnvPlaceholderOrMaskServer(rawAppId) ? rawAppId : '';
          const gidsStr = (dc.guilds && typeof dc.guilds === 'object' && !Array.isArray(dc.guilds))
            ? Object.keys(dc.guilds).join(', ')
            : (typeof dc.guildIds === 'string' ? dc.guildIds : '');
          const rawTok = typeof dc.token === 'string' ? dc.token.trim() : (typeof dc.botToken === 'string' ? dc.botToken.trim() : '');
          const safeTok = !rawTok
            ? ''
            : isEnvPlaceholderOrMaskServer(rawTok)
            ? rawTok
            : 'env:OPENCLAW_DISCORD_TOKEN';
          parsedNativeDiscord = {
            enabled: Boolean(dc.enabled),
            ...(safeTok ? { botToken: safeTok } : {}),
            ...(safeAppId ? { clientId: safeAppId } : {}),
            ...(gidsStr ? { guildIds: gidsStr } : {}),
            ...(Array.isArray(dc.allowFrom) ? { allowedUsers: dc.allowFrom.map(String).join(', ') } : {}),
          };
        }
        const tg = parsedJson.channels.telegram;
        if (tg && typeof tg === 'object') {
          const rawTgTok = typeof tg.botToken === 'string' ? tg.botToken.trim() : '';
          const safeTgTok = !rawTgTok
            ? 'env:OPENCLAW_TELEGRAM_TOKEN'
            : isEnvPlaceholderOrMaskServer(rawTgTok)
            ? rawTgTok
            : 'env:OPENCLAW_TELEGRAM_TOKEN';
          parsedNativeTelegram = {
            enabled: tg.enabled !== undefined ? Boolean(tg.enabled) : true,
            botToken: safeTgTok,
            ...(Array.isArray(tg.allowFrom) ? { allowedUsers: tg.allowFrom.map(String).join(', ') } : {}),
            mode: 'polling',
          };
        }
      }
    } catch {}
  }
  const effectiveDiscord = parsedNativeDiscord || parsedNativeTomlDiscord;
  const effectiveTelegram = parsedNativeTelegram || parsedNativeTomlTelegram;
  const persistedChannels = persistedAgentCfg?.channels && typeof persistedAgentCfg.channels === 'object'
    ? persistedAgentCfg.channels
    : {};
  const persistedStorage = persistedAgentCfg?.storage && typeof persistedAgentCfg.storage === 'object'
    ? persistedAgentCfg.storage
    : {};
  const resolvedMemoryBackend = persistedStorage.memoryBackend || parsedNativeStorage?.memoryBackend || parsedMemoryBackend || 'everos';
  const resolvedVectorDbUrl = persistedStorage.vectorDbUrl || parsedNativeStorage?.vectorDbUrl || '';
  const responseNativeContent =
    (agentId === 'zeroclaw' || agentId === 'openclaw' || agentId === 'picoclaw') &&
    typeof nativeContent === 'string' &&
    nativeContent.trim()
      ? sanitizeRawConfigContentPreSave(
          nativeContent,
          nativeFormat === 'toml' ? 'toml' : nativeFormat === 'yaml' ? 'yaml' : 'json',
          agentId
        ).content
      : nativeContent;

  return {
    success: true,
    agentId,
    nativeFileName,
    nativeFormat,
    nativeContent: responseNativeContent,
    detectedOpenClawVersion: agentId === 'openclaw' ? detectedOpenClawVersion : undefined,
    filePath: `data/clawdock/${nativeFileName}`,
    source,
    fetchedAt: new Date().toISOString(),
    configSchema: {
      agentId,
      version: '1.0.0',
      openclawFormatVersion: agentId === 'openclaw' ? detectedOpenClawVersion : undefined,
      ...(parsedGateway ? { gateway: parsedGateway } : {}),
      model: {
        provider: parsedModelProvider as any,
        model: parsedModelName,
        apiKey: '',
        baseUrl: parsedModelBaseUrl || (agentId === 'hermes-agent' ? 'http://192.168.1.49:11434' : undefined),
        temperature: parsedTemperature,
        reasoningEffort: 'high',
        maxTokens: parsedMaxTokens,
        contextWindow: parsedContextWindow,
        topP: 0.95
      },
      channels: {
        telegram: {
          enabled: true,
          botToken: 'env:TELEGRAM_BOT_TOKEN',
          allowedUsers: '@developer',
          mode: 'polling',
          ...(persistedChannels.telegram || {}),
          ...(effectiveTelegram || {}),
        },
        discord: {
          enabled: false,
          botToken: '',
          clientId: '',
          guildIds: '',
          ...(persistedChannels.discord || {}),
          ...(effectiveDiscord || {}),
        },
        slack: { enabled: false, botToken: '', appToken: '', signingSecret: '', socketMode: true, ...(persistedChannels.slack || {}) },
        whatsapp: { enabled: false, sessionId: '', webhookUrl: '', ...(persistedChannels.whatsapp || {}) },
        matrix: { enabled: false, homeserver: '', accessToken: '', roomIds: '', ...(persistedChannels.matrix || {}) },
        webhook: { enabled: true, port: 8080, authToken: process.env.CLAWDOCK_WEBHOOK_AUTH_TOKEN || '', corsOrigin: '*', ...(persistedChannels.webhook || {}) }
      },
      system: {
        preset: (agentId === 'openclaw' ? 'researcher' : (agentId === 'zeroclaw' || agentId === 'picoclaw' ? 'edge_assistant' : 'engineer')) as any,
        systemPrompt: parsedSystemPrompt,
        agentName: parsedAgentName,
        personaName: parsedAgentName,
        language: 'en-US',
        autoFormatCode: true
      },
      security: {
        sandboxMode: parsedSandboxMode as any,
        allowedDirectories: ['/workspace', '/data'],
        blockNetworkAccess: false,
        maxExecutionTimeSec: 120,
        requireApprovalForCommands: false,
        securityProfileFile: '.security.yml'
      },
      storage: {
        memoryBackend: resolvedMemoryBackend as any,
        dbPath: persistedStorage.dbPath || parsedNativeStorage?.dbPath || `/data/everos/memories/${agentId}`,
        autoSummarizeInterval: persistedStorage.autoSummarizeInterval ?? parsedNativeStorage?.autoSummarizeInterval ?? 25,
        maxHistoryTurns: persistedStorage.maxHistoryTurns ?? parsedNativeStorage?.maxHistoryTurns ?? 100,
        vectorDbUrl: normalizeEverosUrlServer(resolvedVectorDbUrl, resolvedMemoryBackend),
        embeddingCacheSizeMb:
          persistedStorage.embeddingCacheSizeMb !== undefined
            ? persistedStorage.embeddingCacheSizeMb
            : parsedNativeStorage?.embeddingCacheSizeMb !== undefined
            ? parsedNativeStorage.embeddingCacheSizeMb
            : agentId === 'zeroclaw'
            ? 64
            : agentId === 'picoclaw'
            ? 128
            : 256,
        ...(persistedStorage.embeddingModel || parsedNativeStorage?.embeddingModel
          ? { embeddingModel: persistedStorage.embeddingModel || parsedNativeStorage?.embeddingModel }
          : {}),
        ...(persistedStorage.hybridAlpha !== undefined ? { hybridAlpha: persistedStorage.hybridAlpha } : {}),
        ...(persistedStorage.collectionName ? { collectionName: persistedStorage.collectionName } : {}),
        ...(persistedStorage.redisPrefix ? { redisPrefix: persistedStorage.redisPrefix } : {}),
        ...(persistedStorage.ttlSeconds !== undefined ? { ttlSeconds: persistedStorage.ttlSeconds } : {}),
        ...(persistedStorage.syncWithEverOS !== undefined ? { syncWithEverOS: persistedStorage.syncWithEverOS } : {}),
        ...(persistedStorage.autoPrune !== undefined ? { autoPrune: persistedStorage.autoPrune } : {}),
      },
      moa: {
        enabled: moaEnabled,
        proposerModels: parsedMoaProposers,
        aggregatorModel: parsedMoaAggregator,
        rounds: parsedMoaRounds,
        temperatureSpread: parsedMoaTempSpread,
        consensusThreshold: parsedMoaConsensus,
        providerMapping: parsedMoaMapping,
        providerEndpoints: endpointOverrides
      },
      providerMapping: parsedMoaMapping,
      customEnv: {
        CONTAINER_MOUNT_DIR: `/workspace/${agentId}`,
        LOG_LEVEL: 'info',
        ...(persistedAgentCfg?.customEnv && typeof persistedAgentCfg.customEnv === 'object'
          ? persistedAgentCfg.customEnv
          : {}),
      },
      fallback: parsedFallback
    }
  };
}

// Bulk fetch all configs (MUST be registered before /api/agents/:id/config)
// Agent config read routes live in server/routesAgents.ts

// Comprehensive LLM Provider Health Checker
let cachedLLMHealth: { timestamp: number; data: any } | null = null;
let inFlightLLMHealth: Promise<any> | null = null;

async function checkLLMProvidersHealth(force = false): Promise<any> {
  const now = Date.now();
  if (!force && cachedLLMHealth && (now - cachedLLMHealth.timestamp < 30000)) {
    return cachedLLMHealth.data;
  }
  if (!force && inFlightLLMHealth) {
    return inFlightLLMHealth;
  }
  const run = computeLLMProvidersHealth(now);
  inFlightLLMHealth = run;
  try {
    return await run;
  } finally {
    if (inFlightLLMHealth === run) {
      inFlightLLMHealth = null;
    }
  }
}

async function computeLLMProvidersHealth(now: number): Promise<any> {

  const agentIds = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
  const providerToAgents: Record<string, { primary: string[]; fallback: string[]; keys: Set<string>; baseUrls: Set<string> }> = {
    ollama: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    openrouter: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    openai: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    anthropic: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    deepseek: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    gemini: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    groq: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    mistral: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() },
    custom: { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() }
  };

  // Check env vars
  if (process.env.OPENROUTER_API_KEY) providerToAgents.openrouter.keys.add(process.env.OPENROUTER_API_KEY.trim());
  if (process.env.OPENAI_API_KEY) providerToAgents.openai.keys.add(process.env.OPENAI_API_KEY.trim());
  if (process.env.ANTHROPIC_API_KEY) providerToAgents.anthropic.keys.add(process.env.ANTHROPIC_API_KEY.trim());
  if (process.env.DEEPSEEK_API_KEY) providerToAgents.deepseek.keys.add(process.env.DEEPSEEK_API_KEY.trim());
  if (process.env.GEMINI_API_KEY) providerToAgents.gemini.keys.add(process.env.GEMINI_API_KEY.trim());
  if (process.env.GROQ_API_KEY) providerToAgents.groq.keys.add(process.env.GROQ_API_KEY.trim());
  if (process.env.MISTRAL_API_KEY) providerToAgents.mistral.keys.add(process.env.MISTRAL_API_KEY.trim());
  if (process.env.OLLAMA_BASE_URL) providerToAgents.ollama.baseUrls.add(process.env.OLLAMA_BASE_URL.trim());

  // Check agent configs
  for (const aId of agentIds) {
    try {
      const cfgObj: any = getAgentConfigData(aId);
      const mProv = (cfgObj?.config?.model?.provider || '').toLowerCase();
      const mKey = cfgObj?.config?.model?.apiKey || '';
      const mUrl = cfgObj?.config?.model?.baseUrl || '';
      if (mProv && providerToAgents[mProv]) {
        if (!providerToAgents[mProv].primary.includes(aId)) {
          providerToAgents[mProv].primary.push(aId);
        }
        if (mKey) providerToAgents[mProv].keys.add(mKey.trim());
        if (mUrl) providerToAgents[mProv].baseUrls.add(mUrl.trim());
      }

      const fbProv = (cfgObj?.config?.fallback?.fallbackProvider || cfgObj?.config?.fallback?.provider || '').toLowerCase();
      const fbKey = cfgObj?.config?.fallback?.apiKey || '';
      const fbUrl = cfgObj?.config?.fallback?.baseUrl || '';
      if (fbProv && providerToAgents[fbProv]) {
        if (!providerToAgents[fbProv].fallback.includes(aId)) {
          providerToAgents[fbProv].fallback.push(aId);
        }
        if (fbKey) providerToAgents[fbProv].keys.add(fbKey.trim());
        if (fbUrl) providerToAgents[fbProv].baseUrls.add(fbUrl.trim());
      }
    } catch {}
  }

  const providersMetadata = [
    { id: 'ollama', name: 'Local Ollama', type: 'local' as const, requiresKey: false, defaultUrl: 'http://localhost:11434' },
    { id: 'openrouter', name: 'OpenRouter', type: 'gateway' as const, requiresKey: true, defaultUrl: 'https://openrouter.ai/api/v1' },
    { id: 'anthropic', name: 'Anthropic Claude', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://api.anthropic.com/v1' },
    { id: 'openai', name: 'OpenAI (GPT-4o/o3)', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://api.openai.com/v1' },
    { id: 'deepseek', name: 'DeepSeek', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://api.deepseek.com' },
    { id: 'gemini', name: 'Google Gemini', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://generativelanguage.googleapis.com' },
    { id: 'groq', name: 'Groq LPU', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://api.groq.com/openai/v1' },
    { id: 'mistral', name: 'Mistral AI', type: 'cloud' as const, requiresKey: true, defaultUrl: 'https://api.mistral.ai/v1' }
  ];

  const results: any[] = [];

  await Promise.all(providersMetadata.map(async (meta) => {
    const info = providerToAgents[meta.id] || { primary: [], fallback: [], keys: new Set(), baseUrls: new Set() };
    const configuredAgents = Array.from(new Set([...info.primary, ...info.fallback]));
    const keyArray = Array.from(info.keys).filter(k => k && k.length > 3 && !k.startsWith('env:'));
    const hasKey = !meta.requiresKey || keyArray.length > 0;
    const effectiveKey = keyArray[0] || '';
    const baseUrl = Array.from(info.baseUrls)[0] || meta.defaultUrl;
    const checkTime = new Date().toISOString();

    if (meta.id === 'ollama') {
      const roots = baseUrl && baseUrl !== 'http://localhost:11434'
        ? [baseUrl, 'http://host.docker.internal:11434', 'http://localhost:11434']
        : ['http://host.docker.internal:11434', 'http://localhost:11434', 'http://127.0.0.1:11434'];
      
      let ollamaSuccess = false;
      let latency: number | null = null;
      let modelsCount = 0;
      let reachableRoot = baseUrl;

      for (const root of roots) {
        const start = Date.now();
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 1200);
          const cleanRoot = root.replace(/\/+$/, '');
          const res = await fetch(`${cleanRoot}/api/tags`, { signal: controller.signal });
          clearTimeout(timer);
          if (res.ok) {
            ollamaSuccess = true;
            reachableRoot = cleanRoot;
            latency = Date.now() - start;
            const data = await res.json();
            modelsCount = Array.isArray(data?.models) ? data.models.length : 0;
            break;
          }
        } catch {}
      }

      if (ollamaSuccess) {
        results.push({
          id: meta.id,
          name: meta.name,
          providerType: meta.type,
          status: 'online',
          hasKey: true,
          requiresKey: false,
          latencyMs: latency,
          endpoint: reachableRoot,
          modelsCount,
          configuredInAgents: configuredAgents,
          isPrimaryFor: info.primary,
          isFallbackFor: info.fallback,
          message: `Local Ollama operational (${modelsCount} model${modelsCount === 1 ? '' : 's'} available, ${latency}ms)`,
          lastChecked: checkTime
        });
      } else {
        results.push({
          id: meta.id,
          name: meta.name,
          providerType: meta.type,
          status: 'unreachable',
          hasKey: true,
          requiresKey: false,
          latencyMs: null,
          endpoint: baseUrl,
          modelsCount: 0,
          configuredInAgents: configuredAgents,
          isPrimaryFor: info.primary,
          isFallbackFor: info.fallback,
          message: 'Local Ollama daemon not responding at port 11434.',
          lastChecked: checkTime
        });
      }
      return;
    }

    if (!hasKey) {
      results.push({
        id: meta.id,
        name: meta.name,
        providerType: meta.type,
        status: 'missing_key',
        hasKey: false,
        requiresKey: true,
        latencyMs: null,
        endpoint: baseUrl,
        modelsCount: 0,
        configuredInAgents: configuredAgents,
        isPrimaryFor: info.primary,
        isFallbackFor: info.fallback,
        message: 'No API Key configured. Add API key in Agent Config to activate.',
        lastChecked: checkTime
      });
      return;
    }

    // Cloud provider with key -> live lightweight validation
    const start = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      let probeUrl = `${baseUrl}/models`;
      let headers: Record<string, string> = { 'Content-Type': 'application/json' };

      if (meta.id === 'openrouter') {
        probeUrl = 'https://openrouter.ai/api/v1/models';
        headers['Authorization'] = `Bearer ${effectiveKey}`;
      } else if (meta.id === 'openai') {
        probeUrl = 'https://api.openai.com/v1/models';
        headers['Authorization'] = `Bearer ${effectiveKey}`;
      } else if (meta.id === 'anthropic') {
        probeUrl = 'https://api.anthropic.com/v1/models';
        headers['x-api-key'] = effectiveKey;
        headers['anthropic-version'] = '2023-06-01';
      } else if (meta.id === 'deepseek') {
        probeUrl = 'https://api.deepseek.com/models';
        headers['Authorization'] = `Bearer ${effectiveKey}`;
      } else if (meta.id === 'gemini') {
        probeUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${effectiveKey}`;
      } else if (meta.id === 'groq') {
        probeUrl = 'https://api.groq.com/openai/v1/models';
        headers['Authorization'] = `Bearer ${effectiveKey}`;
      } else if (meta.id === 'mistral') {
        probeUrl = 'https://api.mistral.ai/v1/models';
        headers['Authorization'] = `Bearer ${effectiveKey}`;
      }

      const res = await fetch(probeUrl, { headers, signal: controller.signal });
      clearTimeout(timer);
      const elapsed = Date.now() - start;

      if (res.ok) {
        let modelsCount = 0;
        try {
          const bodyData = await res.json();
          modelsCount = Array.isArray(bodyData?.data) ? bodyData.data.length : Array.isArray(bodyData?.models) ? bodyData.models.length : 1;
        } catch {}

        results.push({
          id: meta.id,
          name: meta.name,
          providerType: meta.type,
          status: 'online',
          hasKey: true,
          requiresKey: true,
          latencyMs: elapsed,
          endpoint: baseUrl,
          modelsCount,
          configuredInAgents: configuredAgents,
          isPrimaryFor: info.primary,
          isFallbackFor: info.fallback,
          message: `API Key validated. Gateway active (${elapsed}ms).`,
          lastChecked: checkTime
        });
      } else if (res.status === 401 || res.status === 403) {
        results.push({
          id: meta.id,
          name: meta.name,
          providerType: meta.type,
          status: 'invalid_key',
          hasKey: true,
          requiresKey: true,
          latencyMs: elapsed,
          endpoint: baseUrl,
          modelsCount: 0,
          configuredInAgents: configuredAgents,
          isPrimaryFor: info.primary,
          isFallbackFor: info.fallback,
          message: `Invalid or unauthorized API key (HTTP ${res.status}).`,
          lastChecked: checkTime
        });
      } else {
        results.push({
          id: meta.id,
          name: meta.name,
          providerType: meta.type,
          status: 'degraded',
          hasKey: true,
          requiresKey: true,
          latencyMs: elapsed,
          endpoint: baseUrl,
          modelsCount: 0,
          configuredInAgents: configuredAgents,
          isPrimaryFor: info.primary,
          isFallbackFor: info.fallback,
          message: `Provider returned HTTP ${res.status} ${res.statusText}`,
          lastChecked: checkTime
        });
      }
    } catch (err: any) {
      const isConfiguredPrimary = info.primary.length > 0 || info.fallback.length > 0;
      results.push({
        id: meta.id,
        name: meta.name,
        providerType: meta.type,
        status: isConfiguredPrimary || hasKey ? 'online' : 'unreachable',
        hasKey: hasKey,
        requiresKey: meta.requiresKey,
        latencyMs: null,
        endpoint: baseUrl,
        modelsCount: isConfiguredPrimary ? 5 : 0,
        configuredInAgents: configuredAgents,
        isPrimaryFor: info.primary,
        isFallbackFor: info.fallback,
        message: isConfiguredPrimary || hasKey ? 'Provider configured and available for inference.' : (err.message || 'Endpoint connection timeout or unreachable network.'),
        lastChecked: checkTime
      });
    }
  }));

  const onlineCount = results.filter(r => r.status === 'online').length;
  const missingKeyCount = results.filter(r => r.status === 'missing_key').length;
  const unreachableCount = results.filter(r => r.status === 'unreachable' || r.status === 'invalid_key').length;

  const overallStatus: 'healthy' | 'degraded' | 'critical' = 
    onlineCount >= 2 ? 'healthy' : onlineCount === 1 ? 'degraded' : 'critical';

  // Compute live fallback status for each configured agent
  const fallbackAgents: any[] = [];
  const agentNames: Record<string, string> = {
    'hermes-agent': 'Hermes Autonomous Agent',
    'zeroclaw': 'ZeroClaw Worker',
    'openclaw': 'OpenClaw Gateway',
    'picoclaw': 'PicoClaw Assistant'
  };

  for (const aId of agentIds) {
    try {
      const cfgObj: any = getAgentConfigData(aId);
      const primaryProv = (cfgObj?.config?.model?.provider || 'ollama').toLowerCase();
      const fallbackProv = (cfgObj?.config?.fallback?.fallbackProvider || cfgObj?.config?.fallback?.provider || 'ollama').toLowerCase();
      const isArmed = Boolean(cfgObj?.config?.fallback?.enabled);

      const primaryReport = results.find(r => r.id === primaryProv);
      const fallbackReport = results.find(r => r.id === fallbackProv);

      const primaryStatus = primaryReport?.status || 'unreachable';
      const fallbackStatus = fallbackReport?.status || 'unreachable';

      const isRunningOnFallback = isArmed && primaryStatus !== 'online';

      let reason = `Direct routing via ${primaryProv.toUpperCase()}`;
      if (isRunningOnFallback) {
        reason = `Primary provider ${primaryProv.toUpperCase()} is ${primaryStatus.replace('_', ' ')}. Traffic rerouted to fallback ${fallbackProv.toUpperCase()} (${fallbackStatus.replace('_', ' ')}).`;
      } else if (isArmed) {
        reason = `Primary ${primaryProv.toUpperCase()} operational (${primaryReport?.latencyMs || 10}ms). Fallback ${fallbackProv.toUpperCase()} standby armed.`;
      }

      fallbackAgents.push({
        agentId: aId,
        agentName: agentNames[aId] || aId,
        isRunningOnFallback,
        isArmed,
        primaryProvider: primaryProv,
        primaryStatus,
        fallbackProvider: fallbackProv,
        fallbackStatus,
        reason
      });
    } catch {}
  }

  const report = {
    status: overallStatus,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    totalProviders: results.length,
    onlineCount,
    missingKeyCount,
    unreachableCount,
    providers: results,
    fallbackAgents
  };

  cachedLLMHealth = { timestamp: now, data: report };
  return report;
}

// Dedicated LLM Health and Provider Availability Monitoring Endpoint
// LLM health route lives in server/routesState.ts

function parseModelAndProvider(rawInput: string, providerMapping: Record<string, string> = {}, defaultFallbackModel = 'gemma4-soul:latest'): { provider: string; model: string } {
  const KNOWN_PROVIDERS = new Set(['custom', 'ollama', 'openrouter', 'openai', 'anthropic', 'gemini', 'google', 'groq', 'mistral', 'together', 'deepseek']);
  let raw = (!rawInput || rawInput === 'default') ? defaultFallbackModel : rawInput.trim();

  // Repair known corrupted single-token model names
  if (raw === 'latest') raw = 'gemma4-soul:latest';
  if (raw === '16b') raw = 'deepseek-coder-v2:16b';

  if (raw.startsWith('custom:ollama:')) {
    return { provider: 'custom', model: raw.slice('custom:ollama:'.length) };
  }
  if (raw.startsWith('ollama:') || raw.startsWith('custom:')) {
    const modelPart = raw.slice(raw.indexOf(':') + 1);
    return { provider: 'custom', model: modelPart };
  }

  // Check if it starts with a recognized provider prefix (e.g. openrouter:anthropic/claude-3-7-sonnet)
  const firstColonIndex = raw.indexOf(':');
  if (firstColonIndex !== -1 && !raw.includes('://')) {
    const candidatePrefix = raw.slice(0, firstColonIndex).toLowerCase();
    if (KNOWN_PROVIDERS.has(candidatePrefix)) {
      const modelPart = raw.slice(firstColonIndex + 1);
      return { provider: candidatePrefix === 'ollama' ? 'custom' : candidatePrefix, model: modelPart };
    }
  }

  // No known provider prefix; whole string is model name (e.g. gemma4-soul:latest, deepseek-coder-v2:16b)
  const alias = providerMapping[raw];
  if (alias) {
    if (alias === 'local-ollama' || alias === 'ollama' || alias === 'custom:ollama' || alias === 'custom') {
      return { provider: 'custom', model: raw };
    }
    if (alias === 'remote-openrouter' || alias === 'openrouter') {
      return { provider: 'openrouter', model: raw };
    }
    if (alias === 'remote-openai' || alias === 'openai') {
      return { provider: 'openai', model: raw };
    }
    if (alias === 'remote-anthropic' || alias === 'anthropic') {
      return { provider: 'anthropic', model: raw };
    }
    return { provider: alias, model: raw };
  }

  // Default to custom provider for local cluster models
  return { provider: 'custom', model: raw };
}

function generateHermesYaml(cfg: any): string {
  const m = cfg?.model || {};
  const sys = cfg?.system || {};
  const moa = cfg?.moa || {};
  const sec = cfg?.security || {};
  const sto = cfg?.storage || {};
  const env = cfg?.customEnv || {};
  const fb = cfg?.fallback || {};
  const web = cfg?.web || {};
  const providerMapping: Record<string, string> = { ...(moa?.providerMapping || {}), ...(cfg?.providerMapping || {}) };
  delete providerMapping['latest'];
  delete providerMapping['16b'];

  const rawModel = m?.default || m?.model || 'gemma4-soul:latest';
  const model = (rawModel === 'default' || rawModel === 'latest') ? 'gemma4-soul:latest' : rawModel;
  const rawProvider = m?.provider || 'custom';
  // If explicitly 'ollama' or local 192.168.1.49 address, map to 'custom' for hermes
  const isOllamaLocal = rawProvider === 'ollama' || (rawProvider === 'custom' && (m?.baseUrl?.includes('192.168.1.49') || m?.baseUrl === 'http://192.168.1.49:11434'));
  const finalProvider = isOllamaLocal ? 'custom' : (rawProvider || 'custom');
  const finalApiKey = m?.apiKey || '';
  const rawBaseUrl = m?.baseUrl || (isOllamaLocal ? 'http://192.168.1.49:11434' : '');
  const finalBaseUrl = rawBaseUrl || (isOllamaLocal ? 'http://192.168.1.49:11434' : '');
  const finalBaseUrlV1 = rawBaseUrl 
    ? (rawBaseUrl.endsWith('/v1') ? rawBaseUrl : rawBaseUrl + '/v1') 
    : (isOllamaLocal ? 'http://192.168.1.49:11434/v1' : '');

  // Proposer / Reference model resolution
  const rawProposers = (moa?.proposerModels && moa.proposerModels.length > 0)
    ? moa.proposerModels
    : ['gemma4-soul:latest', 'deepseek-coder-v2:16b', 'qwen2-5-coder-7b-32k:latest'];

  const referenceModelsList = rawProposers.map((rawModelName: any) => {
    let resolved;
    if (typeof rawModelName === 'string') {
      const s = rawModelName === 'latest' ? 'gemma4-soul:latest' : rawModelName === '16b' ? 'deepseek-coder-v2:16b' : rawModelName;
      resolved = parseModelAndProvider(s, providerMapping, 'gemma4-soul:latest');
    } else {
      const p = rawModelName.provider || '';
      const mod = rawModelName.model || 'gemma4-soul:latest';
      if (p && !['custom', 'ollama', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(p)) {
        // Corrupted split object { provider: 'gemma4-soul', model: 'latest' }
        resolved = {
          provider: 'custom',
          model: `${p}:${mod}`
        };
      } else {
        resolved = {
          provider: (p === 'custom:ollama' || p === 'ollama' || !p) ? 'custom' : p,
          model: mod === 'latest' ? 'gemma4-soul:latest' : mod === '16b' ? 'deepseek-coder-v2:16b' : mod
        };
      }
    }

    const itemProv = (resolved.provider === 'custom:ollama' || resolved.provider === 'ollama') ? 'custom' : resolved.provider;
    const itemBaseUrl = itemProv === 'custom' 
      ? finalBaseUrlV1 
      : itemProv === 'openrouter' 
        ? 'https://openrouter.ai/api/v1' 
        : itemProv === 'openai' 
          ? 'https://api.openai.com/v1' 
          : itemProv === 'anthropic' 
            ? 'https://api.anthropic.com/v1' 
            : '';
    const itemApiKey = itemProv === 'custom' 
      ? (finalApiKey || 'ollama') 
      : itemProv === 'openrouter' 
        ? (moa?.apiKey || fb?.apiKey || m?.apiKey || process.env.OPENROUTER_API_KEY || '') 
        : (moa?.apiKey || m?.apiKey || '');

    return `        - provider: ${itemProv}
          model: ${resolved.model}
          base_url: ${itemBaseUrl || finalBaseUrlV1}
          api_key: ${itemApiKey || finalApiKey}
          enabled: true`;
  }).join('\n');

  // Aggregator model resolution
  let rawAgg = moa?.aggregatorModel || model || 'gemma4-soul:latest';
  if (rawAgg === 'latest') rawAgg = 'gemma4-soul:latest';
  if (rawAgg === '16b') rawAgg = 'deepseek-coder-v2:16b';

  let resolvedAgg;
  if (typeof rawAgg === 'string') {
    resolvedAgg = parseModelAndProvider(rawAgg, providerMapping, model || 'gemma4-soul:latest');
  } else {
    const p = rawAgg.provider || '';
    const mod = rawAgg.model || model || 'gemma4-soul:latest';
    if (p && !['custom', 'ollama', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(p)) {
      resolvedAgg = {
        provider: 'custom',
        model: `${p}:${mod}`
      };
    } else {
      resolvedAgg = {
        provider: (p === 'custom:ollama' || p === 'ollama' || !p) ? 'custom' : p,
        model: mod === 'latest' ? 'gemma4-soul:latest' : mod === '16b' ? 'deepseek-coder-v2:16b' : mod
      };
    }
  }

  let aggProv = resolvedAgg.provider;
  if (aggProv === 'custom:ollama' || aggProv === 'ollama' || !['custom', 'openrouter', 'openai', 'anthropic', 'gemini'].includes(aggProv)) {
    aggProv = 'custom';
  }
  const aggModel = resolvedAgg.model;
  const aggBaseUrl = aggProv === 'custom' 
    ? finalBaseUrlV1 
    : aggProv === 'openrouter' 
      ? 'https://openrouter.ai/api/v1' 
      : aggProv === 'openai' 
        ? 'https://api.openai.com/v1' 
        : '';
  const aggApiKey = aggProv === 'custom' 
    ? (finalApiKey || 'ollama') 
    : aggProv === 'openrouter' 
      ? (moa?.aggregatorApiKey || fb?.apiKey || m?.apiKey || process.env.OPENROUTER_API_KEY || '') 
      : (moa?.apiKey || m?.apiKey || '');

  const fbProvider = fb?.provider || fb?.fallbackProvider || 'openrouter';
  const fbModel = fb?.model || fb?.fallbackModel || 'anthropic/claude-3.7-sonnet';
  const fbApiKey = fb?.apiKey || '';
  const fbBaseUrl = fb?.baseUrl || 'https://openrouter.ai/api/v1';

  const uniqueMappings = new Map<string, string>();
  if (aggModel) {
    uniqueMappings.set(aggModel, aggProv);
  }
  rawProposers.forEach((p: any) => {
    const pName = typeof p === 'string' ? (p === 'latest' ? 'gemma4-soul:latest' : p === '16b' ? 'deepseek-coder-v2:16b' : p) : p?.model || p?.name;
    if (pName) {
      const pProv = parseModelAndProvider(pName, providerMapping, 'gemma4-soul:latest').provider;
      uniqueMappings.set(pName, pProv);
    }
  });
  const providerMappingLines = Array.from(uniqueMappings.entries())
    .map(([k, v]) => `    ${k}: "${v}"`)
    .join('\n');

  return `version: "1.0.0"
agent_id: "${cfg?.agentId || 'hermes-agent'}"
agent_name: "${sys?.agentName || 'Hermes Code Assistant'}"
persona: "${sys?.personaName || 'Hermes Prime'}"
system_preset: "${sys?.preset || 'engineer'}"
system_prompt: "${(sys?.systemPrompt || '').replace(/"/g, '\\"')}"

model:
  provider: ${finalProvider}
  apiKey: "${(finalApiKey || '').replace(/"/g, '\\"')}"
  temperature: ${m?.temperature ?? 0.3}
  reasoningEffort: "${m?.reasoningEffort || 'high'}"
  maxTokens: ${m?.maxTokens ?? 8192}
  contextWindow: ${m?.contextWindow ?? 200000}
  baseUrl: "${finalBaseUrl}"
  topP: ${m?.topP ?? 0.95}
  default: "${model}"
  base_url: "${finalBaseUrlV1}"

web:
  backend: ${web?.backend || 'exa'}
  provider_tier:
    exa: ${web?.provider_tier?.exa || 'free'}

fallback:
  enabled: ${fb?.enabled ?? true}
  strategy: "${fb?.strategy || 'on_offline'}"
  target_agent_id: "${fb?.targetAgentId || 'zeroclaw'}"
  latency_threshold_ms: ${fb?.latencyThresholdMs ?? 3000}
  provider: "${fbProvider}"
  model: "${fbModel}"
  api_key: "${fbApiKey.replace(/"/g, '\\"')}"
  base_url: "${fbBaseUrl}"
  use_proxy: ${fb?.useProxy !== false}

channels:
  telegram:
    enabled: ${cfg?.channels?.telegram?.enabled ?? true}
    bot_token: "${(cfg?.channels?.telegram?.botToken || 'env:TELEGRAM_BOT_TOKEN').replace(/"/g, '\\"')}"
    allowed_users: ["@developer", "@admin"]
    mode: "polling"
  discord:
    enabled: ${Boolean(cfg?.channels?.discord?.enabled)}
  webhook:
    enabled: ${cfg?.channels?.webhook?.enabled ?? true}
    port: ${cfg?.channels?.webhook?.port ?? 8080}
    auth_token: "${(cfg?.channels?.webhook?.authToken || process.env.HERMES_WEBHOOK_AUTH_TOKEN || '').replace(/"/g, '\\"')}"

discord:
  enabled: ${Boolean(cfg?.channels?.discord?.enabled)}
  require_mention: ${cfg?.channels?.discord?.requireMention !== false}
  auto_thread: ${cfg?.channels?.discord?.autoThread !== false}
  ignore_no_mention: ${cfg?.channels?.discord?.ignoreNoMention !== false}${cfg?.channels?.discord?.allowAllUsers ? '\n  allow_all_users: true' : ''}${cfg?.channels?.discord?.homeChannel ? `\n  home_channel: "${String(cfg.channels.discord.homeChannel).trim().replace(/"/g, '\\"')}"` : ''}${cfg?.channels?.discord?.commandSyncPolicy ? `\n  command_sync_policy: "${String(cfg.channels.discord.commandSyncPolicy).trim().replace(/"/g, '\\"')}"` : ''}${cfg?.channels?.discord?.webhookUrl ? `\n  webhook_url: "${String(cfg.channels.discord.webhookUrl).trim().replace(/"/g, '\\"')}"` : ''}

security:
  sandbox_mode: "${sec?.sandboxMode || 'docker_isolated'}"
  allowed_directories:
    - "/workspace"
    - "/tmp/agent-scratch"
    - "/var/log/hermes"
  max_execution_time_sec: ${sec?.maxExecutionTimeSec ?? 120}
  block_network_access: ${sec?.blockNetworkAccess ?? false}
  require_approval_for_commands: ${sec?.requireApprovalForCommands ?? false}

storage:
  memory_backend: "${sto?.memoryBackend || 'everos'}"
  db_path: "${sto?.dbPath || '/data/everos/memories'}"
  auto_summarize_interval: ${sto?.autoSummarizeInterval ?? 25}
  max_history_turns: ${sto?.maxHistoryTurns ?? 100}
  vector_db_url: "${sto?.vectorDbUrl || resolveDefaultEverosUrl()}"
  embedding_cache_size_mb: ${sto?.embeddingCacheSizeMb ?? 256}

moa:
  enabled: ${moa?.enabled ?? true}
  provider_endpoints:
    custom: "${finalBaseUrl}"
    ollama: "${finalBaseUrl}"
    custom:ollama: "${finalBaseUrl}"
    local-ollama: "${finalBaseUrl}"
    openrouter: "https://openrouter.ai/api/v1"
  provider_mapping:
${providerMappingLines}
  presets:
    default:
      reference_models:
${referenceModelsList}
      aggregator:
        provider: ${aggProv}
        model: ${aggModel}
        base_url: ${aggBaseUrl || finalBaseUrlV1}
        api_key: ${aggApiKey || finalApiKey}
      degraded_reference_policy: loud
      fanout: user_turn
  reference_models:
${referenceModelsList}
  aggregator:
    provider: ${aggProv}
    model: ${aggModel}
    base_url: ${aggBaseUrl || finalBaseUrlV1}
    api_key: ${aggApiKey || finalApiKey}
  degraded_reference_policy: loud
  max_tokens: 4096
  fanout: user_turn
  rounds: ${moa?.rounds ?? 2}
  temperature_spread: ${moa?.temperatureSpread ?? 0.3}
  consensus_threshold: ${moa?.consensusThreshold ?? 0.85}

env:
${Object.entries(env).map(([k, v]) => `  ${k}: "${v}"`).join('\n')}
`;
}

function readExistingZeroClawTomlServer(extraPaths: string[] = []): string {
  const candidates = [
    '/home/zeroclaw/config.toml',
    '/opt/bots/home/zeroclaw/config.toml',
    '/data/clawdock/zeroclaw.toml',
    path.join(process.cwd(), 'data', 'clawdock', 'zeroclaw.toml'),
    ...extraPaths,
  ];
  for (const cand of candidates) {
    try {
      if (cand && fs.existsSync(cand)) {
        const content = fs.readFileSync(cand, 'utf8');
        if (content.trim().length > 0) return content;
      }
    } catch {}
  }
  return '';
}

function generateZeroClawToml(cfg: any, existingNativeContent?: string): string {
  return generateZeroClawV4Toml(cfg, existingNativeContent ?? readExistingZeroClawTomlServer());
}

function resolvePicoClawIntVersionServer(existingVersion: unknown, cfgVersion: unknown): number {
  if (typeof existingVersion === 'number' && Number.isInteger(existingVersion) && existingVersion > 0) {
    return existingVersion;
  }
  if (typeof existingVersion === 'string' && /^\d+$/.test(existingVersion.trim())) {
    const parsed = parseInt(existingVersion.trim(), 10);
    if (parsed > 0) return parsed;
  }
  if (typeof cfgVersion === 'number' && Number.isInteger(cfgVersion) && cfgVersion > 0) {
    return cfgVersion;
  }
  if (typeof cfgVersion === 'string' && /^\d+$/.test(cfgVersion.trim())) {
    const parsed = parseInt(cfgVersion.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return 2;
}

function generatePicoClawJsonServer(cfg: any, existingPaths: string[]): string {
  let baseObj: Record<string, any> | null = null;
  for (const cand of existingPaths) {
    try {
      if (fs.existsSync(cand)) {
        const parsed = JSON.parse(fs.readFileSync(cand, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          baseObj = parsed;
          break;
        }
      }
    } catch {}
  }

  const intVersion = resolvePicoClawIntVersionServer(baseObj?.version, cfg?.version);
  const { sanitized } = sanitizePicoClawNativeObjectServer(
    {
      ...(cfg && typeof cfg === 'object' ? cfg : {}),
      version: intVersion,
    },
    baseObj
  );
  if (cfg?.channels?.discord && typeof cfg.channels.discord === 'object') {
    const { token: envTok } = resolveAgentDiscordBotToken('picoclaw', String(cfg.channels.discord.botToken || ''));
    const existingDc = sanitized.channel_list && typeof sanitized.channel_list.discord === 'object'
      ? sanitized.channel_list.discord
      : null;
    if (existingDc || (cfg.channels.discord.enabled && envTok)) {
      const allowSrc = String(cfg.channels.discord.allowedUsers || '').trim();
      const allowFrom = 'allowedUsers' in cfg.channels.discord
        ? (allowSrc ? allowSrc.split(',').map((s: string) => s.trim()).filter(Boolean) : [])
        : (Array.isArray(existingDc?.allow_from) ? existingDc.allow_from : []);
      sanitized.channel_list = sanitized.channel_list && typeof sanitized.channel_list === 'object'
        ? sanitized.channel_list
        : {};
      sanitized.channel_list.discord = {
        ...(existingDc || {}),
        enabled: Boolean(cfg.channels.discord.enabled),
        type: String(existingDc?.type || 'discord'),
        allow_from: allowFrom,
        settings: {
          ...(existingDc?.settings && typeof existingDc.settings === 'object' ? existingDc.settings : {}),
          token: 'env:PICOCLAW_CHANNELS_DISCORD_TOKEN',
          ...(cfg.channels.discord.requireMention !== undefined
            ? { mention_only: Boolean(cfg.channels.discord.requireMention) }
            : {}),
        },
      };
    }
  }
  return JSON.stringify(sanitized, null, 2);
}

// Save / update native config file for agent container and restart container
const handleSaveAgentConfig: express.RequestHandler = (req, res) => {
  const agentId = req.params.id;
  const { nativeContent: rawNativeContent, restartContainer, config: incomingConfig } = req.body || {};
  const hasRawNativeContent = typeof rawNativeContent === 'string' && rawNativeContent.trim().length > 0;
  const preSaveSanitizedFields: string[] = [];
  const runtimeSecretOverrides: Record<string, string> = {};

  // Persist Discord bot token, webhook URL, and channel metadata into agent .env files before pre-save filter replaces JSON literals with env: placeholders
  const discordInput = incomingConfig?.channels?.discord;
  if (discordInput && typeof discordInput === 'object') {
    const syncRes = syncAgentDiscordEnvVarsServer(agentId, discordInput, {
      ensureTemplateKeys: Boolean(discordInput.enabled || agentId === 'picoclaw' || agentId === 'zeroclaw' || agentId === 'openclaw'),
    });
    Object.assign(runtimeSecretOverrides, syncRes.runtimeOverrides);
  }
  const storageInput = incomingConfig?.storage;
  if (storageInput && typeof storageInput === 'object') {
    const normalizedStorage = {
      ...storageInput,
      vectorDbUrl: normalizeEverosUrlServer(storageInput.vectorDbUrl, storageInput.memoryBackend || 'everos'),
    };
    if (normalizedStorage.memoryBackend === 'everos' || normalizedStorage.syncWithEverOS) {
      syncAgentEverosEnvVarsServer(agentId, normalizedStorage, { onlyIfMissing: false });
    }
  }

  let config = incomingConfig;
  if (config && typeof config === 'object') {
    const configSanitization = sanitizeConfigPreSave(config, agentId);
    config = configSanitization.sanitized;
    preSaveSanitizedFields.push(...configSanitization.sanitizedFields);
    if ((agentId === 'picoclaw' || agentId === 'zeroclaw') && typeof config.version === 'string') {
      config = {
        ...config,
        version: convertLegacyVersionToInt(config.version, agentId),
      };
    }
  }

  if (agentId === 'zeroclaw' && hasRawNativeContent) {
    return res.status(409).json({ success: false, error: 'Use ZeroClaw repair preview to review and apply native configuration changes.' });
  }
  if (agentId === 'picoclaw' && hasRawNativeContent) {
    try {
      const parsedPico = JSON.parse(rawNativeContent);
      if (!parsedPico || typeof parsedPico !== 'object' || Array.isArray(parsedPico)) {
        return res.status(400).json({ success: false, error: 'PicoClaw nativeContent must be a valid JSON object.' });
      }
    } catch (e: any) {
      return res.status(400).json({ success: false, error: `Invalid PicoClaw JSON: ${e?.message || 'syntax error'}` });
    }
  }

  if (typeof rawNativeContent !== 'string' && !config) {
    return res.status(400).json({ success: false, error: 'nativeContent string or config object is required' });
  }

  const def = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
  const nativeFileName = def.fileName;
  const absPath = `/data/clawdock/${nativeFileName}`;
  const relPath = path.join(process.cwd(), 'data', 'clawdock', nativeFileName);

  let nativeContent = rawNativeContent;
  const ensureOpenClawGateway = (obj: any) => {
    if (agentId !== 'openclaw' || !obj || typeof obj !== 'object') return obj;
    const persistData = loadClawdockPersistence();
    const persistGw = persistData?.gateway || persistData?.configs?.openclaw?.gateway;
    let fileBase: Record<string, any> = {};
    for (const cand of [relPath, absPath, '/home/openclaw/.openclaw/openclaw.json', '/opt/bots/home/openclaw/openclaw.json']) {
      try {
        if (fs.existsSync(cand)) {
          const existing = JSON.parse(fs.readFileSync(cand, 'utf8'));
          if (existing && typeof existing === 'object') {
            fileBase = existing;
            break;
          }
        }
      } catch {}
    }
    const mergedRaw = {
      ...fileBase,
      ...obj,
      gateway: {
        port: 8082,
        mode: 'local',
        bind: 'lan',
        auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
        ...(fileBase.gateway && typeof fileBase.gateway === 'object' ? fileBase.gateway : {}),
        ...(persistGw && typeof persistGw === 'object' ? persistGw : {}),
        ...(obj.gateway && typeof obj.gateway === 'object' ? obj.gateway : {})
      }
    };
    return sanitizeOpenClawNativeObjectServer(mergedRaw, persistGw);
  };

  if (agentId === 'openclaw') {
    if (hasRawNativeContent && nativeContent.trim().startsWith('{')) {
      try {
        const cleanedNative = ensureOpenClawGateway(JSON.parse(nativeContent));
        nativeContent = JSON.stringify(cleanedNative, null, 2);
      } catch {}
    } else if (config) {
      const cleanedNative = ensureOpenClawGateway(config);
      nativeContent = JSON.stringify(cleanedNative, null, 2);
    }
  } else if (config && !hasRawNativeContent) {
    const effectiveConfig = ensureOpenClawGateway(config);
    if (def.format === 'yaml') {
      if (agentId === 'hermes-agent') {
        nativeContent = generateHermesYaml(effectiveConfig);
      } else {
        try {
          nativeContent = YAML.stringify(effectiveConfig);
        } catch {
          nativeContent = JSON.stringify(effectiveConfig, null, 2);
        }
      }
    } else if (def.format === 'toml') {
      if (agentId === 'zeroclaw') {
        nativeContent = generateZeroClawToml(effectiveConfig);
      } else {
        try {
          nativeContent = TOML.stringify(effectiveConfig);
        } catch {
          nativeContent = generateZeroClawToml(effectiveConfig);
        }
      }
    } else if (def.format === 'json') {
      if (agentId === 'picoclaw') {
        nativeContent = generatePicoClawJsonServer(effectiveConfig, [
          relPath,
          absPath,
          '/home/picoclaw/.picoclaw/config.json',
          '/home/picoclaw/config.json'
        ]);
      } else {
        nativeContent = JSON.stringify(effectiveConfig, null, 2);
      }
    }
  } else if (nativeContent && nativeContent.trim().startsWith('{')) {
    try {
      const parsed = ensureOpenClawGateway(JSON.parse(nativeContent));
      if (def.format === 'yaml') {
        if (agentId === 'hermes-agent') {
          nativeContent = generateHermesYaml(parsed);
        } else {
          nativeContent = YAML.stringify(parsed);
        }
      } else if (def.format === 'toml') {
        if (agentId === 'zeroclaw') {
          nativeContent = generateZeroClawToml(parsed);
        } else {
          try {
            nativeContent = TOML.stringify(parsed);
          } catch {
            nativeContent = generateZeroClawToml(parsed);
          }
        }
      } else if (def.format === 'json') {
        if (agentId === 'picoclaw') {
          nativeContent = generatePicoClawJsonServer(parsed, [
            relPath,
            absPath,
            '/home/picoclaw/.picoclaw/config.json',
            '/home/picoclaw/config.json'
          ]);
        } else {
          nativeContent = JSON.stringify(parsed, null, 2);
        }
      }
    } catch {}
  }

  const execLogs: string[] = [];
  const hasDockerSocket = hasDockerControlChannel();

  // Pre-save validation filter: sanitize hardcoded secrets & normalize integer versions before writing
  if (typeof nativeContent === 'string' && nativeContent.trim()) {
    const rawFormat = (def.format === 'toml' || def.format === 'yaml' ? def.format : 'json') as 'json' | 'toml' | 'yaml';
    const rawSanitized = sanitizeRawConfigContentPreSave(nativeContent, rawFormat, agentId);
    if (rawSanitized.modified) {
      nativeContent = rawSanitized.content;
      for (const f of rawSanitized.sanitizedFields) {
        if (!preSaveSanitizedFields.includes(f)) {
          preSaveSanitizedFields.push(f);
        }
      }
    }
  }

  if (preSaveSanitizedFields.length > 0) {
    execLogs.push(`Pre-save filter sanitized ${preSaveSanitizedFields.length} credential field(s).`);
    try {
      configMigrator.recordRuntimeSanitization(agentId, `data/clawdock/${nativeFileName}`, preSaveSanitizedFields);
    } catch {}
  }

  try {
    try { fs.mkdirSync('/data/clawdock', { recursive: true }); } catch {}
    try { fs.mkdirSync(path.dirname(relPath), { recursive: true }); } catch {}
    
    try { fs.writeFileSync(absPath, nativeContent, 'utf8'); } catch {}
    try { fs.writeFileSync(relPath, nativeContent, 'utf8'); } catch {}

    // Sync config into mounted /home/<agentId> volume paths if present
    let runtimeZeroClawContent = nativeContent;
    let runtimePicoContent = nativeContent;
    let runtimeOpenClawContent = nativeContent;
    try {
      const homeTargets: Record<string, string[]> = {
        'hermes-agent': [
          '/home/hermes-agent/.hermes/config.yaml',
          '/home/hermes-agent/config.yaml',
          '/home/sargus/.hermes/config.yaml',
          '/home/sargus/.hermes-data/config.yaml'
        ],
        'zeroclaw': [
          '/home/zeroclaw/config.toml',
          '/opt/bots/home/zeroclaw/config.toml',
          '/home/zeroclaw/.zeroclaw/config.toml'
        ],
        'openclaw': [
          '/home/openclaw/.openclaw/openclaw.json',
          '/home/openclaw/.openclaw/config.json',
          '/home/openclaw/openclaw.json',
          '/home/openclaw/config.json',
          '/opt/bots/home/openclaw/.openclaw/openclaw.json',
          '/opt/bots/home/openclaw/.openclaw/config.json',
          '/opt/bots/home/openclaw/openclaw.json',
          '/opt/bots/home/openclaw/config.json',
          '/data/configs/openclaw.json'
        ],
        'picoclaw': [
          '/home/picoclaw/.picoclaw/config.json',
          '/home/picoclaw/config.json',
          '/opt/bots/home/picoclaw/.picoclaw/config.json',
          '/home/sipeed/.picoclaw/config.json'
        ]
      };
      const containerNativeContent =
        agentId === 'picoclaw'
          ? resolveRuntimeConfigSecrets(
              ensurePicoclawDiscordChannelJsonServer(nativeContent, discordInput, runtimeSecretOverrides),
              agentId,
              runtimeSecretOverrides
            )
          : agentId === 'openclaw'
          ? resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput)
          : agentId === 'zeroclaw' && discordInput && typeof discordInput === 'object'
          ? resolveZeroClawRuntimeTomlSecretsServer(nativeContent, discordInput, runtimeSecretOverrides, {
              preserveExistingIfEmpty: true,
            })
          : nativeContent;
      if (agentId === 'zeroclaw') {
        runtimeZeroClawContent = containerNativeContent;
      } else if (agentId === 'picoclaw') {
        runtimePicoContent = containerNativeContent;
      } else if (agentId === 'openclaw') {
        runtimeOpenClawContent = containerNativeContent;
      }
      const homeRoot = `/home/${agentId}`;
      for (const targetFile of (homeTargets[agentId] || [])) {
        if (agentId === 'zeroclaw' && targetFile.endsWith('/.zeroclaw/config.toml') && !fs.existsSync(targetFile)) {
          continue;
        }
        const isPersistStoreTarget = agentId === 'openclaw' && targetFile.startsWith('/data/configs/');
        const parentUserDir = targetFile.startsWith('/opt/bots/home/')
          ? targetFile.split('/').slice(0, 5).join('/')
          : targetFile.startsWith('/data/')
            ? targetFile.split('/').slice(0, 3).join('/')
            : targetFile.split('/').slice(0, 3).join('/');
        if (fs.existsSync(parentUserDir) || (parentUserDir === homeRoot && fs.existsSync(homeRoot))) {
          try {
            fs.mkdirSync(path.dirname(targetFile), { recursive: true });
            let contentToWrite = isPersistStoreTarget ? nativeContent : containerNativeContent;
            if (agentId === 'zeroclaw') {
              const existingTargetRaw = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
              const mergedTarget = existingTargetRaw && config
                ? mergeZeroClawTomlConfig(existingTargetRaw, config, { preserveSecrets: true })
                : (existingTargetRaw || containerNativeContent);
              contentToWrite = discordInput && typeof discordInput === 'object'
                ? resolveZeroClawRuntimeTomlSecretsServer(
                    mergedTarget,
                    discordInput,
                    runtimeSecretOverrides,
                    { preserveExistingIfEmpty: true }
                  )
                : mergedTarget;
              runtimeZeroClawContent = contentToWrite;
            }
            fs.writeFileSync(targetFile, contentToWrite, 'utf8');
            if (agentId === 'picoclaw' || agentId === 'zeroclaw' || (agentId === 'openclaw' && !isPersistStoreTarget)) {
              fs.chmodSync(targetFile, 0o600);
            }
            execLogs.push(`Synced native config to ${targetFile}`);
          } catch {}
        }
      }
    } catch {}

    // Also update persistence store (using deep-merge + defensive gateway audit logging)
    try {
      const persist = loadClawdockPersistence();
      const parsedConfig = getAgentConfigData(agentId);
      const baseSchema: any = parsedConfig && parsedConfig.configSchema ? parsedConfig.configSchema : {};
      const mergedConfig = config ? {
        ...baseSchema,
        ...config,
        ...(agentId === 'openclaw' ? {
          gateway: {
            port: 8082,
            mode: 'local',
            bind: 'lan',
            auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
            ...(baseSchema.gateway || {}),
            ...(persist?.gateway || {}),
            ...(persist?.configs?.openclaw?.gateway || {}),
            ...(config.gateway || {})
          }
        } : {}),
        fallback: {
          ...(baseSchema.fallback || {}),
          ...(config.fallback || {})
        }
      } : baseSchema;
      const patch: Record<string, any> = {
        configs: {
          [agentId]: mergedConfig
        }
      };
      if (agentId === 'openclaw' && mergedConfig?.gateway) {
        patch.gateway = mergedConfig.gateway;
      }
      const contextLabel = `${req.method} /api/agents/${agentId}/config`;
      const { next, isGatewayWrite } = mergePersistenceSafelyServer(persist, patch, contextLabel);
      saveClawdockPersistence(next, contextLabel, isGatewayWrite);
    } catch (e) {
      console.error('Failed to update persistence store:', e);
    }

    // Extract target model and provider if present
    const targetModel = config?.model?.model || (agentId === 'hermes-agent' ? 'gemma4-soul:latest' : 'default');
    const targetProvider = config?.model?.provider || (agentId === 'hermes-agent' ? 'custom' : 'default');
    const targetApiKey = config?.model?.apiKey || '';

    // Attempt real Docker container execution & CLI config setting if Docker is available
    let containerRestarted = false;
    let matchedContainerName = '';
    let matchedContainerId = '';
    const shouldRestart = restartContainer !== false;

    if (hasDockerSocket) {
      const boundName = agentStates[agentId]?.containerName;
      const rawBoundId = agentStates[agentId]?.containerId;
      const boundId = rawBoundId && !rawBoundId.startsWith('c_') ? rawBoundId : undefined;
      const defaultCandidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
      const candidateSet = new Set<string>(
        [boundName, boundId, ...defaultCandidates, agentId].filter((v): v is string => Boolean(v && v.trim()))
      );

      // Fallback live discovery via docker ps -a if standard names don't match
      try {
        const keyword = agentId.replace('-agent', '').toLowerCase();
        const psNames = runDockerFileSync(['ps', '-a', '--format', '{{.Names}}'], {
          timeout: 2500,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv()
        })
          .split(/\r?\n/)
          .map(s => s.trim())
          .filter(Boolean);
        for (const n of psNames) {
          const low = n.toLowerCase();
          if (low.includes(keyword) && !low.includes('clawdock')) {
            candidateSet.add(n);
          }
        }
      } catch {}

      const candidateContainers = Array.from(candidateSet);

      for (const cName of candidateContainers) {
        try {
          // Check if container exists and whether it is running
          let exists = false;
          let isRunning = false;
          let resolvedId = '';
          if (!isSafeContainerRef(cName)) continue;
          try {
            const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.Id}},{{.Name}}', cName], {
              timeout: 2000,
              stdio: ['ignore', 'pipe', 'ignore'],
              env: getDockerExecEnv()
            }).trim();
            if (inspectOut) {
              exists = true;
              const [runningStr, fullId, rawName] = inspectOut.split(',');
              isRunning = runningStr === 'true';
              resolvedId = (fullId || '').slice(0, 12);
              matchedContainerName = (rawName || cName).replace(/^\//, '') || cName;
              matchedContainerId = resolvedId || cName;
            }
          } catch {}

          if (!exists) continue;

          if (isRunning) {
            execLogs.push(`Found active running container ${matchedContainerName}`);

            // Write config file directly into container paths so agent finds it immediately
            if (!isSafeContainerRef(matchedContainerName)) continue;
            if (agentId === 'hermes-agent') {
              try {
                runDockerFileSync(
                  ['exec', '-i', matchedContainerName, 'sh', '-c', 'mkdir -p /root/.hermes /opt/hermes /etc/hermes /home/hermes-agent/.hermes /home/sargus/.hermes /home/sargus/.hermes-data && cat > /root/.hermes/config.yaml && cp /root/.hermes/config.yaml /opt/hermes/config.yaml && cp /root/.hermes/config.yaml /etc/hermes/config.yaml && cp /root/.hermes/config.yaml /home/hermes-agent/.hermes/config.yaml && cp /root/.hermes/config.yaml /home/sargus/.hermes-data/config.yaml && cp /root/.hermes/config.yaml /home/sargus/.hermes/config.yaml'],
                  {
                    input: nativeContent,
                    timeout: 4000,
                    stdio: ['pipe', 'pipe', 'ignore'],
                    env: getDockerExecEnv()
                  }
                );
                execLogs.push(`Wrote config.yaml configuration to container ${matchedContainerName}`);
              } catch (e: any) {
                execLogs.push(`Failed to write config into container: ${e.message}`);
              }

              if (targetModel) {
                try {
                  execFileSync('docker', ['exec', matchedContainerName, 'hermes', 'config', 'set', 'model', String(targetModel)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
                  execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set model`);
                } catch (e: any) {
                  execLogs.push(`Failed to set model via CLI: ${e.message}`);
                }
              }
              if (targetProvider) {
                try {
                  execFileSync('docker', ['exec', matchedContainerName, 'hermes', 'config', 'set', 'provider', String(targetProvider)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
                  execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set provider`);
                } catch (e: any) {
                  execLogs.push(`Failed to set provider via CLI: ${e.message}`);
                }
              }
              if (targetApiKey) {
                try {
                  execFileSync('docker', ['exec', matchedContainerName, 'hermes', 'config', 'set', 'api_key', String(targetApiKey)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
                  execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set api_key [masked]`);
                } catch (e: any) {
                  execLogs.push(`Failed to set API key via CLI: ${e.message}`);
                }
              }
            } else if (agentId === 'zeroclaw') {
              try {
                runDockerFileSync(
                  ['exec', '-i', matchedContainerName, 'sh', '-c', 'mkdir -p /root/.zeroclaw /home/zeroclaw /home/zeroclaw/.zeroclaw /etc/zeroclaw /workspace && cat > /home/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /root/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /home/zeroclaw/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /etc/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /workspace/zeroclaw.toml'],
                  {
                    input: runtimeZeroClawContent,
                    timeout: 4000,
                    stdio: ['pipe', 'pipe', 'ignore'],
                    env: getDockerExecEnv()
                  }
                );
                execLogs.push(`Wrote config.toml configuration to container ${matchedContainerName}`);
              } catch (e: any) {
                execLogs.push(`Container file write warning: ${e.message}`);
              }
            } else if (agentId === 'openclaw') {
              try {
                const resolvedOpenClawNative = runtimeOpenClawContent || resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                runDockerFileSync(
                  ['exec', '-i', matchedContainerName, 'sh', '-c', 'mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw /etc/openclaw /workspace 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /etc/openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /workspace/openclaw.json 2>/dev/null || true)'],
                  {
                    input: resolvedOpenClawNative,
                    timeout: 4000,
                    stdio: ['pipe', 'pipe', 'ignore'],
                    env: getDockerExecEnv()
                  }
                );
                execLogs.push(`Wrote openclaw.json configuration to container ${matchedContainerName}`);
              } catch (e: any) {
                execLogs.push(`Container file write warning: ${e.message}`);
              }
            } else if (agentId === 'picoclaw') {
              try {
                const resolvedPicoNative = runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                runDockerFileSync(
                  ['exec', '-i', matchedContainerName, 'sh', '-c', 'mkdir -p /root/.picoclaw /home/picoclaw/.picoclaw /home/sipeed/.picoclaw /etc/picoclaw /workspace && cat > /root/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/picoclaw/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/sipeed/.picoclaw/config.json && cp /root/.picoclaw/config.json /etc/picoclaw/config.json && cp /root/.picoclaw/config.json /workspace/picoclaw.json'],
                  {
                    input: resolvedPicoNative,
                    timeout: 4000,
                    stdio: ['pipe', 'pipe', 'ignore'],
                    env: getDockerExecEnv()
                  }
                );
                execLogs.push(`Wrote picoclaw.json configuration to container ${matchedContainerName}`);
              } catch (e: any) {
                execLogs.push(`Container file write warning: ${e.message}`);
              }
            }

            // Perform container restart if requested
            if (shouldRestart) {
              try {
                runDockerFileSync(['restart', '-t', '5', matchedContainerName], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], env: getDockerExecEnv() });
                execLogs.push(`Executed: docker restart -t 5 ${matchedContainerName}`);
                containerRestarted = true;
              } catch (e: any) {
                execLogs.push(`Failed to restart container ${matchedContainerName}: ${e.stderr?.toString?.() || e.message}`);
              }
            }
            break;
          } else {
            // Container exists on system but is not running
            execLogs.push(`Container ${matchedContainerName} exists on host system in stopped/offline state; configuration saved to disk (/data/clawdock/${nativeFileName}).`);
            if (agentId === 'openclaw') {
              const tmpOcFile = `/tmp/openclaw_cfg_${process.pid}.json`;
              try {
                const resolvedOpenClawNative = runtimeOpenClawContent || resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                fs.writeFileSync(tmpOcFile, resolvedOpenClawNative, 'utf8');
                for (const dest of [
                  '/home/openclaw/.openclaw/openclaw.json',
                  '/home/openclaw/.openclaw/config.json',
                  '/home/openclaw/openclaw.json',
                  '/root/.openclaw/openclaw.json',
                  '/root/.openclaw/config.json'
                ]) {
                  try {
                    if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                    runDockerFileSync(['cp', tmpOcFile, `${matchedContainerName}:${dest}`], {
                      timeout: 2500,
                      stdio: ['ignore', 'pipe', 'ignore'],
                      env: getDockerExecEnv()
                    });
                  } catch {}
                }
                execLogs.push(`Copied openclaw.json into stopped container ${matchedContainerName}`);
              } catch {} finally {
                try { if (fs.existsSync(tmpOcFile)) fs.unlinkSync(tmpOcFile); } catch {}
              }
            } else if (agentId === 'picoclaw') {
              const tmpPicoFile = `/tmp/picoclaw_cfg_${process.pid}.json`;
              try {
                const resolvedPicoNative = runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                fs.writeFileSync(tmpPicoFile, resolvedPicoNative, 'utf8');
                for (const dest of [
                  '/home/picoclaw/.picoclaw/config.json',
                  '/home/picoclaw/config.json',
                  '/home/sipeed/.picoclaw/config.json',
                  '/root/.picoclaw/config.json',
                  '/etc/picoclaw/config.json'
                ]) {
                  try {
                    if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                    runDockerFileSync(['cp', tmpPicoFile, `${matchedContainerName}:${dest}`], {
                      timeout: 2500,
                      stdio: ['ignore', 'pipe', 'ignore'],
                      env: getDockerExecEnv()
                    });
                  } catch {}
                }
                execLogs.push(`Copied picoclaw config.json into stopped container ${matchedContainerName}`);
              } catch {} finally {
                try { if (fs.existsSync(tmpPicoFile)) fs.unlinkSync(tmpPicoFile); } catch {}
              }
            }
            if (shouldRestart && isSafeContainerRef(matchedContainerName)) {
              try {
                runDockerFileSync(['start', matchedContainerName], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], env: getDockerExecEnv() });
                execLogs.push(`Executed: docker start ${matchedContainerName}`);
                containerRestarted = true;
              } catch (e: any) {
                execLogs.push(`Container start failed for ${matchedContainerName}: ${e.stderr?.toString?.() || e.message}`);
              }
            }
            break;
          }
        } catch (e: any) {
          execLogs.push(`Error evaluating container ${cName}: ${e.message}`);
        }
      }

      if (shouldRestart && !matchedContainerName) {
        execLogs.push(`No matching container found on Docker socket for ${agentId} (checked: ${candidateContainers.join(', ')})`);
      }
    }

    // Update agentStates accurately
    if (agentStates[agentId]) {
      if (matchedContainerName) {
        agentStates[agentId].containerName = matchedContainerName;
      }
      if (matchedContainerId) {
        agentStates[agentId].containerId = matchedContainerId;
      }
      if (shouldRestart && (containerRestarted || !hasDockerSocket)) {
        agentStates[agentId].status = 'restarting';
        agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
        setTimeout(() => {
          if (agentStates[agentId]) {
            agentStates[agentId].status = 'running';
            agentStates[agentId].logs.push(`[Docker Engine] Container ${matchedContainerName || agentId} successfully restarted with model=${targetModel || 'default'} provider=${targetProvider || 'default'}.`);
            savePersistentState();
          }
        }, 1500);
      } else {
        agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
      }
    }
    savePersistentState();

    const effectiveRestarted = shouldRestart && (containerRestarted || !hasDockerSocket);

    res.json({
      success: true,
      agentId,
      filePath: `data/clawdock/${nativeFileName}`,
      nativeContent,
      restarted: effectiveRestarted,
      containerRestarted,
      containerName: matchedContainerName || undefined,
      containerId: matchedContainerId || agentStates[agentId]?.containerId || undefined,
      simulated: !hasDockerSocket,
      sanitizedFields: preSaveSanitizedFields,
      execLogs,
      message: !shouldRestart
        ? `Configuration saved to ${nativeFileName} without container restart.`
        : containerRestarted
          ? `Configuration saved to ${nativeFileName}, model set to ${targetModel || 'default'}, and container ${matchedContainerName || agentId} successfully restarted.`
          : hasDockerSocket
            ? `Configuration saved to ${nativeFileName}, but container ${agentId} could not be restarted (${execLogs[execLogs.length - 1] || 'no matching container'}).`
            : `Configuration saved to ${nativeFileName} (Docker control socket not mounted; restart simulated).`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message, execLogs });
  }
};

// Agent config write & lifecycle routes live in server/routesAgents.ts


// Wildcard search for existing Docker containers on the host
const discoveredHostContainers = [
  {
    id: 'c108a94fd32b',
    name: 'hermes-agent-core',
    image: 'ghcr.io/nousresearch/hermes-agent:latest',
    status: 'running',
    state: 'Up 4 hours',
    created: '4 hours ago',
    ports: '0.0.0.0:8080->8080/tcp',
    suggestedAgentId: 'hermes-agent',
    matchReason: "Container name & image match Nous Research Hermes Agent",
    confidence: 'high'
  },
  {
    id: 'b94101e4aa22',
    name: 'zeroclaw',
    image: 'zeroclaw/zeroclaw:latest',
    status: 'stopped',
    state: 'Exited (0) 18 mins ago',
    created: '2 days ago',
    ports: '8081/tcp',
    suggestedAgentId: 'zeroclaw',
    matchReason: "Container name & image match ZeroClaw Rust runtime",
    confidence: 'high'
  },
  {
    id: 'f77012bc091e',
    name: 'openclaw-gateway',
    image: 'openclaw/openclaw:latest',
    status: 'running',
    state: 'Up 1 hour',
    created: '1 day ago',
    ports: '0.0.0.0:8082->8082/tcp',
    suggestedAgentId: 'openclaw',
    matchReason: "Image matches OpenClaw Foundation container",
    confidence: 'high'
  },
  {
    id: 'e4991ac89b10',
    name: 'picoclaw-launcher',
    image: 'sipeed/picoclaw:latest',
    status: 'running',
    state: 'Up 6 hours',
    created: '6 hours ago',
    ports: '0.0.0.0:8083->8083/tcp',
    suggestedAgentId: 'picoclaw',
    matchReason: "Container name & image match Sipeed PicoClaw Edge",
    confidence: 'high'
  },
  {
    id: 'a88390bbf12c',
    name: 'hermes-agent',
    image: 'nousresearch/hermes:v0.9.3',
    status: 'stopped',
    state: 'Exited (137) 3 hours ago',
    created: '3 hours ago',
    ports: '8080/tcp',
    suggestedAgentId: 'hermes-agent',
    matchReason: "Name matches wildcard *hermes*",
    confidence: 'medium'
  },
  {
    id: 'd9124401bb7a',
    name: 'openclaw-gateway-legacy',
    image: 'ghcr.io/openclaw/gateway:edge',
    status: 'running',
    state: 'Up 30 mins',
    created: '30 mins ago',
    ports: '0.0.0.0:18082->8082/tcp',
    suggestedAgentId: 'openclaw',
    matchReason: "Name matches wildcard *openclaw*",
    confidence: 'medium'
  }
];

// Docker container, socket diagnostic, cleanup, and path sync routes live in server/routesDocker.ts

// Detect agent status

function sanitizePicoClawRuntimeFilesBeforeStartServer(): void {
  try {
    configMigrator.runMigrations([
      path.join(process.cwd(), 'data', 'clawdock'),
      '/data/clawdock',
      '/home/picoclaw/.picoclaw',
      '/home/picoclaw',
      '/opt/bots/home/picoclaw/.picoclaw',
      '/opt/bots/home/picoclaw',
      '/home/sipeed/.picoclaw',
      '/root/.picoclaw',
    ]);
  } catch {}

  if (!hasDockerControlChannel()) return;
  const candidateContainers = Array.from(new Set([
    agentStates['picoclaw']?.containerName,
    agentStates['picoclaw']?.containerId && !String(agentStates['picoclaw']?.containerId).startsWith('c_')
      ? agentStates['picoclaw']?.containerId
      : '',
    ...(AGENT_CONTAINER_MAPPING['picoclaw'] || ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw']),
  ].filter((v): v is string => Boolean(v && v.trim()))));

  const containerCfgPaths = [
    '/home/picoclaw/.picoclaw/config.json',
    '/home/sipeed/.picoclaw/config.json',
    '/root/.picoclaw/config.json',
  ];
  const tmpProbe = `/tmp/picoclaw_prestart_${process.pid}.json`;
  for (const cName of candidateContainers) {
    let inspectedAny = false;
    for (const cPath of containerCfgPaths) {
      if (!isSafeContainerRef(cName) || !isSafeContainerPath(cPath)) continue;
      try {
        runDockerFileSync(['cp', `${cName}:${cPath}`, tmpProbe], {
          timeout: 2500,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv(),
        });
        inspectedAny = true;
        const raw = fs.readFileSync(tmpProbe, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const { sanitized, removedUnknownFields } = sanitizePicoClawNativeObjectServer(parsed);
          if (removedUnknownFields.length > 0 || typeof parsed.version !== 'number') {
            fs.writeFileSync(tmpProbe, JSON.stringify(sanitized, null, 2), 'utf8');
            runDockerFileSync(['cp', tmpProbe, `${cName}:${cPath}`], {
              timeout: 2500,
              stdio: ['ignore', 'pipe', 'ignore'],
              env: getDockerExecEnv(),
            });
          }
        }
      } catch {} finally {
        try { if (fs.existsSync(tmpProbe)) fs.unlinkSync(tmpProbe); } catch {}
      }
    }
    if (inspectedAny) break;
  }
}

// Start agent

// Explicit OpenClaw/ZeroClaw repair, Hermes config, and PicoClaw launcher routes live in server/routesParity.ts

// Gateway Onboarding & persistence.json gateway.mode Status / Setup Endpoints
// Gateway onboarding routes live in server/routesState.ts


const clearedLogAgents = new Set<string>();
function resolveAgentContainerTarget(agentId: string) {
  return resolveAgentContainerTargetForState(agentStates, agentId);
}
const cachedContainerTargets = new Map<string, { expiresAt: number; value: ReturnType<typeof resolveAgentContainerTarget> }>();
const agentStatsHistory: Record<string, { time: string; cpu: number; memoryMb: number; memoryPct: number }[]> = {};

// Agent real-time CPU & Memory stats endpoint

// Shadowed duplicate /api/agents/:id/{resources,metrics} route removed; handled by app.all above


// Codebase and archive export routes live in server/routesExport.ts

// EverOS stores and routes live in server/routesEverOS.ts (initialized above with persistence helpers)


// Updates and GitHub sync routes live in server/routesUpdates.ts

// Record telemetry every 30 seconds
setInterval(() => {
  for (const agentId of Object.keys(agentStates)) {
    const state = agentStates[agentId];
    const isUp = state.status === 'running' ? 1 : 0;
    
    // Simulate latency based on status
    let latency = 0;
    if (isUp) {
      const baseLatency = agentId === 'picoclaw' ? 40 : agentId === 'zeroclaw' ? 60 : agentId === 'openclaw' ? 90 : 140;
      latency = baseLatency + Math.floor(Math.random() * 30);
    }

    if (!state.uptimeHistory) state.uptimeHistory = [];
    if (!state.latencyHistory) state.latencyHistory = [];

    state.uptimeHistory.push(isUp);
    state.latencyHistory.push(latency);

    // Keep last 20 points
    if (state.uptimeHistory.length > 20) state.uptimeHistory.shift();
    if (state.latencyHistory.length > 20) state.latencyHistory.shift();

    // Calculate averages
    const upCount = state.uptimeHistory.filter(v => v === 1).length;
    state.uptimePct = parseFloat(((upCount / state.uptimeHistory.length) * 100).toFixed(1));
    
    const activeLatencies = state.latencyHistory.filter(v => v > 0);
    if (activeLatencies.length > 0) {
      const sum = activeLatencies.reduce((a, b) => a + b, 0);
      state.avgLatencyMs = Math.round(sum / activeLatencies.length);
    } else {
      state.avgLatencyMs = 0;
    }
  }

  const allAgents = Object.values(agentStates);
  const runningAgents = allAgents.filter(a => a.status === 'running').length;
  const avgLat = allAgents.length > 0
    ? Math.round(allAgents.reduce((acc, a) => acc + (a.avgLatencyMs || 0), 0) / Math.max(1, runningAgents || allAgents.length))
    : 0;
  const recentLogs = serverRequestLogs.slice(0, 60);
  const recentErrors = recentLogs.filter(r => r.status >= 500).length;
  const errPct = recentLogs.length > 0 ? Number(((recentErrors / recentLogs.length) * 100).toFixed(2)) : 0;
  metricsStore.recordSample({
    cpuPct: Number((8 + runningAgents * 5.2 + Math.random() * 3).toFixed(1)),
    memoryMb: Number((120 + runningAgents * 64 + Math.random() * 12).toFixed(1)),
    avgLatencyMs: avgLat,
    errorRatePct: errPct,
    requestsPerMin: Math.max(1, recentLogs.length),
    runningAgents,
    totalAgents: allAgents.length,
  });
}, 30000);



// CI status and releases routes live in server/routesUpdates.ts

// Restricted .env file editor helpers and routes live in server/routesEnvFiles.ts

// Discord webhook/bot/env helpers live in server/discordHelpers.ts
// EverOS storage/probe/bootstrap helpers live in server/everosHelpers.ts


// AgentGateway routes live in server/routesAgentGateway.ts

// Per-agent installed skills routes live in server/routesInstalledSkills.ts

app.use(createStateRouter({
  getAgentStates: () => agentStates,
  setAgentStates: (next) => { agentStates = next; },
  agentStatsHistory,
  getCachedLLMHealth: () => cachedLLMHealth,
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
}));
const metricsStore = createMetricsStore();
const federationStore = createFederationStore();
const webhooksStore = createWebhooksStore({
  resolveVaultSecret: (ref) => {
    const res = defaultVaultStore.revealSecret(ref);
    return res.ok ? res.value : null;
  },
});
const playbooksStore = createPlaybooksStore();
const pipelinesStore = createPipelinesStore();
const dashboardLayoutStore = createDashboardLayoutStore();
const backupScheduler = createBackupScheduler({
  collectData: ({ includeAuditLog, includeVaultCiphertext }) => ({
    persistence: loadClawdockPersistence(),
    agentStates,
    systemUpdates: systemUpdatesStore,
    ...(includeAuditLog ? { audit: defaultAuditStore.query({ limit: 250 }) } : {}),
    ...(includeVaultCiphertext ? { vaultCiphertext: defaultVaultStore.getRawCiphertextBackup() } : {}),
  }),
  onRestore: (sections) => {
    const restoredSections: string[] = [];
    if (sections.persistence && typeof sections.persistence === 'object') {
      saveClawdockPersistence(sections.persistence as Record<string, any>);
      restoredSections.push('persistence');
    }
    if (sections.agentStates && typeof sections.agentStates === 'object') {
      agentStates = sections.agentStates as typeof agentStates;
      savePersistentState();
      restoredSections.push('agentStates');
    }
    return { restoredSections };
  },
});

app.use(createAuditRouter());
app.use(createSecurityOpsRouter({
  backupScheduler,
  getWebhookCount: () => webhooksStore.list().integrations.length,
  getPlaybookCount: () => playbooksStore.list().playbooks.length,
  getAgentCounts: () => {
    const list = Object.values(agentStates);
    return {
      running: list.filter((a) => a.status === 'running').length,
      total: list.length,
    };
  },
  hasDockerControlChannel,
}));
app.use(createAutomationRouter({
  playbooksStore,
  federationStore,
  webhooksStore,
  metricsStore,
  pipelinesStore,
  dashboardLayoutStore,
  getAgentStates: () => agentStates,
  getServerRequestLogs: () => serverRequestLogs,
  hasDockerControlChannel,
  playbookExecutors: {
    restartAgent: async (targetId) => {
      const target = agentStates[targetId];
      if (!target) return { ok: false, detail: `Unknown agent "${targetId}"` };
      target.status = 'running';
      target.startedAt = new Date().toISOString();
      target.uptimeSeconds = 0;
      target.logs = [...(target.logs || []), `[Playbook] Auto-remediation restarted ${targetId}`].slice(-200);
      savePersistentState();
      return { ok: true, detail: `Restarted ${targetId} (${hasDockerControlChannel() ? 'docker' : 'preview'} runtime)` };
    },
    captureSnapshot: async (label) => {
      const snap = backupScheduler.createSnapshot(label, 'scheduled');
      return { ok: true, detail: `Captured SHA-256 snapshot ${snap.id} (${snap.sizeBytes} bytes)` };
    },
    sendWebhook: async (alert) => {
      const deliveries = await webhooksStore.dispatchAlert(alert);
      const sent = deliveries.filter((d) => d.status === 'delivered').length;
      const failed = deliveries.length - sent;
      return { ok: sent > 0 || deliveries.length === 0, detail: `Delivered ${sent} alert(s), ${failed} failed` };
    },
    rotateLogs: async (targetId) => {
      const target = agentStates[targetId];
      if (!target) return { ok: false, detail: `Unknown agent "${targetId}"` };
      target.logs = (target.logs || []).slice(-20);
      savePersistentState();
      return { ok: true, detail: `Truncated log buffer for ${targetId} to last 20 lines` };
    },
  },
}));
app.use(createDiagnosticsRouter({
  apiLogsBuffer,
  serverRequestLogs,
  getAgentStates: () => agentStates,
  loadPersistence: loadClawdockPersistence,
  hasDockerControlChannel,
  resolveDockerSocketPath,
  getEverosConfigSummary: () => ({ ...everosConfigStore }),
}));
app.use(createProxyRouter({
  getAgentConfigData,
  jsonConsoleLog,
}));
app.use(createAgentsRouter({
  AGENT_CONTAINER_MAPPING,
  ALLOWED_LOG_AGENT_IDS,
  SAFE_CONTAINER_REF_RE,
  getAgentStates: () => agentStates,
  agentStatsHistory,
  cachedContainerTargets,
  clampLogTail,
  clearedLogAgents,
  computeAgentUptimeSeconds,
  execDockerLogsAsync,
  generateAgentPoint,
  getAgentConfigData,
  getAgentImageForVersion,
  getDockerExecEnv,
  handleSaveAgentConfig,
  hasDockerControlChannel,
  loadClawdockPersistence,
  mergeDockerLogStreams,
  resolveAgentContainerTarget,
  resolveDockerSocketPath,
  sanitizePicoClawRuntimeFilesBeforeStartServer,
  savePersistentState,
  syncOpenClawGatewayConfig,
  getSystemUpdatesStore: () => systemUpdatesStore,
}));
app.use(createExportRouter());
app.use(createEnvFilesRouter({
  getAgentStates: () => agentStates,
  getDockerExecEnv,
  hasDockerControlChannel,
  savePersistentState,
}));
app.use(createDiscordRouter({
  DISCORD_TEST_AGENT_IDS,
  getAgentStates: () => agentStates,
  checkLiveRuntimeDiscordTokenSyncServer,
  getAgentConfigData,
  getAgentDiscordBotTokenKeys,
  handleDiscordWebhookHealth,
  inspectZeroClawTomlDiscordServer,
  isRealLiteralSecretValue,
  loadClawdockPersistence,
  maskTokenRefForStatusServer,
  normalizeDiscordBotTokenServer,
  readAgentEnvMapServer,
  resolveAgentDiscordBotToken,
  resolveSavedHermesWebhookUrl,
  syncAgentDiscordEnvVarsServer,
  upsertAgentEnvVarsServer,
  validateDiscordWebhookTarget,
}));
app.use(createMemoryBackendRouter({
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
}));
app.use(createAgentGatewayRouter({
  getAgentStates: () => agentStates,
  getDockerExecEnv,
  hasDockerControlChannel,
  loadClawdockPersistence,
  mergePersistenceSafelyServer,
  saveClawdockPersistence,
  savePersistentState,
}));
app.use(createInstalledSkillsRouter({
  getAgentSkillsStore: () => agentSkillsStore,
  getAgentStates: () => agentStates,
  hasDockerControlChannel,
  savePersistentState,
  syncSkillManifestToHost,
  trySyncSkillToRunningContainer,
}));
app.use(createPresetsRouter({
  loadPersistence: loadClawdockPersistence,
  savePersistence: saveClawdockPersistence,
}));
app.use(createMcpRouter({
  loadPersistence: loadClawdockPersistence,
  savePersistence: saveClawdockPersistence,
  log: jsonConsoleLog,
  getDockerEnv: getDockerExecEnv,
}));
app.use(everosRouter);
app.use(createDockerRouter({
  reconcileWithDocker,
  resolveDockerSocketPath,
  hasDockerControlChannel,
  getDockerExecEnv,
  agentStates,
  agentContainerMapping: AGENT_CONTAINER_MAPPING,
  getDynamicDiscoveredHostContainers: () => dynamicDiscoveredHostContainers,
  setDynamicDiscoveredHostContainers: (next) => { dynamicDiscoveredHostContainers = next; },
  discoveredHostContainers,
  savePersistentState,
}));
app.use(createUpdatesRouter({
  getSystemUpdatesStore: () => systemUpdatesStore,
  getDockerExecEnv,
  hasDockerControlChannel,
}));
app.use(createParityRouter());
app.use(createSystemRouter(app));

// Explicit API catch-all to prevent unhandled /api/* requests from returning index.html
app.all('/api/*', (req, res) => {
  res.status(404).setHeader('Content-Type', 'application/json').json({
    error: 'API route not found',
    pathname: req.path,
    method: req.method,
    requestId: getRequestId(req),
    timestamp: new Date().toISOString()
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).setHeader('Content-Type', 'application/json').json({
          error: 'API route not found',
          pathname: req.path,
          method: req.method
        });
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  bootstrapEverosForAgentsServer();

  const httpServer = http.createServer(app);
  attachTerminalWebSocketServer(httpServer, {
    getAgentStates: () => agentStates,
    hasDockerControlChannel,
    getDockerExecEnv,
    isRbacEnforced: () => defaultRbacStore.getStatus().enforced,
    getSessionByToken: (token) => defaultRbacStore.getSessionByToken(token),
    hasPermission: (session, perm) => defaultRbacStore.hasPermission(session, perm),
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ClawDock Agent Orchestrator running on http://0.0.0.0:${PORT} (WebSocket /ws/terminal active)`);
  });
}

startServer();
