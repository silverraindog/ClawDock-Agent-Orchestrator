/**
 * AgentGateway standalone Docker setup, YAML configuration, and runtime routes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import express, { type Router } from 'express';
import YAML from 'yaml';
import {
  AGENTGATEWAY_DEFAULT_SETTINGS,
  AGENTGATEWAY_SAFE_CONTAINER_NAME_RE,
  AGENTGATEWAY_SAFE_IMAGE_RE,
  type AgentGatewaySettings,
  buildAgentGatewayComposeService,
  buildAgentGatewayDockerRunCommand,
  buildDefaultAgentGatewayYaml,
  getAgentGatewayAdminUiUrl,
  normalizeAgentGatewaySettings,
} from '../src/utils/agentGatewayTemplates';
import { isSafeContainerRef } from './dockerExec';

export interface AgentGatewayRouterDeps {
  getAgentStates: () => Record<string, any>;
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  hasDockerControlChannel: () => boolean;
  loadClawdockPersistence: () => any;
  mergePersistenceSafelyServer: (...args: any[]) => any;
  saveClawdockPersistence: (...args: any[]) => any;
  savePersistentState: () => void;
}

export function createAgentGatewayRouter(deps: AgentGatewayRouterDeps): Router {
  const {
    getDockerExecEnv,
    hasDockerControlChannel,
    loadClawdockPersistence,
    mergePersistenceSafelyServer,
    saveClawdockPersistence,
    savePersistentState,
  } = deps;
  const router = express.Router();

// =============================================================================
// AgentGateway Standalone Docker Setup & Runtime API (/api/agentgateway)
// =============================================================================
const AGENTGATEWAY_MAX_YAML_BYTES = 256 * 1024;

function getAgentGatewayPaths() {
  const baseDir = path.resolve(process.cwd(), 'data', 'agentgateway');
  return {
    baseDir,
    configPath: path.join(baseDir, 'config.yaml'),
    dataDir: path.join(baseDir, 'data'),
    composePath: path.resolve(process.cwd(), 'docker-compose.yml'),
  };
}

function isAgentGatewayComposeSynced(composePath: string): boolean {
  try {
    if (!fs.existsSync(composePath)) return false;
    const parsed = YAML.parse(fs.readFileSync(composePath, 'utf8'));
    return Boolean(parsed && typeof parsed === 'object' && parsed.services && parsed.services.agentgateway);
  } catch {
    return false;
  }
}

function loadAgentGatewayState() {
  const paths = getAgentGatewayPaths();
  let savedRaw: Partial<AgentGatewaySettings> | null = null;
  try {
    const persist = loadClawdockPersistence();
    if (persist && typeof persist.agentgateway === 'object') {
      savedRaw = persist.agentgateway as Partial<AgentGatewaySettings>;
    }
  } catch {}
  const settings = normalizeAgentGatewaySettings(savedRaw);
  const configExists = fs.existsSync(paths.configPath);
  const dataDirExists = fs.existsSync(paths.dataDir);
  let configYaml = buildDefaultAgentGatewayYaml(settings);
  if (configExists) {
    try {
      const diskYaml = fs.readFileSync(paths.configPath, 'utf8');
      if (diskYaml.trim()) configYaml = diskYaml;
    } catch {}
  }
  return {
    paths,
    settings,
    configYaml,
    configExists,
    dataDirExists,
    composeSynced: isAgentGatewayComposeSynced(paths.composePath),
  };
}

function inspectAgentGatewayRuntime(containerName: string) {
  const safeName = AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.test(containerName)
    ? containerName
    : AGENTGATEWAY_DEFAULT_SETTINGS.containerName;

  if (!hasDockerControlChannel()) {
    return {
      dockerAvailable: false,
      status: 'stopped',
      containerId: '',
      containerName: safeName,
      detail: 'Docker control channel unavailable; configure a socket profile or pass dryRun: true to preview.',
      logs: (deps.getAgentStates()['agentgateway']?.logs || []).slice(-30),
    };
  }

  const psRes = spawnSync(
    'docker',
    ['ps', '-a', '--filter', `name=^/${safeName}$`, '--format', '{{.ID}}|{{.State}}|{{.Status}}'],
    { encoding: 'utf8', env: getDockerExecEnv(), timeout: 5000 }
  );

  const line = (psRes.stdout || '').trim().split('\n')[0] || '';
  if (!line) {
    return {
      dockerAvailable: true,
      status: 'not_installed',
      containerId: '',
      containerName: safeName,
      detail: `Container "${safeName}" not created yet.`,
      logs: [],
    };
  }

  const [idPart, statePart, statusDetail] = line.split('|');
  const normState = (statePart || '').trim().toLowerCase();
  const mappedStatus =
    normState === 'running'
      ? 'running'
      : normState === 'restarting'
      ? 'restarting'
      : normState === 'exited' || normState === 'dead' || normState === 'created'
      ? 'stopped'
      : 'warning';

  let logs: string[] = [];
  if (idPart) {
    const logsRes = spawnSync('docker', ['logs', '--tail', '30', '-t', safeName], {
      encoding: 'utf8',
      env: getDockerExecEnv(),
      timeout: 4000,
    });
    const combined = `${logsRes.stdout || ''}\n${logsRes.stderr || ''}`.trim();
    if (combined) {
      logs = combined.split(/\r?\n/).filter(Boolean).slice(-30);
    }
  }

  return {
    dockerAvailable: true,
    status: mappedStatus,
    containerId: (idPart || '').trim(),
    containerName: safeName,
    detail: (statusDetail || normState || 'unknown').trim(),
    logs,
  };
}

function validateAndParseAgentGatewayInput(body: any): {
  ok: boolean;
  error?: string;
  settings: AgentGatewaySettings;
  configYaml?: string;
} {
  const rawSettings = body && typeof body.settings === 'object' ? body.settings : body;
  if (rawSettings && typeof rawSettings === 'object') {
    if (typeof rawSettings.image === 'string' && rawSettings.image.trim() && !AGENTGATEWAY_SAFE_IMAGE_RE.test(rawSettings.image.trim())) {
      return {
        ok: false,
        settings: AGENTGATEWAY_DEFAULT_SETTINGS,
        error: 'Image must reference an official AgentGateway registry (cr.agentgateway.dev/agentgateway, ghcr.io/agentgateway/agentgateway, or cgr.dev/*/agentgateway).',
      };
    }
    if (
      typeof rawSettings.containerName === 'string' &&
      rawSettings.containerName.trim() &&
      !AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.test(rawSettings.containerName.trim())
    ) {
      return {
        ok: false,
        settings: AGENTGATEWAY_DEFAULT_SETTINGS,
        error: 'Container name may only contain letters, numbers, dots, underscores, and hyphens (max 64 chars).',
      };
    }
    for (const portKey of ['gatewayPort', 'adminPort'] as const) {
      if (rawSettings[portKey] !== undefined) {
        const p = Number(rawSettings[portKey]);
        if (!Number.isInteger(p) || p < 1024 || p > 65535) {
          return {
            ok: false,
            settings: AGENTGATEWAY_DEFAULT_SETTINGS,
            error: `${portKey} must be an integer TCP port between 1024 and 65535.`,
          };
        }
      }
    }
  }

  const settings = normalizeAgentGatewaySettings(rawSettings);
  let configYaml: string | undefined;
  if (typeof body?.configYaml === 'string') {
    if (Buffer.byteLength(body.configYaml, 'utf8') > AGENTGATEWAY_MAX_YAML_BYTES) {
      return { ok: false, settings, error: 'config.yaml exceeds the 256 KiB size limit.' };
    }
    let parsedYaml: unknown;
    try {
      parsedYaml = YAML.parse(body.configYaml);
    } catch (err: any) {
      return { ok: false, settings, error: `Invalid YAML in config.yaml: ${err?.message || 'parse error'}` };
    }
    if (!parsedYaml || typeof parsedYaml !== 'object' || Array.isArray(parsedYaml)) {
      return { ok: false, settings, error: 'config.yaml must define a YAML mapping object (e.g. gateways:, binds:, config:).' };
    }
    configYaml = body.configYaml.endsWith('\n') ? body.configYaml : `${body.configYaml}\n`;
  }

  return { ok: true, settings, configYaml };
}

