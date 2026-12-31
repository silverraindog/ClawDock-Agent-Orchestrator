import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import http from 'http';
import { execFileSync } from 'child_process';
import { createServer as createViteServer } from 'vite';

import {
  DEFAULT_AGENT_INSTALLED_SKILLS,
  buildSkillManifestMarkdown,
} from './src/data/agentDefaultSkills';
import type { AgentId, AgentInstalledSkill } from './src/types';
import {
  SqliteSchemaMigrator,
  sanitizePicoClawNativeObjectServer,
} from './src/utils/backendConfigMigration';
import {
  generateZeroClawToml as generateZeroClawV4Toml,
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
  readExistingZeroClawTomlServer,
} from './server/configGenerators';
import { createEnvFilesRouter } from './server/routesEnvFiles';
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
  securityHeadersMiddleware,
} from './server/middleware';
import { createAuditRouter } from './server/routesAudit';
import { classifyApiMutationAudit, defaultAuditStore } from './server/auditLog';
import { defaultRbacStore } from './server/rbacStore';
import { createSecurityOpsRouter } from './server/routesSecurityOps';
import { createAutomationRouter } from './server/routesAutomation';
import { attachTerminalWebSocketServer } from './server/wsTerminal';
import { parseCorsOrigins } from './server/security';
import {
  isSafeContainerRef,
  runDockerFileSync,
} from './server/dockerExec';
import {
  AGENT_CONTAINER_MAPPING,
  ALLOWED_LOG_AGENT_IDS,
  type AgentTelemetryPoint,
  SAFE_CONTAINER_REF_RE,
  clampLogTail,
  computeAgentUptimeSeconds,
  execDockerLogsAsync,
  generateAgentPoint,
  getAgentImageForVersion,
  getDockerExecEnv,
  hasDockerControlChannel,
  mergeDockerLogStreams,
  queryDockerCli,
  queryDockerSocket,
  resolveAgentContainerTargetForState,
  resolveDockerSocketPath,
} from './server/dockerControl';
import {
  loadClawdockPersistence,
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
  isRealLiteralSecretValue,
  maskTokenRefForStatusServer,
  normalizeDiscordBotTokenServer,
  readAgentEnvMapServer,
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
import {
  createRequestLogRuntime,
  jsonConsoleLog,
  type ServerRequestLog,
} from './server/requestLogStore';
import {
  createAgentConfigRuntime,
  createDefaultInitialAgentStates,
  DISCOVERED_HOST_CONTAINER_PRESETS,
  ensureNativeConfigFiles,
  type ServerAgentRuntimeState,
} from './server/agentConfigRuntime';
import { createAutomationRuntime } from './server/automationRuntime';

export type { ServerRequestLog };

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

const { apiLogsBuffer, serverRequestLogs, apiLoggingMiddleware } = createRequestLogRuntime();
app.use(apiLoggingMiddleware);

// System Health Endpoint
// Health & diagnostics routes live in server/routesState.ts and server/routesDiagnostics.ts

// Model catalog, proxy, benchmark, and OpenClaw VPS sync routes live in server/routesProxy.ts

// Duplicate OpenClaw MCP route removed; handled once by server/routesMcp.ts

// Helper to derive accurate image with tag lives in server/dockerControl.ts

// In-memory runtime state for live preview interactivity
let agentStates: Record<string, ServerAgentRuntimeState> = createDefaultInitialAgentStates();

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

// Run initial native configuration file creation
ensureNativeConfigFiles();

let migrationDbDir = path.join(process.cwd(), 'data', 'clawdock');
try {
  if (fs.existsSync('/data/clawdock')) {
    fs.accessSync('/data/clawdock', fs.constants.W_OK | fs.constants.R_OK);
    migrationDbDir = '/data/clawdock';
  } else {
    fs.mkdirSync(migrationDbDir, { recursive: true });
  }
} catch {
  migrationDbDir = path.join(process.cwd(), 'data', 'clawdock');
  try {
    fs.mkdirSync(migrationDbDir, { recursive: true });
  } catch {}
}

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

const { router: everosRouter, configStore: everosConfigStore } = createEverOSRouter({
  getAgentStates: () => agentStates,
});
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

// Native configuration generators and agent config runtime live in server/configGenerators.ts & server/agentConfigRuntime.ts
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

const {
  getAgentConfigData,
  handleSaveAgentConfig,
  sanitizePicoClawRuntimeFilesBeforeStartServer,
} = createAgentConfigRuntime({
  getAgentStates: () => agentStates,
  configMigrator,
  saveClawdockPersistence,
  savePersistentState,
  sanitizeOpenClawNativeObjectServer,
  resolveOpenClawRuntimeContentServer,
  ensurePicoclawDiscordChannelJsonServer,
  resolveZeroClawRuntimeTomlSecretsServer,
  syncAgentDiscordEnvVarsServer,
  generateHermesYaml,
  generateZeroClawToml,
  generatePicoClawJsonServer,
});

const { checkLLMProvidersHealth, getCachedLLMHealth } = createLLMHealthService({
  getAgentConfigData,
});

const discoveredHostContainers = DISCOVERED_HOST_CONTAINER_PRESETS;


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

// Telemetry sampling loop and automation stores live in server/automationRuntime.ts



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
const {
  metricsStore,
  federationStore,
  webhooksStore,
  playbooksStore,
  pipelinesStore,
  swarmStore,
  swarmHooks,
  dashboardLayoutStore,
  backupScheduler,
  serverPlaybookExecutors,
  pipelineExecutors,
} = createAutomationRuntime({
  getAgentStates: () => agentStates,
  setAgentStates: (next) => {
    agentStates = next;
  },
  getSystemUpdatesStore: () => systemUpdatesStore,
  saveClawdockPersistence,
  savePersistentState,
  serverRequestLogs,
  agentStatsHistory,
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
  swarmStore,
  swarmHooks,
  dashboardLayoutStore,
  getAgentStates: () => agentStates,
  getServerRequestLogs: () => serverRequestLogs,
  hasDockerControlChannel,
  playbookExecutors: serverPlaybookExecutors,
  pipelineExecutors,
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
    const noCacheHeaders = {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
    };
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).setHeader('Content-Type', 'application/json').json({
          error: 'API route not found',
          pathname: req.path,
          method: req.method
        });
      }
      if (req.path.startsWith('/assets/')) {
        return res.status(404).type('text/plain').send('Asset not found');
      }
      res.set(noCacheHeaders).sendFile(path.join(distPath, 'index.html'));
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
    const envVersion = (process.env.APP_VERSION || '').trim();
    let appVersion = envVersion && envVersion.toLowerCase() !== 'dev' ? envVersion : '';
    if (!appVersion) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
        if (typeof pkg?.version === 'string' && pkg.version.trim()) appVersion = pkg.version.trim();
      } catch {}
    }
    appVersion = appVersion || envVersion || 'dev';
    console.log(`Running version: ${appVersion}`);
    console.log(`ClawDock Agent Orchestrator running on http://0.0.0.0:${PORT} (WebSocket /ws/terminal active)`);
  });
}

startServer();
