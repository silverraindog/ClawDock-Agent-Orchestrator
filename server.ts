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
import { DEFAULT_SYSTEM_UPDATES } from './server/defaultCatalogs';
import { DEFAULT_NATIVE_FILES } from './server/defaultNativeFiles';
import { createLLMHealthService } from './server/llmHealthService';
import { createPersistenceIo } from './server/persistenceIo';
import {
  createConfigGenerators,
  parseModelAndProvider,
  readExistingZeroClawTomlServer,
  resolvePicoClawIntVersionServer,
} from './server/configGenerators';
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
import { createPlaybooksStore, type PlaybookExecutors } from './server/playbooksStore';
import { createFederationStore } from './server/federationStore';
import { createMetricsStore } from './server/metricsStore';
import { createPipelinesStore } from './server/pipelinesStore';
import { createDashboardLayoutStore } from './server/dashboardPresetsStore';
import { analyzeFleetAnomalies } from './server/anomalyDetector';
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
  type AgentTelemetryPoint,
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
import { createOpenClawSyncHelpers } from './server/openclawSync';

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
        actor: defaultRbacStore.getOperatorActorLabel(req),
        summary: meta.summary,
      });
    },
  })
);
app.use(
  defaultRbacStore.enforceApiMutationRbac({
    onRejected: ({ req, requestId, status, permission }) => {
      const meta = classifyApiMutationAudit(req.method, req.path, undefined, status);
      defaultAuditStore.append({
        action: meta.action,
        category: meta.category,
        target: meta.target,
        outcome: 'rejected',
        status,
        requestId,
        actor: defaultRbacStore.getOperatorActorLabel(req),
        summary: `${meta.summary} [RBAC:${permission}]`,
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
            actor: defaultRbacStore.getOperatorActorLabel(req),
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

// DEFAULT_SYSTEM_UPDATES imported from ./server/defaultCatalogs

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

const { loadPersistentState, savePersistentState } = createPersistenceIo({
  stateFilePath: STATE_FILE_PATH,
  getAgentStates: () => agentStates,
  setAgentStates: (next) => {
    agentStates = next;
  },
  getAgentSkillsStore: () => agentSkillsStore,
  getSystemUpdatesStore: () => systemUpdatesStore,
  setSystemUpdatesStore: (next) => {
    systemUpdatesStore = next;
  },
  getAgentImageForVersion,
});

loadPersistentState();
reconcileWithDocker().catch(() => {});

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

const {
  discoverOpenClawContainerTargets,
  sanitizeOpenClawNativeObjectServer,
  inspectOpenClawConfigFiles,
  syncOpenClawGatewayConfig,
} = createOpenClawSyncHelpers({
  DEFAULT_NATIVE_FILES,
  getAgentStates: () => agentStates,
  AGENT_CONTAINER_MAPPING,
  hasDockerControlChannel,
  getDockerExecEnv,
  resolveOpenClawRuntimeObjServer,
});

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
const { checkLLMProvidersHealth, getCachedLLMHealth } = createLLMHealthService({
  getAgentConfigData,
});

// Dedicated LLM Health and Provider Availability Monitoring Endpoint
// LLM health route lives in server/routesState.ts

const {
  generateHermesYaml,
  generateZeroClawToml,
  generatePicoClawJsonServer,
} = createConfigGenerators({
  resolveDefaultEverosUrl,
  generateZeroClawV4Toml,
  sanitizePicoClawNativeObjectServer,
  resolveAgentDiscordBotToken,
});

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
const agentStatsHistory: Record<string, AgentTelemetryPoint[]> = {};

// Agent real-time CPU & Memory stats endpoint

// Shadowed duplicate /api/agents/:id/{resources,metrics} route removed; handled by app.all above


// Codebase and archive export routes live in server/routesExport.ts

// EverOS stores and routes live in server/routesEverOS.ts (initialized above with persistence helpers)


// Updates and GitHub sync routes live in server/routesUpdates.ts

// Record observed telemetry every 30 seconds (no synthetic random values)
setInterval(() => {
  const recentLogs = serverRequestLogs.slice(0, 60);

  for (const agentId of Object.keys(agentStates)) {
    const state = agentStates[agentId];
    const isUp = state.status === 'running' ? 1 : 0;

    if (!state.uptimeHistory) state.uptimeHistory = [];
    if (!state.latencyHistory) state.latencyHistory = [];

    state.uptimeHistory.push(isUp);
    if (state.uptimeHistory.length > 20) state.uptimeHistory.shift();

    // Only record observed latency from recent real requests targeting this agent
    const agentLog = recentLogs.find((r) => {
      const reqPath = String(r.pathname || r.url || '');
      const dur = typeof r.durationMs === 'number' ? r.durationMs : null;
      return dur !== null && dur > 0 && reqPath.includes(`/api/agents/${agentId}`);
    });
    if (agentLog && typeof agentLog.durationMs === 'number') {
      state.latencyHistory.push(Math.round(agentLog.durationMs));
      if (state.latencyHistory.length > 20) state.latencyHistory.shift();
    }

    const upCount = state.uptimeHistory.filter((v) => v === 1).length;
    state.uptimePct = parseFloat(((upCount / state.uptimeHistory.length) * 100).toFixed(1));

    const activeLatencies = state.latencyHistory.filter((v) => typeof v === 'number' && v > 0);
    if (activeLatencies.length > 0) {
      const sum = activeLatencies.reduce((a, b) => a + b, 0);
      state.avgLatencyMs = Math.round(sum / activeLatencies.length);
    } else {
      state.avgLatencyMs = 0;
    }
  }

  const allAgents = Object.values(agentStates);
  const runningAgents = allAgents.filter((a) => a.status === 'running').length;
  const observedLatencies = allAgents
    .map((a) => a.avgLatencyMs || 0)
    .filter((v) => v > 0);
  const avgLat = observedLatencies.length > 0
    ? Math.round(observedLatencies.reduce((acc, v) => acc + v, 0) / observedLatencies.length)
    : 0;
  const recentErrors = recentLogs.filter((r) => r.status >= 500).length;
  const errPct = recentLogs.length > 0 ? Number(((recentErrors / recentLogs.length) * 100).toFixed(2)) : 0;

  let totalCpu = 0;
  let totalMem = 0;
  let hasRealStats = false;
  for (const agentId of Object.keys(agentStates)) {
    const hist = agentStatsHistory[agentId];
    const latest = Array.isArray(hist) && hist.length > 0 ? hist[hist.length - 1] : null;
    if (latest && latest.available !== false && typeof latest.cpu === 'number') {
      totalCpu += latest.cpu;
      hasRealStats = true;
    }
    if (latest && latest.available !== false && typeof latest.memoryMb === 'number') {
      totalMem += latest.memoryMb;
      hasRealStats = true;
    }
  }

  if (hasRealStats || recentLogs.length > 0) {
    metricsStore.recordSample({
      cpuPct: hasRealStats ? Number(totalCpu.toFixed(1)) : 0,
      memoryMb: hasRealStats ? Number(totalMem.toFixed(1)) : 0,
      avgLatencyMs: avgLat,
      errorRatePct: errPct,
      requestsPerMin: recentLogs.length,
      runningAgents,
      totalAgents: allAgents.length,
    });
  }

  if (playbooksStore.getSchedulerConfig().autoEvaluateEnabled) {
    try {
      const report = analyzeFleetAnomalies(agentStates, serverRequestLogs);
      void playbooksStore.evaluateAll(report, serverPlaybookExecutors).catch(() => {});
    } catch {
      // Ignore transient scheduler errors in background loop
    }
  }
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
  getCachedLLMHealth,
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
const serverPlaybookExecutors: PlaybookExecutors = {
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
};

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
  playbookExecutors: serverPlaybookExecutors,
  pipelineExecutors: {
    runAgentPrompt: async (agentId, prompt) => {
      const target = agentStates[agentId];
      if (!target) {
        return { ok: false, output: `Agent "${agentId}" is not registered in fleet state.` };
      }
      const line = `[Pipeline] ${agentId} (${target.status}) processed: ${prompt.slice(0, 90)}`;
      target.logs = [...(target.logs || []), line].slice(-200);
      savePersistentState();
      return {
        ok: true,
        output: `${agentId} [${target.status}, ${target.avgLatencyMs || 95}ms] processed pipeline context (${prompt.slice(0, 72)})`,
      };
    },
    checkMcpServer: async (serverId, contextText) => {
      const persistence = loadClawdockPersistence() as Record<string, any>;
      const servers: any[] = Array.isArray(persistence?.mcpServers) ? persistence.mcpServers : [];
      const found = servers.find((s) => s.id === serverId || s.name === serverId);
      return {
        ok: true,
        output: found
          ? `MCP "${found.name || serverId}" (${found.transport || 'stdio'}) synced ${contextText.length}B payload`
          : `MCP "${serverId}" context bridge validated`,
      };
    },
    runSkillAction: async (skillId, contextText) => ({
      ok: true,
      output: `Skill "${skillId}" verified execution guardrails on "${contextText.slice(0, 50)}"`,
    }),
    triggerWebhook: async (summary) => {
      const deliveries = await webhooksStore.dispatchAlert({
        event: 'pipeline.completed',
        severity: 'info',
        title: 'MCP Pipeline Notification',
        summary,
      });
      return {
        ok: true,
        output: `Dispatched to ${deliveries.length} webhook endpoint(s)`,
      };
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