function buildAgentGatewayStatusResponse(loaded: ReturnType<typeof loadAgentGatewayState>) {
  const composeService = buildAgentGatewayComposeService(loaded.settings);
  const composeSnippet = YAML.stringify({ services: { agentgateway: composeService } }).trimEnd();
  return {
    success: true,
    settings: loaded.settings,
    configYaml: loaded.configYaml,
    configPath: loaded.paths.configPath,
    dataDir: loaded.paths.dataDir,
    configExists: loaded.configExists,
    dataDirExists: loaded.dataDirExists,
    composeSynced: loaded.composeSynced,
    composeSnippet,
    dockerRunCommand: buildAgentGatewayDockerRunCommand(loaded.settings),
    adminUiUrl: getAgentGatewayAdminUiUrl(loaded.settings),
    runtime: inspectAgentGatewayRuntime(loaded.settings.containerName),
  };
}

router.get('/api/agentgateway/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const loaded = loadAgentGatewayState();
  return res.json(buildAgentGatewayStatusResponse(loaded));
});

router.post('/api/agentgateway/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const check = validateAndParseAgentGatewayInput(req.body);
  if (!check.ok) {
    return res.status(400).json({ success: false, error: check.error });
  }

  const paths = getAgentGatewayPaths();
  const yamlToWrite = check.configYaml ?? buildDefaultAgentGatewayYaml(check.settings);
  fs.mkdirSync(paths.baseDir, { recursive: true });
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.writeFileSync(paths.configPath, yamlToWrite, 'utf8');

  const persist = loadClawdockPersistence();
  const { next } = mergePersistenceSafelyServer(
    persist,
    { agentgateway: check.settings },
    'POST /api/agentgateway/config'
  );
  saveClawdockPersistence(next, 'POST /api/agentgateway/config');

  const loaded = loadAgentGatewayState();
  return res.json({
    ...buildAgentGatewayStatusResponse(loaded),
    message: `Saved AgentGateway config.yaml and prepared ${paths.dataDir}.`,
  });
});

router.post('/api/agentgateway/compose-sync', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const check = validateAndParseAgentGatewayInput(req.body || {});
  if (!check.ok) {
    return res.status(400).json({ success: false, error: check.error });
  }

  const paths = getAgentGatewayPaths();
  if (check.configYaml !== undefined || !fs.existsSync(paths.configPath)) {
    fs.mkdirSync(paths.baseDir, { recursive: true });
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(paths.configPath, check.configYaml ?? buildDefaultAgentGatewayYaml(check.settings), 'utf8');
  }

  if (!fs.existsSync(paths.composePath)) {
    return res.status(404).json({ success: false, error: 'docker-compose.yml not found in project root.' });
  }

  try {
    const rawCompose = fs.readFileSync(paths.composePath, 'utf8');
    const doc = YAML.parse(rawCompose) || {};
    if (!doc.services || typeof doc.services !== 'object') {
      doc.services = {};
    }
    doc.services.agentgateway = buildAgentGatewayComposeService(check.settings);
    if (check.settings.joinClawNetwork) {
      if (!doc.networks || typeof doc.networks !== 'object') doc.networks = {};
      if (!doc.networks['claw-network']) {
        doc.networks['claw-network'] = { name: 'claw-network', driver: 'bridge' };
      }
    }

    const tmpPath = `${paths.composePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, YAML.stringify(doc, { lineWidth: 120 }), 'utf8');
    fs.renameSync(tmpPath, paths.composePath);

    const persist = loadClawdockPersistence();
    const { next } = mergePersistenceSafelyServer(
      persist,
      { agentgateway: check.settings },
      'POST /api/agentgateway/compose-sync'
    );
    saveClawdockPersistence(next, 'POST /api/agentgateway/compose-sync');

    const loaded = loadAgentGatewayState();
    return res.json({
      ...buildAgentGatewayStatusResponse(loaded),
      message: 'Synced agentgateway service into docker-compose.yml.',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: `Failed to update docker-compose.yml: ${err?.message || 'unknown error'}`,
    });
  }
});

router.post('/api/agentgateway/container/:action', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const action = String(req.params.action || '').toLowerCase();
  if (!['start', 'stop', 'restart', 'remove'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: 'Unsupported container action. Expected start, stop, restart, or remove.',
    });
  }

  const check = validateAndParseAgentGatewayInput(req.body || {});
  if (!check.ok) {
    return res.status(400).json({ success: false, error: check.error });
  }

  const loaded = loadAgentGatewayState();
  const settings = req.body && Object.keys(req.body).length > 0 ? check.settings : loaded.settings;
  const paths = loaded.paths;
  const execLogs: string[] = [];

  if (action === 'start' || action === 'restart') {
    fs.mkdirSync(paths.baseDir, { recursive: true });
    fs.mkdirSync(paths.dataDir, { recursive: true });
    if (check.configYaml !== undefined || !fs.existsSync(paths.configPath)) {
      const yamlOut = check.configYaml ?? loaded.configYaml ?? buildDefaultAgentGatewayYaml(settings);
      fs.writeFileSync(paths.configPath, yamlOut, 'utf8');
      execLogs.push(`Prepared ${paths.configPath} and ${paths.dataDir}`);
    }
    const persist = loadClawdockPersistence();
    const { next } = mergePersistenceSafelyServer(persist, { agentgateway: settings }, `POST /api/agentgateway/container/${action}`);
    saveClawdockPersistence(next, `POST /api/agentgateway/container/${action}`);
  }

  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';

  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    'Ensure the Docker socket or DOCKER_HOST profile is reachable from ClawDock.',
    'Send { "dryRun": true } to preview the container action without a live Docker daemon.',
  ];

  if (!hasDockerControlChannel()) {
    const previewLine = `${new Date().toISOString()} [AgentGateway dry-run] Would ${action.toUpperCase()} (${settings.containerName}, image=${settings.image}, gwPort=${settings.gatewayPort}, adminPort=${settings.adminPort})`;
    if (isDryRun) {
      execLogs.push(previewLine);
      const updated = loadAgentGatewayState();
      return res.json({
        ...buildAgentGatewayStatusResponse(updated),
        simulated: true,
        dryRun: true,
        execLogs,
        message: `AgentGateway ${action} previewed in dry-run mode (Docker daemon unavailable).`,
      });
    }

    const errorMsg = `Docker control channel unavailable; cannot ${action} AgentGateway container "${settings.containerName}".`;
    return res.status(503).json({
      ...buildAgentGatewayStatusResponse(loadAgentGatewayState()),
      success: false,
      simulated: false,
      dryRun: false,
      error: errorMsg,
      remediation,
      execLogs,
    });
  }

  const safeName = settings.containerName;
  try {
    if (action === 'stop') {
      const stopRes = spawnSync('docker', ['stop', '-t', '5', safeName], {
        encoding: 'utf8',
        env: getDockerExecEnv(),
        timeout: 15000,
      });
      execLogs.push((stopRes.stdout || stopRes.stderr || `Stopped ${safeName}`).trim());
    } else if (action === 'remove') {
      const rmRes = spawnSync('docker', ['rm', '-f', safeName], {
        encoding: 'utf8',
        env: getDockerExecEnv(),
        timeout: 15000,
      });
      execLogs.push((rmRes.stdout || rmRes.stderr || `Removed ${safeName}`).trim());
    } else {
      // start or restart with latest mounted config & ports
      spawnSync('docker', ['rm', '-f', safeName], {
        encoding: 'utf8',
        env: getDockerExecEnv(),
        timeout: 10000,
      });
      const mountSuffix = settings.readOnlyConfig ? ':ro' : '';
      const runArgs: string[] = [
        'run', '-d',
        '--name', safeName,
        '--restart', 'unless-stopped',
        '-v', `${paths.configPath}:/config.yaml${mountSuffix}`,
      ];
      if (settings.sqliteEnabled) {
        runArgs.push('-v', `${paths.dataDir}:/data`);
      }
      runArgs.push('-p', `${settings.gatewayPort}:${settings.gatewayPort}`);
      if (settings.exposeAdminPort && settings.adminPort !== settings.gatewayPort) {
        runArgs.push('-p', `127.0.0.1:${settings.adminPort}:${settings.adminPort}`);
        runArgs.push('-e', `ADMIN_ADDR=0.0.0.0:${settings.adminPort}`);
      }
      if (settings.configMode === 'clawdock-mcp' && settings.gatewayPort !== 3000) {
        runArgs.push('-p', '3000:3000');
      }
      if (settings.joinClawNetwork) {
        runArgs.push('--network', 'claw-network');
      }
      runArgs.push(settings.image, '-f', '/config.yaml');

      const runRes = spawnSync('docker', runArgs, {
        encoding: 'utf8',
        env: getDockerExecEnv(),
        timeout: 60000,
      });
      if (runRes.status !== 0) {
        return res.status(502).json({
          success: false,
          error: (runRes.stderr || runRes.stdout || 'Failed to launch AgentGateway container.').trim(),
          execLogs,
        });
      }
      execLogs.push(`Started ${safeName}: ${(runRes.stdout || '').trim()}`);
    }

    const updated = loadAgentGatewayState();
    return res.json({
      ...buildAgentGatewayStatusResponse(updated),
      simulated: false,
      dryRun: false,
      execLogs,
      message: `AgentGateway container ${action} completed.`,
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      error: `Docker command failed: ${err?.message || 'unknown error'}`,
      execLogs,
    });
  }
});

router.get('/api/agentgateway/probe', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const loaded = loadAgentGatewayState();
  const s = loaded.settings;
  const targetPort =
    s.configMode === 'binds' || (s.exposeAdminPort && s.adminPort !== s.gatewayPort)
      ? s.configMode === 'gateways'
        ? s.gatewayPort
        : s.adminPort
      : s.gatewayPort;
  const probeUrl = `http://127.0.0.1:${targetPort}/ui`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const upstream = await fetch(probeUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    return res.json({
      reachable: upstream.status < 500,
      status: upstream.status,
      latencyMs: Date.now() - startedAt,
      url: getAgentGatewayAdminUiUrl(s),
    });
  } catch {
    clearTimeout(timeoutId);
    return res.json({
      reachable: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      url: getAgentGatewayAdminUiUrl(s),
    });
  }
});

  return router;
}
