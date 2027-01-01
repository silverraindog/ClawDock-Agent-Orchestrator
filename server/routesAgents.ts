/**
 * Per-agent configuration read/write, detection, metadata, version, command exec,
 * lifecycle (install/start/stop/restart/restart-all/rollback), doctor fix, logs, and stats routes.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import express, { type Router } from 'express';
import { isSafeContainerRef, runDockerFileSync } from './dockerExec';
import { queryDockerContainerStats, type AgentTelemetryPoint } from './dockerControl';

const execFileAsync = promisify(execFile);
import {
  computeUnifiedLineDiff,
  extractPersistenceFactsFromNative,
  type PersistenceFactsSummary,
} from './lineDiff';
import { resolveHermesConfigPaths } from './agentRuntimeDefaults';
import { isSupportedAgentId } from '../src/utils/configPreflight';
import { defaultAuditStore } from './auditLog';
import { mergePersistenceSafelyServer, saveClawdockPersistenceWithMigrator } from './persistence';
import { getRequestId } from './middleware';

export interface AgentsRouterDeps {
  AGENT_CONTAINER_MAPPING: Record<string, string[]>;
  ALLOWED_LOG_AGENT_IDS: Set<string>;
  SAFE_CONTAINER_REF_RE: RegExp;
  getAgentStates: () => Record<string, any>;
  agentStatsHistory: Record<string, any>;
  cachedContainerTargets: Map<string, any>;
  clampLogTail: (...args: any[]) => number;
  clearedLogAgents: Set<string>;
  computeAgentUptimeSeconds: (...args: any[]) => number;
  execDockerLogsAsync: (...args: any[]) => Promise<any>;
  generateAgentPoint: (...args: any[]) => any;
  getAgentConfigData: (agentId: string, formatVersion?: string) => any;
  getAgentImageForVersion: (...args: any[]) => any;
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  handleSaveAgentConfig: express.RequestHandler;
  hasDockerControlChannel: () => boolean;
  loadClawdockPersistence: () => any;
  mergeDockerLogStreams: (...args: any[]) => any;
  resolveAgentContainerTarget: (...args: any[]) => any;
  resolveDockerSocketPath: () => string;
  sanitizePicoClawRuntimeFilesBeforeStartServer: () => void;
  savePersistentState: () => void;
  syncOpenClawGatewayConfig: (...args: any[]) => any;
  getSystemUpdatesStore: () => any[];
  queryDockerContainerStats?: (target: string) => Promise<AgentTelemetryPoint | null>;
}

export function createAgentsRouter(deps: AgentsRouterDeps): Router {
  const {
    AGENT_CONTAINER_MAPPING,
    ALLOWED_LOG_AGENT_IDS,
    SAFE_CONTAINER_REF_RE,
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
  } = deps;
  const router = express.Router();

router.get('/api/agents/all/configs', (_req, res) => {
  const ids = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
  const allConfigs: Record<string, any> = {};
  for (const id of ids) {
    try {
      allConfigs[id] = getAgentConfigData(id);
    } catch {}
  }
  res.json({ success: true, configs: allConfigs });
});

router.get('/api/agents/all/config', (_req, res) => {
  const ids = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
  const allConfigs: Record<string, any> = {};
  for (const id of ids) {
    try {
      allConfigs[id] = getAgentConfigData(id);
    } catch {}
  }
  res.json({ success: true, configs: allConfigs });
});

// Fetch live configuration and native config file from agent container volume/filesystem
router.get('/api/agents/:id/config', (req, res) => {
  try {
    const agentId = req.params.id;
    const formatVersion = (req.query.formatVersion || req.query.version) as string;
    if (agentId === 'all') {
      const ids = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
      const allConfigs: Record<string, any> = {};
      for (const id of ids) {
        try {
          allConfigs[id] = getAgentConfigData(id, formatVersion);
        } catch {}
      }
      return res.json({ success: true, configs: allConfigs });
    }
    const result = getAgentConfigData(agentId, formatVersion);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.put('/api/agents/:id/config', handleSaveAgentConfig);
router.post('/api/agents/:id/config', handleSaveAgentConfig);

// Docker exec helper endpoint to read native config file and inject into configs state
router.all(['/api/agents/:id/docker-exec-config', '/api/agents/:id/docker-exec-config/'], (req, res) => {
  try {
    const result = getAgentConfigData(req.params.id);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/agents/:id/native-diff', (req, res) => {
  const agentId = req.params.id;
  if (!isSupportedAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unsupported agentId '${agentId}'.` });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const proposedNativeContent =
    typeof body.proposedNativeContent === 'string' ? body.proposedNativeContent : '';
  if (!proposedNativeContent.trim()) {
    return res.status(400).json({
      success: false,
      error: 'proposedNativeContent must be a non-empty string.',
    });
  }

  let currentNativeContent =
    typeof body.currentNativeContent === 'string' ? body.currentNativeContent : '';
  let fileName =
    agentId === 'hermes-agent'
      ? 'config.yaml'
      : agentId === 'zeroclaw'
        ? 'config.toml'
        : agentId === 'openclaw'
          ? 'openclaw.json'
          : 'config.json';
  let filePath = '';
  let source = 'request_snapshot';

  if (!currentNativeContent) {
    try {
      const currentData = getAgentConfigData(
        agentId,
        typeof body.formatVersion === 'string' ? body.formatVersion : undefined
      );
      currentNativeContent = String(currentData?.nativeContent || '');
      if (currentData?.nativeFileName) fileName = currentData.nativeFileName;
      if (currentData?.filePath) filePath = currentData.filePath;
      if (currentData?.source) source = currentData.source;
    } catch {
      currentNativeContent = '';
    }
  }

  const diff = computeUnifiedLineDiff(currentNativeContent, proposedNativeContent);
  return res.json({
    success: true,
    agentId,
    fileName,
    filePath,
    source,
    ...diff,
    checkedAt: new Date().toISOString(),
  });
});

function getContainerConfigReadTargets(agentId: string): string[] {
  if (agentId === 'hermes-agent') {
    const hermes = resolveHermesConfigPaths();
    return Array.from(
      new Set([hermes.primaryPath, '/home/hermes-agent/config.yaml', '/home/hermes-agent/.hermes/config.yaml'])
    );
  }
  if (agentId === 'zeroclaw') {
    return ['/home/zeroclaw/config.toml', '/root/.zeroclaw/config.toml', '/home/zeroclaw/.zeroclaw/config.toml'];
  }
  if (agentId === 'openclaw') {
    return ['/home/openclaw/.openclaw/openclaw.json', '/home/openclaw/openclaw.json', '/root/.openclaw/openclaw.json'];
  }
  return ['/home/picoclaw/.picoclaw/config.json', '/root/.picoclaw/config.json', '/home/sipeed/.picoclaw/config.json'];
}

function modelMatchesExpected(persisted: string | null, expected: string): boolean {
  if (!persisted || !expected) return false;
  const p = persisted.trim().toLowerCase();
  const e = expected.trim().toLowerCase();
  if (p === e) return true;
  if (p.endsWith(`/${e}`) || e.endsWith(`/${p}`)) return true;
  return false;
}

router.post('/api/agents/:id/verify-persistence', (req, res) => {
  const agentId = req.params.id;
  if (!isSupportedAgentId(agentId)) {
    return res.status(400).json({ success: false, error: `Unsupported agentId '${agentId}'.` });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const expectedModel = typeof body.expectedModel === 'string' ? body.expectedModel.trim() : '';
  const expectedProvider = typeof body.expectedProvider === 'string' ? body.expectedProvider.trim() : '';
  const expectEveros = body.expectEveros === true;
  const expectedMcpNames: string[] = Array.isArray(body.expectedMcpNames)
    ? body.expectedMcpNames.filter((n: unknown): n is string => typeof n === 'string' && n.trim().length > 0)
    : [];

  let hostFacts: PersistenceFactsSummary = {
    parsedOk: false,
    persistedModel: null,
    persistedProvider: null,
    mcpServersFound: [],
    everosConfigured: false,
    everosTransport: null,
  };
  let hostFilePath = '';
  try {
    const hostData = getAgentConfigData(agentId);
    hostFilePath = String(hostData?.filePath || '');
    hostFacts = extractPersistenceFactsFromNative(agentId, String(hostData?.nativeContent || ''));
  } catch (err: any) {
    hostFacts = { ...hostFacts, parseError: err?.message || 'Unable to read host config' };
  }

  let containerRunning = false;
  let containerVerified = false;
  let containerName: string | null = null;
  let containerPath: string | null = null;
  let containerFacts: PersistenceFactsSummary | null = null;

  if (hasDockerControlChannel()) {
    const candidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
    for (const cName of candidates) {
      if (!isSafeContainerRef(cName)) continue;
      try {
        const running = runDockerFileSync(['inspect', '-f', '{{.State.Running}}', cName], {
          timeout: 1200,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv(),
        })
          .trim()
          .toLowerCase();
        if (running === 'true') {
          containerRunning = true;
          containerName = cName;
          break;
        } else if (running === 'false' && !containerName) {
          containerName = cName;
        }
      } catch {
        // continue checking candidate container names
      }
    }

    if (containerRunning && containerName && isSafeContainerRef(containerName)) {
      for (const targetPath of getContainerConfigReadTargets(agentId)) {
        try {
          const content = runDockerFileSync(['exec', containerName, 'cat', targetPath], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          });
          if (content && content.trim().length > 5) {
            containerPath = targetPath;
            containerFacts = extractPersistenceFactsFromNative(agentId, content);
            containerVerified = containerFacts.parsedOk;
            break;
          }
        } catch {
          // try next path candidate
        }
      }
    }
  }

  const activeFacts = containerFacts?.parsedOk ? containerFacts : hostFacts;
  const mismatchDetails: string[] = [];

  if (!activeFacts.parsedOk) {
    mismatchDetails.push(activeFacts.parseError || 'Native configuration could not be parsed.');
  } else {
    if (expectedModel && !modelMatchesExpected(activeFacts.persistedModel, expectedModel)) {
      mismatchDetails.push(
        `Expected model '${expectedModel}', found '${activeFacts.persistedModel || 'none'}'.`
      );
    }
    if (
      expectedProvider &&
      (activeFacts.persistedProvider || '').toLowerCase() !== expectedProvider.toLowerCase()
    ) {
      mismatchDetails.push(
        `Expected provider '${expectedProvider}', found '${activeFacts.persistedProvider || 'none'}'.`
      );
    }
    if (expectEveros && !activeFacts.everosConfigured) {
      mismatchDetails.push('Expected EverOS MCP configuration, but none found in persisted file.');
    }
    const foundLower = new Set(activeFacts.mcpServersFound.map((s) => s.toLowerCase()));
    for (const expectedMcp of expectedMcpNames) {
      if (!foundLower.has(expectedMcp.toLowerCase())) {
        mismatchDetails.push(`Expected MCP server '${expectedMcp}' missing from persisted file.`);
      }
    }
  }

  if (containerRunning && !containerVerified) {
    mismatchDetails.push(
      `Container ${containerName} is running, but could not read back a valid persisted config file.`
    );
  }

  const hostVerified = hostFacts.parsedOk;
  const verified = containerRunning
    ? containerVerified && mismatchDetails.length === 0
    : hostVerified && mismatchDetails.length === 0;

  return res.json({
    success: true,
    agentId,
    verified,
    hostVerified,
    hostFilePath,
    containerRunning,
    containerVerified,
    containerName,
    containerPath,
    persistedModel: activeFacts.persistedModel,
    persistedProvider: activeFacts.persistedProvider,
    mcpServersFound: activeFacts.mcpServersFound,
    everosConfigured: activeFacts.everosConfigured,
    everosTransport: activeFacts.everosTransport,
    mismatchDetails,
    checkedAt: new Date().toISOString(),
  });
});

router.get('/api/agents/:id/detect', (req, res) => {
  const agentId = req.params.id;
  const current = deps.getAgentStates()[agentId] || { status: 'stopped', containerId: '', logs: [] };
  let status = current.status;
  let runningContainer = current.containerId;
  const hasDockerSocket = hasDockerControlChannel();
  if (hasDockerSocket) {
    let candidateContainers = AGENT_CONTAINER_MAPPING[agentId] || [agentId];

    for (const cName of candidateContainers) {
      try {
        if (!isSafeContainerRef(cName)) continue;
        const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}}', cName], { timeout: 800, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() }).trim();
        if (inspectOut === 'true') {
          status = 'running';
          runningContainer = cName;
          break;
        } else if (inspectOut === 'false') {
          status = 'stopped';
          runningContainer = cName;
          break;
        }
      } catch {}
    }
  }

  const uptimeSeconds = computeAgentUptimeSeconds({
    status,
    startedAt: status === 'running' ? ((current as any).startedAt || new Date().toISOString()) : undefined,
    uptimeSeconds: (current as any).uptimeSeconds
  });

  res.json({
    agentId,
    status,
    containerId: runningContainer || current.containerId,
    uptimeSeconds,
    startedAt: status === 'running' ? ((current as any).startedAt || new Date().toISOString()) : undefined,
    detectedInDocker: status === 'running' || status === 'stopped',
    detectedLocally: true,
    timestamp: new Date().toISOString()
  });
});

// Fetch container metadata including docker image tag / version
router.get('/api/agents/:id/metadata', async (req, res) => {
  const agentId = req.params.id;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(agentId) || agentId === '__proto__' || agentId === 'constructor' || agentId === 'prototype') {
    return res.status(400).json({ success: false, error: 'Invalid agentId' });
  }
  const hasState = Object.prototype.hasOwnProperty.call(deps.getAgentStates(), agentId);
  const current: any = hasState ? deps.getAgentStates()[agentId] : {};
  let version = current.version || 'v1.0.0';
  let image = current.dockerImage || '';
  let containerId = current.containerId || '';
  let status = current.status || 'stopped';

  const hasDockerSocket = hasDockerControlChannel();
  if (hasDockerSocket) {
    const candidateContainers = Object.prototype.hasOwnProperty.call(AGENT_CONTAINER_MAPPING, agentId)
      ? AGENT_CONTAINER_MAPPING[agentId]
      : [agentId];
    for (const cName of candidateContainers) {
      if (typeof cName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(cName)) continue;
      try {
        const inspectOut = execFileSync(
          'docker',
          ['inspect', '-f', '{{.Config.Image}},{{.Id}},{{.State.Running}}', cName],
          {
            encoding: 'utf8',
            timeout: 1000,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv()
          }
        ).trim();
        if (inspectOut) {
          const [img, id, running] = inspectOut.split(',');
          image = img;
          containerId = id.slice(0, 12);
          status = running === 'true' ? 'running' : 'stopped';
          if (img.includes(':')) {
            const tag = img.split(':').pop();
            if (tag) {
              version = tag.startsWith('v') || tag.includes('.') ? (tag.startsWith('v') ? tag : `v${tag}`) : 'v1.0.0';
            }
          }
          break;
        }
      } catch {}
    }
  }

  // Update in-memory state
  if (hasState) {
    deps.getAgentStates()[agentId].version = version;
    if (image) deps.getAgentStates()[agentId].dockerImage = image;
    if (containerId) deps.getAgentStates()[agentId].containerId = containerId;
    deps.getAgentStates()[agentId].status = status;
  } else {
    deps.getAgentStates()[agentId] = {
      status,
      containerId,
      dockerImage: image || `clawdock/${agentId}:${version}`,
      version,
      logs: [`[Discovery] Created metadata state for ${agentId}`]
    };
  }

  // Also sync with deps.getSystemUpdatesStore()
  const matchingUpdate = deps.getSystemUpdatesStore().find(u => u.targetId === agentId);
  if (matchingUpdate) {
    matchingUpdate.currentVersion = version;
    if (matchingUpdate.latestVersion && matchingUpdate.latestVersion !== version) {
      matchingUpdate.status = 'update_available';
    } else {
      matchingUpdate.status = 'up_to_date';
    }
    savePersistentState();
  }

  res.json({
    success: true,
    agentId,
    version,
    image,
    containerId,
    status,
    timestamp: new Date().toISOString()
  });
});

// Fetch agent version and docker status
router.all(['/api/agents/:id/version', '/api/agents/:id/version/'], (req, res) => {
  const agentId = req.params.id;
  const current: any = deps.getAgentStates()[agentId] || { status: 'running', version: 'v1.0.0', dockerImage: `clawdock-${agentId}:latest` };
  return res.json({
    success: true,
    agentId,
    version: current.version || 'v1.0.0',
    dockerImage: current.dockerImage || `clawdock-${agentId}:latest`,
    status: current.status || 'running',
    timestamp: new Date().toISOString()
  });
});

// Execute CLI command inside agent Docker container
router.all('/api/agents/:id/exec', (req, res) => {
  const agentId = req.params.id;
  const { command, dryRun } = req.body || {};
  const isDryRun =
    dryRun === true ||
    dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';

  if (!command || typeof command !== 'string' || !command.trim()) {
    return res.status(400).json({
      success: false,
      agentId,
      error: 'A non-empty command string is required in request body.'
    });
  }

  const trimmedCmd = command.trim();
  const socketPath = resolveDockerSocketPath();
  const hasDockerSocket = hasDockerControlChannel();
  let candidateContainers = [agentId];
  if (agentId === 'openclaw') candidateContainers = ['openclaw-hub', 'openclaw-gateway', 'openclaw'];
  else if (agentId === 'zeroclaw') candidateContainers = ['zeroclaw-daemon', 'zeroclaw'];
  else if (agentId === 'picoclaw') candidateContainers = ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw'];
  else candidateContainers = ['hermes-agent-core', 'hermes-agent', agentId];

  const remediation = [
    'Verify Docker Desktop or the dockerd daemon is running on the host.',
    `Mount the Docker socket (-v /var/run/docker.sock:${socketPath}) or set DOCKER_HOST.`,
    'Send { "dryRun": true } in the request body if you want a simulated dry-run CLI preview.',
  ];

  let targetContainer = '';
  let containerRunning = false;

  if (hasDockerSocket) {
    for (const cName of candidateContainers) {
      try {
        if (!isSafeContainerRef(cName)) continue;
        const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}}', cName], {
          timeout: 1000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv()
        }).trim();
        if (inspectOut === 'true') {
          targetContainer = cName;
          containerRunning = true;
          break;
        } else if (inspectOut === 'false') {
          targetContainer = cName;
          containerRunning = false;
        }
      } catch {}
    }
  }

  // Execute in real Docker container if socket is available and container is running
  if (hasDockerSocket && targetContainer && containerRunning && SAFE_CONTAINER_REF_RE.test(targetContainer)) {
    try {
      const stdout = execFileSync('docker', ['exec', targetContainer, 'sh', '-c', trimmedCmd], {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getDockerExecEnv()
      });

      const cleanOutput = stdout.trim() || `Command executed successfully: ${trimmedCmd}`;
      if (deps.getAgentStates()[agentId]) {
        deps.getAgentStates()[agentId].logs.push(`[docker exec ${targetContainer}] $ ${trimmedCmd}\n${cleanOutput}`);
        savePersistentState();
      }

      return res.json({
        success: true,
        agentId,
        command: trimmedCmd,
        container: targetContainer,
        output: cleanOutput,
        exitCode: 0,
        simulated: false,
        dryRun: false,
        timestamp: new Date().toISOString()
      });
    } catch (e: unknown) {
      const errObj = e as { stdout?: string; stderr?: string; message?: string; status?: number };
      const errorOutput = (errObj.stdout || errObj.stderr || errObj.message || '').toString().trim();
      if (deps.getAgentStates()[agentId]) {
        deps.getAgentStates()[agentId].logs.push(`[docker exec ${targetContainer}] $ ${trimmedCmd} [FAILED]\n${errorOutput}`);
        savePersistentState();
      }

      return res.status(500).json({
        success: false,
        agentId,
        command: trimmedCmd,
        container: targetContainer,
        output: errorOutput || errObj.message || 'Docker exec failed.',
        error: errObj.message || 'Docker exec failed.',
        exitCode: errObj.status || 1,
        simulated: false,
        dryRun: false,
        timestamp: new Date().toISOString()
      });
    }
  }

  // Explicit dry-run simulation opt-in
  if (isDryRun) {
    let simulatedOutput = '';
    if (trimmedCmd === 'hermes setup' || trimmedCmd.startsWith('hermes setup')) {
      simulatedOutput = `[hermes CLI dry-run] Initializing Hermes Agent setup wizard...\n[hermes CLI dry-run] Verifying LLM provider configurations and MoA aggregator...\n[hermes CLI dry-run] Setup preview completed.`;
    } else if (trimmedCmd.startsWith('hermes config set model')) {
      const parts = trimmedCmd.split(' ');
      const model = parts[parts.length - 1].replace(/['"]/g, '');
      simulatedOutput = `[hermes CLI dry-run] Would configure model: ${model}`;
    } else if (trimmedCmd.startsWith('hermes config set provider')) {
      const parts = trimmedCmd.split(' ');
      const provider = parts[parts.length - 1].replace(/['"]/g, '');
      simulatedOutput = `[hermes CLI dry-run] Would configure provider: ${provider}`;
    } else if (trimmedCmd.startsWith('hermes config set')) {
      simulatedOutput = `[hermes CLI dry-run] Would update configuration key: ${trimmedCmd}`;
    } else if (trimmedCmd.startsWith('hermes config')) {
      simulatedOutput = `[hermes CLI dry-run] Preview: active model: claude-3-7-sonnet | active provider: anthropic`;
    } else {
      simulatedOutput = `[${agentId} dry-run] $ ${trimmedCmd}\nDry-run simulation completed (no container command executed).`;
    }

    if (deps.getAgentStates()[agentId]) {
      deps.getAgentStates()[agentId].logs.push(`[dry-run exec ${agentId}] $ ${trimmedCmd}\n${simulatedOutput}`);
      savePersistentState();
    }

    return res.json({
      success: true,
      agentId,
      command: trimmedCmd,
      container: targetContainer || agentId,
      output: simulatedOutput,
      exitCode: 0,
      timestamp: new Date().toISOString(),
      isSimulated: true,
      simulated: true,
      dryRun: true
    });
  }

  // Docker daemon unreachable: fail loudly with 503 + remediation
  if (!hasDockerSocket) {
    const errorMsg = `Docker control channel unavailable at ${socketPath}; cannot execute '${trimmedCmd}' inside '${agentId}' without a live container or dryRun=true.`;
    return res.status(503).json({
      success: false,
      agentId,
      command: trimmedCmd,
      container: targetContainer || agentId,
      error: errorMsg,
      remediation,
      output: '',
      exitCode: 1,
      simulated: false,
      isSimulated: false,
      dryRun: false,
      timestamp: new Date().toISOString()
    });
  }

  // Docker is connected, but the container itself is not running
  const stoppedMsg = `Container for agent '${agentId}' is not running. Start the container before executing CLI commands, or pass dryRun=true.`;
  return res.status(409).json({
    success: false,
    agentId,
    command: trimmedCmd,
    container: targetContainer || agentId,
    error: stoppedMsg,
    remediation,
    output: `[Docker Engine Error] Container ${agentId} is stopped. Cannot execute: ${trimmedCmd}`,
    exitCode: 1,
    simulated: false,
    isSimulated: false,
    dryRun: false,
    timestamp: new Date().toISOString()
  });
});

// Install agent in Docker
router.post('/api/agents/:id/install', (req, res) => {
  const agentId = req.params.id;
  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';
  const socketPath = resolveDockerSocketPath();
  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    `Ensure the Docker socket (${socketPath}) is mounted or DOCKER_HOST is configured.`,
    'Deploy the agent service via Docker Compose first, or send { "dryRun": true } to preview.',
  ];

  if (!hasDockerControlChannel()) {
    if (isDryRun) {
      const currentVersion = (deps.getAgentStates()[agentId] as { version?: string } | undefined)?.version || 'v1.0.0';
      const currentImage =
        (deps.getAgentStates()[agentId] as { dockerImage?: string } | undefined)?.dockerImage ||
        getAgentImageForVersion(agentId, currentVersion);
      return res.json({
        success: true,
        agentId,
        dockerImage: currentImage,
        version: currentVersion,
        simulated: true,
        dryRun: true,
        message: `Image ${currentImage} ready for ${agentId} (dry-run preview).`,
      });
    }
    return res.status(503).json({
      success: false,
      simulated: false,
      dryRun: false,
      error: `Docker control channel unavailable at ${socketPath}; cannot install ${agentId} without a real container runtime.`,
      remediation,
    });
  }

  const target = resolveAgentContainerTarget(agentId);
  const realContainerId = target?.isRealDocker && target?.containerId ? String(target.containerId) : '';
  if (!realContainerId) {
    return res.status(503).json({
      success: false,
      simulated: false,
      dryRun: false,
      error: `No real Docker container was created or discovered for ${agentId}. Deploy the service via Docker Compose first.`,
      remediation,
    });
  }

  const currentVersion = (deps.getAgentStates()[agentId] as { version?: string } | undefined)?.version || 'v1.0.0';
  const currentImage = (deps.getAgentStates()[agentId] as { dockerImage?: string } | undefined)?.dockerImage || getAgentImageForVersion(agentId, currentVersion);
  const installedAt = new Date().toISOString();
  deps.getAgentStates()[agentId] = {
    status: 'running',
    containerId: realContainerId,
    containerName: target.containerName || agentId,
    version: currentVersion,
    dockerImage: currentImage,
    startedAt: installedAt,
    uptimeSeconds: 0,
    logs: [
      `[Docker Engine] Bound real container ${realContainerId} (${target.containerName || agentId})`,
      `[Docker Engine] Image: ${currentImage}`,
    ]
  };
  savePersistentState();

  return res.json({
    success: true,
    message: `Bound and verified ${agentId} container ${realContainerId} (${currentImage})`,
    containerId: realContainerId,
    containerName: target.containerName || agentId,
    dockerImage: currentImage,
    version: currentVersion,
    status: 'running',
    startedAt: installedAt,
    uptimeSeconds: 0
  });
});

router.post('/api/agents/:id/start', (req, res) => {
  const agentId = req.params.id;
  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';
  const socketPath = resolveDockerSocketPath();
  const hasControl = hasDockerControlChannel();
  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    `Ensure the Docker socket (${socketPath}) is mounted or DOCKER_HOST is configured.`,
    'Send { "dryRun": true } if you want to preview the start lifecycle in dry-run mode.',
  ];

  if (!deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId] = { status: 'stopped', containerId: '', logs: [] };
  }

  if (!hasControl && !isDryRun) {
    return res.status(503).json({
      success: false,
      agentId,
      status: deps.getAgentStates()[agentId].status || 'stopped',
      simulated: false,
      dryRun: false,
      error: `Docker control channel unavailable at ${socketPath}; cannot start container for '${agentId}'.`,
      remediation,
    });
  }

  if (agentId === 'openclaw') {
    const persistGw = loadClawdockPersistence()?.gateway || loadClawdockPersistence()?.configs?.openclaw?.gateway;
    syncOpenClawGatewayConfig({
      mode: (typeof persistGw?.mode === 'string' && persistGw.mode.trim()) ? persistGw.mode.trim() : 'local',
      port: Number(persistGw?.port) || 8082,
      bind: persistGw?.bind || 'lan',
      auth: persistGw?.auth,
      restartIfNeeded: false
    });
  } else if (agentId === 'picoclaw') {
    sanitizePicoClawRuntimeFilesBeforeStartServer();
  }

  let startedTarget = '';
  if (hasControl) {
    const candidates = [
      deps.getAgentStates()[agentId].containerName,
      deps.getAgentStates()[agentId].containerId,
      ...(AGENT_CONTAINER_MAPPING[agentId] || [agentId]),
    ].filter((v): v is string => Boolean(v && !String(v).startsWith('c_')));
    for (const target of candidates) {
      if (!isSafeContainerRef(target)) continue;
      try {
        runDockerFileSync(['start', target], { timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
        deps.getAgentStates()[agentId].containerId = target;
        startedTarget = target;
        break;
      } catch {}
    }

    if (!startedTarget && !isDryRun) {
      return res.status(503).json({
        success: false,
        agentId,
        status: deps.getAgentStates()[agentId].status || 'stopped',
        simulated: false,
        dryRun: false,
        error: `No matching Docker container could be started for '${agentId}'.`,
        remediation,
      });
    }
  }

  const wasRunning = deps.getAgentStates()[agentId].status === 'running';
  if (!wasRunning || !deps.getAgentStates()[agentId].startedAt) {
    deps.getAgentStates()[agentId].startedAt = new Date().toISOString();
  }
  deps.getAgentStates()[agentId].status = 'running';
  deps.getAgentStates()[agentId].uptimeSeconds = computeAgentUptimeSeconds(deps.getAgentStates()[agentId]);
  deps.getAgentStates()[agentId].logs.push(
    startedTarget
      ? `[${new Date().toLocaleTimeString()}] Docker container ${startedTarget} started via ${socketPath}.`
      : `[${new Date().toLocaleTimeString()}] [dry-run] Simulated container start for ${agentId}.`
  );
  savePersistentState();
  return res.json({
    success: true,
    status: 'running',
    action: 'started',
    containerId: startedTarget || deps.getAgentStates()[agentId].containerId,
    simulated: !startedTarget && isDryRun,
    dryRun: !startedTarget && isDryRun,
    startedAt: deps.getAgentStates()[agentId].startedAt,
    uptimeSeconds: deps.getAgentStates()[agentId].uptimeSeconds
  });
});

// Restart agent container (or start if stopped)
router.post('/api/agents/:id/restart', (req, res) => {
  const agentId = req.params.id;
  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';
  const socketPath = resolveDockerSocketPath();
  const hasControl = hasDockerControlChannel();
  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    `Ensure the Docker socket (${socketPath}) is mounted or DOCKER_HOST is configured.`,
    'Send { "dryRun": true } to preview the restart flow without a live Docker daemon.',
  ];

  if (!deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId] = { status: 'stopped', containerId: '', logs: [] };
  }

  if (!hasControl && !isDryRun) {
    return res.status(503).json({
      success: false,
      agentId,
      status: deps.getAgentStates()[agentId].status || 'stopped',
      containerRestarted: false,
      simulated: false,
      dryRun: false,
      error: `Docker control channel unavailable at ${socketPath}; cannot restart container for '${agentId}'.`,
      remediation,
      containerId: deps.getAgentStates()[agentId].containerId,
    });
  }

  if (agentId === 'openclaw') {
    const persistGw = loadClawdockPersistence()?.gateway || loadClawdockPersistence()?.configs?.openclaw?.gateway;
    syncOpenClawGatewayConfig({
      mode: (typeof persistGw?.mode === 'string' && persistGw.mode.trim()) ? persistGw.mode.trim() : 'local',
      port: Number(persistGw?.port) || 8082,
      bind: persistGw?.bind || 'lan',
      auth: persistGw?.auth,
      restartIfNeeded: false
    });
  } else if (agentId === 'picoclaw') {
    sanitizePicoClawRuntimeFilesBeforeStartServer();
  }

  const prevStatus = deps.getAgentStates()[agentId].status || 'stopped';
  let wasStopped = prevStatus === 'stopped';
  let containerRestarted = false;
  let restartedContainerName = '';

  if (hasControl) {
    const rawId = deps.getAgentStates()[agentId].containerId;
    const validId = rawId && !rawId.startsWith('c_') ? rawId : undefined;
    const candidateSet = new Set<string>(
      [
        deps.getAgentStates()[agentId].containerName,
        validId,
        ...(AGENT_CONTAINER_MAPPING[agentId] || [agentId]),
        agentId
      ].filter((v): v is string => Boolean(v && v.trim()))
    );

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

    for (const target of Array.from(candidateSet)) {
      if (!isSafeContainerRef(target)) continue;
      try {
        const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.Id}},{{.Name}}', target], {
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: getDockerExecEnv()
        }).trim();
        if (!inspectOut) continue;
        const [runningStr, fullId, rawName] = inspectOut.split(',');
        const targetRunning = runningStr === 'true';
        wasStopped = !targetRunning;
        const resolvedName = (rawName || target).replace(/^\//, '') || target;
        if (!isSafeContainerRef(resolvedName)) continue;
        const args = targetRunning ? ['restart', '-t', '5', resolvedName] : ['start', resolvedName];
        runDockerFileSync(args, { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], env: getDockerExecEnv() });
        deps.getAgentStates()[agentId].containerId = (fullId || target).slice(0, 12);
        deps.getAgentStates()[agentId].containerName = resolvedName;
        deps.getAgentStates()[agentId].logs.push(`[${new Date().toLocaleTimeString()}] [Docker Engine] Executed docker ${args.join(' ')} via ${socketPath}.`);
        containerRestarted = true;
        restartedContainerName = resolvedName;
        break;
      } catch {}
    }

    if (!containerRestarted && !isDryRun) {
      deps.getAgentStates()[agentId].status = prevStatus;
      savePersistentState();
      return res.status(503).json({
        success: false,
        agentId,
        status: prevStatus,
        containerRestarted: false,
        simulated: false,
        dryRun: false,
        containerName: deps.getAgentStates()[agentId].containerName,
        containerId: deps.getAgentStates()[agentId].containerId,
        error: `No matching Docker container could be restarted for '${agentId}'.`,
        remediation,
      });
    }
  }

  deps.getAgentStates()[agentId].status = 'restarting';
  deps.getAgentStates()[agentId].startedAt = undefined;
  deps.getAgentStates()[agentId].uptimeSeconds = 0;
  deps.getAgentStates()[agentId].logs.push(
    wasStopped
      ? `[${new Date().toLocaleTimeString()}] [Docker Engine] Starting container ${restartedContainerName || agentId}...`
      : `[${new Date().toLocaleTimeString()}] [Docker Engine] Restarting container ${restartedContainerName || agentId}...`
  );

  setTimeout(() => {
    if (deps.getAgentStates()[agentId]) {
      deps.getAgentStates()[agentId].status = 'running';
      deps.getAgentStates()[agentId].startedAt = new Date().toISOString();
      deps.getAgentStates()[agentId].uptimeSeconds = 0;
      deps.getAgentStates()[agentId].logs.push(
        containerRestarted
          ? `[${new Date().toLocaleTimeString()}] [Docker Engine] Container ${restartedContainerName || agentId} restarted successfully.`
          : `[${new Date().toLocaleTimeString()}] [dry-run] Simulated restart completed for ${agentId}.`
      );
      savePersistentState();
    }
  }, 700);

  savePersistentState();
  return res.json({
    success: true,
    status: 'running',
    action: wasStopped ? 'started' : 'restarted',
    containerRestarted,
    simulated: !containerRestarted && isDryRun,
    dryRun: !containerRestarted && isDryRun,
    containerName: restartedContainerName || deps.getAgentStates()[agentId].containerName,
    message: containerRestarted
      ? (wasStopped ? `Started container ${restartedContainerName}` : `Restarted container ${restartedContainerName}`)
      : (wasStopped ? `Started container for ${agentId} (dry-run)` : `Restarted container for ${agentId} (dry-run)`),
    containerId: deps.getAgentStates()[agentId].containerId
  });
});

// Run doctor fix for agent (e.g. OpenClaw state database schema migration and gateway restart)
router.all(['/api/agents/:id/doctor-fix', '/api/agents/:id/doctor-fix/'], (req, res) => {
  if (req.params.id !== 'openclaw') {
    return res.status(400).json({ success: false, error: 'Doctor fix is only supported for OpenClaw.' });
  }
  return res.status(409).json({ success: false, error: 'Use OpenClaw Native configuration > OpenClaw doctor to review and approve the repair with the Python backend.' });
});

// Bulk restart all agent containers
router.post('/api/containers/restart-all', (req, res) => {
  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';
  const socketPath = resolveDockerSocketPath();
  const hasControl = hasDockerControlChannel();
  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    `Ensure the Docker socket (${socketPath}) is mounted or DOCKER_HOST is configured.`,
    'Send { "dryRun": true } to preview a fleet restart without a live Docker daemon.',
  ];

  const agentIds = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
  if (!hasControl && !isDryRun) {
    return res.status(503).json({
      success: false,
      simulated: false,
      dryRun: false,
      count: agentIds.length,
      results: agentIds.map((id) => ({
        agentId: id,
        success: false,
        simulated: false,
        dryRun: false,
        error: `Docker control channel unavailable at ${socketPath}.`,
      })),
      error: `Docker control channel unavailable at ${socketPath}; cannot restart containers.`,
      remediation,
      message: `Docker control channel unavailable at ${socketPath}.`,
    });
  }

  const results = agentIds.map(id => {
    if (!hasControl && isDryRun) {
      return {
        agentId: id,
        success: true,
        status: deps.getAgentStates()[id]?.status || 'stopped',
        action: 'restarted',
        simulated: true,
        dryRun: true,
        message: `[dry-run] Would restart container for ${id}.`,
      };
    }
    const candidates = [deps.getAgentStates()[id]?.containerName, deps.getAgentStates()[id]?.containerId, ...AGENT_CONTAINER_MAPPING[id]]
      .filter((value): value is string => Boolean(value && !value.startsWith('c_')));
    let lastError = 'Container not found.';
    for (const target of candidates) {
      if (!isSafeContainerRef(target)) continue;
      try {
        execFileSync('docker', ['restart', '-t', '5', target],
          { timeout: 15000, env: getDockerExecEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        if (deps.getAgentStates()[id]) {
          deps.getAgentStates()[id].status = 'running';
          deps.getAgentStates()[id].containerId = target;
          deps.getAgentStates()[id].logs.push(`[${new Date().toLocaleTimeString()}] [Docker Engine] Container restarted.`);
        }
        return { agentId: id, success: true, status: 'running', action: 'restarted', simulated: false, dryRun: false };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Docker restart failed.';
      }
    }
    return { agentId: id, success: false, simulated: false, dryRun: false, error: lastError };
  });
  savePersistentState();
  const success = results.every(result => result.success);
  const statusCode = success || isDryRun ? 200 : 503;
  return res.status(statusCode).json({
    success,
    simulated: !hasControl && isDryRun,
    dryRun: !hasControl && isDryRun,
    count: results.length,
    results,
    ...(success ? {} : { remediation, error: 'One or more containers could not be restarted.' }),
    message: success
      ? isDryRun && !hasControl
        ? 'All containers restart previewed in dry-run mode.'
        : 'All containers restarted.'
      : 'One or more containers could not be restarted.',
  });
});

// Stop agent
router.post('/api/agents/:id/stop', (req, res) => {
  const agentId = req.params.id;
  const isDryRun =
    req.body?.dryRun === true ||
    req.body?.dryRun === 'true' ||
    req.query.dryRun === 'true' ||
    req.query.dryRun === '1';
  const socketPath = resolveDockerSocketPath();
  const hasControl = hasDockerControlChannel();
  const remediation = [
    'Start Docker Desktop or the dockerd daemon on the host.',
    `Ensure the Docker socket (${socketPath}) is mounted or DOCKER_HOST is configured.`,
    'Send { "dryRun": true } to preview stopping the container without a live Docker daemon.',
  ];

  if (!hasControl && !isDryRun) {
    return res.status(503).json({
      success: false,
      agentId,
      status: deps.getAgentStates()[agentId]?.status || 'stopped',
      simulated: false,
      dryRun: false,
      error: `Docker control channel unavailable at ${socketPath}; cannot stop container for '${agentId}'.`,
      remediation,
    });
  }

  let stoppedTarget = '';
  if (hasControl) {
    const state = deps.getAgentStates()[agentId];
    const candidates = [state?.containerName, state?.containerId, ...(AGENT_CONTAINER_MAPPING[agentId] || [agentId])]
      .filter((v): v is string => Boolean(v && !String(v).startsWith('c_')));
    for (const target of candidates) {
      if (!isSafeContainerRef(target)) continue;
      try {
        runDockerFileSync(['stop', target], { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() });
        stoppedTarget = target;
        break;
      } catch {}
    }

    if (!stoppedTarget && !isDryRun) {
      return res.status(503).json({
        success: false,
        agentId,
        status: deps.getAgentStates()[agentId]?.status || 'stopped',
        simulated: false,
        dryRun: false,
        error: `No matching Docker container could be stopped for '${agentId}'.`,
        remediation,
      });
    }
  }

  if (deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId].status = 'stopped';
    deps.getAgentStates()[agentId].startedAt = undefined;
    deps.getAgentStates()[agentId].uptimeSeconds = 0;
    deps.getAgentStates()[agentId].logs.push(
      stoppedTarget
        ? `[${new Date().toLocaleTimeString()}] Received SIGTERM. Container ${stoppedTarget} stopped gracefully.`
        : `[${new Date().toLocaleTimeString()}] [dry-run] Simulated SIGTERM stop for ${agentId}.`
    );
    savePersistentState();
  }
  return res.json({
    success: true,
    status: 'stopped',
    uptimeSeconds: 0,
    simulated: !stoppedTarget && isDryRun,
    dryRun: !stoppedTarget && isDryRun,
  });
});

router.get(['/api/agents/:id/logs', '/api/agents/:id/logs/', '/api/agents/logs', '/api/logs'], async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const requestedId = typeof req.params.id === 'string'
    ? req.params.id
    : typeof req.query.agentId === 'string'
    ? req.query.agentId
    : '';
  const agentId = requestedId || 'hermes-agent';
  if (!ALLOWED_LOG_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agentId' });
  }

  const tail = clampLogTail(req.query.tail, 200, 1000);
  const current = deps.getAgentStates()[agentId];
  const cachedTarget = cachedContainerTargets.get(agentId);
  const nowMs = Date.now();
  const resolved = cachedTarget && cachedTarget.expiresAt > nowMs
    ? cachedTarget.value
    : (() => {
        const fresh = resolveAgentContainerTarget(agentId);
        cachedContainerTargets.set(agentId, { expiresAt: nowMs + 10000, value: fresh });
        return fresh;
      })();
  const commandDisplay = `docker logs -f -t ${resolved.target || resolved.containerId || resolved.containerName || agentId}`;

  if (resolved.isRealDocker && resolved.target && SAFE_CONTAINER_REF_RE.test(resolved.target)) {
    const dockerRun = await execDockerLogsAsync(resolved.target, tail, 4000);
    if (dockerRun.ok) {
      const dockerLines = mergeDockerLogStreams(dockerRun.stdout, dockerRun.stderr, tail);
      return res.json({
        success: true,
        agentId,
        containerId: resolved.containerId,
        containerName: resolved.containerName,
        command: commandDisplay,
        source: 'docker_logs',
        logs: dockerLines,
      });
    }
    cachedContainerTargets.delete(agentId);
  }

  let logs: string[] = current && Array.isArray(current.logs) ? [...current.logs] : [];
  if (logs.length === 0 && !clearedLogAgents.has(agentId)) {
    const isoNow = new Date().toISOString();
    if (agentId === 'hermes-agent') {
      logs = [
        `${isoNow} [Hermes Core] Initializing Nous Hermes 3.11 Runtime in Docker...`,
        `${isoNow} [Hermes Core] Mounting workspace volume at /workspace`,
        `${isoNow} [Hermes Core] SKILL.md specification engine loaded (9 skills active)`,
        `${isoNow} [Hermes Core] Channel listener: Telegram polling active [@developer, @admin]`,
        `${isoNow} [Hermes Core] Ready for autonomous tasks on port 8080`,
      ];
    } else if (agentId === 'zeroclaw') {
      logs = [
        `${isoNow} [ZeroClaw Daemon] Tokio runtime initialized (<15MB footprint)`,
        `${isoNow} [ZeroClaw Daemon] Local state loaded at /var/zeroclaw/config.toml`,
        `${isoNow} [ZeroClaw Daemon] Ready on port 8081`,
      ];
    } else if (agentId === 'openclaw') {
      logs = [
        `${isoNow} [OpenClaw Hub] Gateway server listening on 0.0.0.0:8082`,
        `${isoNow} [OpenClaw Hub] SQLite database connected at /home/openclaw/state/openclaw.sqlite`,
      ];
    } else if (agentId === 'picoclaw') {
      logs = [
        `${isoNow} [PicoClaw Edge] Sipeed Go engine initialized (Memory: 9.4MB)`,
        `${isoNow} [PicoClaw Edge] WebUI Gateway listening on 0.0.0.0:8083`,
      ];
    }
    if (deps.getAgentStates()[agentId]) {
      deps.getAgentStates()[agentId].logs = [...logs];
    }
  }

  return res.json({
    success: true,
    agentId,
    containerId: resolved.containerId,
    containerName: resolved.containerName,
    command: commandDisplay,
    source: 'buffer',
    logs: logs.slice(-tail),
  });
});

// Live SSE Docker logs stream (`docker logs -f -t --tail <N> <container-id>`)
router.get(['/api/agents/:id/logs/stream', '/api/agents/:id/logs/stream/'], (req, res) => {
  const agentId = typeof req.params.id === 'string' ? req.params.id : 'hermes-agent';
  if (!ALLOWED_LOG_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agentId' });
  }

  const tail = clampLogTail(req.query.tail, 100, 500);
  const resolved = resolveAgentContainerTarget(agentId);
  const commandDisplay = `docker logs -f -t ${resolved.target || resolved.containerId || resolved.containerName || agentId}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let child: ReturnType<typeof spawn> | null = null;
  let killTimeout: NodeJS.Timeout | null = null;
  let pollInterval: NodeJS.Timeout | null = null;

  const sendSse = (event: string, data: Record<string, any>) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  const heartbeat = setInterval(() => {
    if (closed || res.writableEnded) return;
    try {
      res.write(': keepalive\n\n');
    } catch {}
  }, 15000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
    if (killTimeout) {
      clearTimeout(killTimeout);
      killTimeout = null;
    }
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {}
      killTimeout = setTimeout(() => {
        if (child && !child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      }, 1000);
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);

  sendSse('meta', {
    agentId,
    containerId: resolved.containerId,
    containerName: resolved.containerName,
    command: commandDisplay,
    source: resolved.isRealDocker ? 'docker_logs' : 'buffer',
  });

  if (resolved.isRealDocker && resolved.target && SAFE_CONTAINER_REF_RE.test(resolved.target)) {
    try {
      child = spawn(
        'docker',
        ['logs', '-f', '-t', '--tail', String(tail), resolved.target],
        { stdio: ['ignore', 'pipe', 'pipe'], env: getDockerExecEnv() }
      );

      const attachLineStream = (streamObj: NodeJS.ReadableStream | null, streamName: 'stdout' | 'stderr') => {
        if (!streamObj) return;
        let remainder = '';
        streamObj.on('data', (chunk: Buffer | string) => {
          if (closed) return;
          remainder += chunk.toString('utf8');
          const parts = remainder.split(/\r?\n/);
          remainder = parts.pop() || '';
          for (const line of parts) {
            if (line.length > 0) {
              sendSse('log', { line, stream: streamName });
            }
          }
        });
        streamObj.on('end', () => {
          if (!closed && remainder.length > 0) {
            sendSse('log', { line: remainder, stream: streamName });
            remainder = '';
          }
        });
      };

      attachLineStream(child.stdout, 'stdout');
      attachLineStream(child.stderr, 'stderr');

      child.on('error', (err) => {
        sendSse('stream_error', { error: err?.message || 'Docker log stream error' });
        cleanup();
        if (!res.writableEnded) res.end();
      });

      child.on('close', (code) => {
        sendSse('end', { code: code ?? 0 });
        cleanup();
        if (!res.writableEnded) res.end();
      });
      return;
    } catch (err: any) {
      sendSse('stream_error', { error: err?.message || 'Unable to start docker logs -f -t' });
    }
  }

  // Fallback buffer SSE mode when Docker control socket isn't attached in sandbox
  const initialLogs = (deps.getAgentStates()[agentId]?.logs || []).slice(-tail);
  for (const line of initialLogs) {
    sendSse('log', { line, stream: 'buffer' });
  }
  let seenLength = deps.getAgentStates()[agentId]?.logs?.length || 0;
  let lastTailLine = initialLogs[initialLogs.length - 1] || '';

  pollInterval = setInterval(() => {
    if (closed) return;
    const currentLogs = deps.getAgentStates()[agentId]?.logs || [];
    if (currentLogs.length < seenLength) {
      seenLength = 0;
      lastTailLine = '';
    }
    if (currentLogs.length > seenLength) {
      const fresh = currentLogs.slice(seenLength);
      for (const line of fresh) {
        sendSse('log', { line, stream: 'buffer' });
        lastTailLine = line;
      }
      seenLength = currentLogs.length;
    } else if (currentLogs.length > 0 && currentLogs[currentLogs.length - 1] !== lastTailLine) {
      lastTailLine = currentLogs[currentLogs.length - 1];
      sendSse('log', { line: lastTailLine, stream: 'buffer' });
    }
  }, 2000);
});

// Clear agent container logs
router.delete(['/api/agents/:id/logs', '/api/agents/:id/logs/', '/api/agents/logs', '/api/logs'], (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const agentId = req.params.id || (req.query.agentId as string) || 'hermes-agent';
  if (!ALLOWED_LOG_AGENT_IDS.has(agentId)) {
    return res.status(400).json({ success: false, error: 'Unsupported agentId' });
  }
  clearedLogAgents.add(agentId);
  if (deps.getAgentStates()[agentId]) {
    deps.getAgentStates()[agentId].logs = [];
  }
  res.json({ success: true, message: `Logs cleared for agent ${agentId}`, logs: [] });
});

const buildAgentMetricsSnapshotAsync = async (agentId: string) => {
  const current = deps.getAgentStates()[agentId] || { status: 'stopped', containerId: '' };
  const status = current.status || 'stopped';
  const queryStats = deps.queryDockerContainerStats || queryDockerContainerStats;

  let livePoint: AgentTelemetryPoint | null = null;
  if (status === 'running' && hasDockerControlChannel()) {
    try {
      const targetInfo = resolveAgentContainerTarget(agentId);
      const ref =
        targetInfo?.isRealDocker && targetInfo?.target
          ? targetInfo.target
          : current.containerName || current.containerId || '';
      if (ref && isSafeContainerRef(String(ref))) {
        livePoint = await queryStats(String(ref));
      }
    } catch {
      livePoint = null;
    }
  }

  const candidatePoint = livePoint || generateAgentPoint(agentId, status);
  if (!agentStatsHistory[agentId]) {
    agentStatsHistory[agentId] = [];
  }
  if (candidatePoint && candidatePoint.available !== false) {
    agentStatsHistory[agentId].push(candidatePoint);
    if (agentStatsHistory[agentId].length > 24) {
      agentStatsHistory[agentId].shift();
    }
  }

  const history = agentStatsHistory[agentId];
  const latest = livePoint || history[history.length - 1] || candidatePoint;
  const available = latest?.available !== false && typeof latest?.cpu === 'number';

  return {
    success: true,
    agentId,
    status,
    containerId: current.containerId || '',
    available,
    reason: available ? undefined : latest?.reason || (status !== 'running' ? 'Agent offline' : 'Docker stats unavailable'),
    cpuUsagePct: available ? latest.cpu : null,
    memoryUsageMb: available ? latest.memoryMb ?? null : null,
    memoryUsagePct: available ? latest.memoryPct ?? null : null,
    timestamp: latest?.time ?? new Date().toLocaleTimeString(),
    history: history || [],
  };
};

router.get(
  ['/api/agents/:id/metrics/stream', '/api/agents/:id/stats/stream', '/api/agents/:id/resources/stream'],
  (req, res) => {
    const agentId = req.params.id;
    if (!agentId || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(agentId)) {
      return res.status(400).json({ success: false, error: 'Invalid agentId' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    let closed = false;
    let sampling = false;
    let sentRetry = false;
    const writeEvent = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      try {
        const prefix = sentRetry ? '' : 'retry: 2500\n\n';
        sentRetry = true;
        res.write(`${prefix}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // Socket may already be closed
      }
    };

    const pushSample = async () => {
      if (closed || res.writableEnded || sampling) return;
      sampling = true;
      try {
        const snapshot = await buildAgentMetricsSnapshotAsync(agentId);
        writeEvent('metrics', snapshot);
      } catch {
        // Ignore transient sample error
      } finally {
        sampling = false;
      }
    };

    void pushSample();

    const interval = setInterval(() => {
      void pushSample();
    }, 2500);

    const keepalive = setInterval(() => {
      if (closed || res.writableEnded) return;
      try {
        res.write(': keepalive\n\n');
      } catch {}
    }, 15000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(interval);
      clearInterval(keepalive);
    };

    req.on('close', cleanup);
    req.on('end', cleanup);
    res.on('close', cleanup);
  }
);

router.all(['/api/agents/:id/stats', '/api/agents/:id/stats/', '/api/agents/:id/resources', '/api/agents/:id/resources/', '/api/agents/:id/metrics', '/api/agents/:id/metrics/'], async (req, res) => {
  try {
    const snapshot = await buildAgentMetricsSnapshotAsync(req.params.id);
    res.json(snapshot);
  } catch (err: any) {
    console.error(`[Server Error] Exception in GET /api/agents/:id/stats:`, err);
    res.status(500).json({ success: false, error: err.message || 'Internal Server Error' });
  }
});

router.post('/api/agents/:id/rollback', async (req, res) => {
  const { id } = req.params;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawTag = typeof body.tag === 'string' ? body.tag.trim() : '';
  const rawVersion = typeof body.version === 'string' ? body.version.trim() : '';
  const version = rawVersion || rawTag;
  const tag = rawTag || rawVersion;
  const dryRun = body.dryRun === true;

  if (!Object.prototype.hasOwnProperty.call(deps.getAgentStates(), id)) {
    return res.status(404).json({ success: false, message: 'Agent not found' });
  }
  if (!tag || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tag) || !version || version.length > 64 || /[\r\n\0]/.test(version)) {
    return res.status(400).json({ success: false, message: 'Valid version and image tag are required' });
  }

  const agent = deps.getAgentStates()[id];
  const baseImage = String(agent.dockerImage || `ghcr.io/silverraindog/clawdock-${id}:latest`).split(':')[0];
  const targetImage = `${baseImage}:${tag}`;
  const targetInfo = resolveAgentContainerTarget(id);
  const containerRef =
    targetInfo?.isRealDocker && targetInfo?.target
      ? String(targetInfo.target)
      : String(agent.containerName || agent.containerId || id);

  if (dryRun) {
    return res.json({
      success: true,
      dryRun: true,
      agentId: id,
      version,
      tag,
      targetImage,
      containerRef,
      commands: [`docker pull ${targetImage}`, `docker restart ${containerRef}`],
      message: `Dry-run verified: ready to roll back ${id} to ${targetImage}`,
      timestamp: new Date().toISOString(),
    });
  }

  if (!hasDockerControlChannel()) {
    return res.status(503).json({
      success: false,
      liveDocker: false,
      agentId: id,
      targetImage,
      detail: 'Docker control channel unavailable; connect docker socket or run with dryRun=true.',
    });
  }

  const prevStatus = agent.status;
  agent.status = 'restarting';
  agent.logs.push(`[Rollback] Initiating rollback to version ${version} (Image: ${targetImage})...`);

  try {
    await execFileAsync('docker', ['pull', targetImage], {
      timeout: 90000,
      env: getDockerExecEnv(),
    });

    let restarted = false;
    if (containerRef && isSafeContainerRef(containerRef)) {
      try {
        await execFileAsync('docker', ['restart', containerRef], {
          timeout: 30000,
          env: getDockerExecEnv(),
        });
        restarted = true;
      } catch (restartErr: any) {
        agent.logs.push(`[Rollback Warning] Image pulled, container restart failed: ${restartErr?.message || 'error'}`);
      }
    }

    agent.status = restarted ? 'running' : prevStatus;
    agent.version = version;
    agent.dockerImage = targetImage;
    agent.logs.push(`[Rollback] Rolled back ${id} to ${targetImage} (${version}).`);
    savePersistentState();

    return res.json({
      success: true,
      liveDocker: true,
      restarted,
      agentId: id,
      version,
      tag,
      targetImage,
      message: `Rollback to ${targetImage} complete${restarted ? ' and container restarted' : ''}`,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    agent.status = prevStatus;
    const errText = err?.stderr?.toString()?.trim() || err?.message || 'docker pull failed';
    agent.logs.push(`[Rollback Error] ${errText}`);
    return res.status(502).json({
      success: false,
      agentId: id,
      targetImage,
      detail: errText,
    });
  }
});

// ==========================
// Fleet Config Drift & Cross-Agent Batch Apply
// ==========================
const FLEET_AGENT_IDS = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const;
const FLEET_SHARED_FIELDS = ['everosUrl', 'provider', 'sandboxMode', 'webhookAlerts', 'timeoutSeconds'] as const;
type FleetSharedField = (typeof FLEET_SHARED_FIELDS)[number];

interface FleetSharedValues {
  everosUrl: string;
  provider: string;
  sandboxMode: boolean;
  webhookAlerts: boolean;
  timeoutSeconds: number;
}

function extractFleetSharedValues(rawCfg: any): FleetSharedValues {
  const cfg = rawCfg && typeof rawCfg === 'object' ? (rawCfg.config && typeof rawCfg.config === 'object' ? rawCfg.config : rawCfg) : {};
  const everosUrl = String(
    cfg.everos?.baseUrl || cfg.everos?.url || cfg.everosBaseUrl || 'http://everos:8888'
  ).trim();
  const provider = String(cfg.model?.provider || cfg.provider || 'openrouter').trim().toLowerCase() || 'openrouter';
  const rawSandbox = cfg.security?.sandboxMode ?? cfg.sandboxMode ?? cfg.security?.restrictToWorkspace;
  const sandboxMode = typeof rawSandbox === 'boolean' ? rawSandbox : true;
  const rawAlerts = cfg.monitoring?.webhookAlerts ?? cfg.webhookAlerts;
  const webhookAlerts = typeof rawAlerts === 'boolean' ? rawAlerts : false;
  const rawTimeout = Number(cfg.model?.timeoutSeconds ?? cfg.timeoutSeconds ?? 60);
  const timeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout >= 5 && rawTimeout <= 600 ? Math.round(rawTimeout) : 60;
  return { everosUrl, provider, sandboxMode, webhookAlerts, timeoutSeconds };
}

function applyFleetSharedPatch(existingCfg: any, patch: Partial<FleetSharedValues>): any {
  const next = existingCfg && typeof existingCfg === 'object' ? JSON.parse(JSON.stringify(existingCfg)) : {};
  if (typeof patch.everosUrl === 'string' && patch.everosUrl.trim()) {
    next.everos = { ...(next.everos && typeof next.everos === 'object' ? next.everos : {}), baseUrl: patch.everosUrl.trim() };
    next.everosBaseUrl = patch.everosUrl.trim();
  }
  if (typeof patch.provider === 'string' && patch.provider.trim()) {
    const p = patch.provider.trim().toLowerCase();
    next.model = { ...(next.model && typeof next.model === 'object' ? next.model : {}), provider: p };
    next.provider = p;
  }
  if (typeof patch.sandboxMode === 'boolean') {
    next.security = {
      ...(next.security && typeof next.security === 'object' ? next.security : {}),
      sandboxMode: patch.sandboxMode,
      restrictToWorkspace: patch.sandboxMode,
    };
    next.sandboxMode = patch.sandboxMode;
  }
  if (typeof patch.webhookAlerts === 'boolean') {
    next.monitoring = {
      ...(next.monitoring && typeof next.monitoring === 'object' ? next.monitoring : {}),
      webhookAlerts: patch.webhookAlerts,
    };
    next.webhookAlerts = patch.webhookAlerts;
  }
  if (typeof patch.timeoutSeconds === 'number' && Number.isFinite(patch.timeoutSeconds)) {
    const t = Math.max(5, Math.min(600, Math.round(patch.timeoutSeconds)));
    next.model = { ...(next.model && typeof next.model === 'object' ? next.model : {}), timeoutSeconds: t };
    next.timeoutSeconds = t;
  }
  return next;
}

function computeMajorityValue<T extends string | boolean | number>(values: T[], fallback: T): T {
  const counts = new Map<string, { val: T; count: number }>();
  for (const v of values) {
    const k = String(v);
    const cur = counts.get(k);
    if (cur) cur.count += 1;
    else counts.set(k, { val: v, count: 1 });
  }
  let best: { val: T; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best ? best.val : fallback;
}

function sanitizeFleetPatch(input: any): Partial<FleetSharedValues> {
  const src = input && typeof input === 'object' ? input : {};
  const patch: Partial<FleetSharedValues> = {};
  if (typeof src.everosUrl === 'string' && src.everosUrl.trim()) {
    patch.everosUrl = src.everosUrl.trim().slice(0, 240);
  }
  if (typeof src.provider === 'string' && src.provider.trim()) {
    patch.provider = src.provider.trim().toLowerCase().slice(0, 64);
  }
  if (typeof src.sandboxMode === 'boolean') {
    patch.sandboxMode = src.sandboxMode;
  }
  if (typeof src.webhookAlerts === 'boolean') {
    patch.webhookAlerts = src.webhookAlerts;
  }
  if (typeof src.timeoutSeconds === 'number' && Number.isFinite(src.timeoutSeconds)) {
    patch.timeoutSeconds = Math.max(5, Math.min(600, Math.round(src.timeoutSeconds)));
  }
  return patch;
}

router.post('/api/fleet/config-drift', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const suppliedConfigs = body.configs && typeof body.configs === 'object' ? body.configs : null;
  const persisted = loadClawdockPersistence();
  const persistedConfigs = persisted?.configs && typeof persisted.configs === 'object' ? persisted.configs : {};

  const extractedByAgent: Record<string, FleetSharedValues> = {};
  for (const agentId of FLEET_AGENT_IDS) {
    let rawCfg: any = null;
    if (suppliedConfigs && suppliedConfigs[agentId]) {
      rawCfg = suppliedConfigs[agentId];
    } else if (persistedConfigs[agentId]) {
      rawCfg = persistedConfigs[agentId];
    } else {
      try {
        rawCfg = getAgentConfigData(agentId);
      } catch {
        rawCfg = {};
      }
    }
    extractedByAgent[agentId] = extractFleetSharedValues(rawCfg);
  }

  const suppliedBaseline = sanitizeFleetPatch(body.baseline);
  const allVals = Object.values(extractedByAgent);
  const baseline: FleetSharedValues = {
    everosUrl: suppliedBaseline.everosUrl ?? computeMajorityValue(allVals.map((v) => v.everosUrl), 'http://everos:8888'),
    provider: suppliedBaseline.provider ?? computeMajorityValue(allVals.map((v) => v.provider), 'openrouter'),
    sandboxMode: suppliedBaseline.sandboxMode ?? computeMajorityValue(allVals.map((v) => v.sandboxMode), true),
    webhookAlerts: suppliedBaseline.webhookAlerts ?? computeMajorityValue(allVals.map((v) => v.webhookAlerts), false),
    timeoutSeconds: suppliedBaseline.timeoutSeconds ?? computeMajorityValue(allVals.map((v) => v.timeoutSeconds), 60),
  };

  let driftedAgentsCount = 0;
  let totalDriftFields = 0;
  const agents = FLEET_AGENT_IDS.map((agentId) => {
    const values = extractedByAgent[agentId];
    const diffs: Array<{ field: FleetSharedField; actual: string | boolean | number; expected: string | boolean | number; severity: 'critical' | 'warning' }> = [];
    for (const field of FLEET_SHARED_FIELDS) {
      if (values[field] !== baseline[field]) {
        diffs.push({
          field,
          actual: values[field],
          expected: baseline[field],
          severity: field === 'sandboxMode' || field === 'everosUrl' ? 'critical' : 'warning',
        });
      }
    }
    if (diffs.length > 0) {
      driftedAgentsCount += 1;
      totalDriftFields += diffs.length;
    }
    return {
      agentId,
      inSync: diffs.length === 0,
      driftCount: diffs.length,
      values,
      diffs,
    };
  });

  res.json({
    success: true,
    checkedAt: new Date().toISOString(),
    baseline,
    driftedAgentsCount,
    totalDriftFields,
    agents,
  });
});

router.post('/api/fleet/batch-apply', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const dryRun = body.dryRun !== false;
  const rawTargets: string[] = Array.isArray(body.targetAgents)
    ? body.targetAgents.filter((id: unknown): id is string => typeof id === 'string' && FLEET_AGENT_IDS.includes(id as (typeof FLEET_AGENT_IDS)[number]))
    : [...FLEET_AGENT_IDS];
  const targetAgents = Array.from(new Set(rawTargets));
  if (targetAgents.length === 0) {
    return res.status(400).json({ success: false, error: 'At least one valid target agent is required.' });
  }
  const patch = sanitizeFleetPatch(body.patch);
  const patchKeys = Object.keys(patch) as FleetSharedField[];
  if (patchKeys.length === 0) {
    return res.status(400).json({ success: false, error: 'Provide at least one shared configuration field in patch.' });
  }

  const persisted = loadClawdockPersistence();
  const configsMap: Record<string, any> =
    persisted?.configs && typeof persisted.configs === 'object' ? { ...persisted.configs } : {};

  let appliedCount = 0;
  const results = targetAgents.map((agentId) => {
    let baseCfg = configsMap[agentId];
    if (!baseCfg || typeof baseCfg !== 'object') {
      try {
        const fetched = getAgentConfigData(agentId);
        baseCfg = fetched?.config && typeof fetched.config === 'object' ? fetched.config : {};
      } catch {
        baseCfg = {};
      }
    }
    const before = extractFleetSharedValues(baseCfg);
    const changes: Array<{ field: FleetSharedField; before: string | boolean | number; after: string | boolean | number }> = [];
    for (const field of patchKeys) {
      const nextVal = patch[field];
      if (nextVal !== undefined && before[field] !== nextVal) {
        changes.push({ field, before: before[field], after: nextVal });
      }
    }
    const changed = changes.length > 0;
    if (changed) {
      appliedCount += 1;
      if (!dryRun) {
        configsMap[agentId] = applyFleetSharedPatch(baseCfg, patch);
      }
    }
    return {
      agentId,
      changed,
      applied: changed && !dryRun,
      changes,
    };
  });

  if (!dryRun && appliedCount > 0) {
    const merged = mergePersistenceSafelyServer(persisted, { configs: configsMap }, 'fleetBatchApply');
    saveClawdockPersistenceWithMigrator(null, merged.next, 'fleetBatchApply');
    defaultAuditStore.append({
      action: 'fleet.batch_apply',
      category: 'config',
      target: targetAgents.join(','),
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      summary: `Batch-applied [${patchKeys.join(', ')}] across ${appliedCount} drifted agent(s)`,
      changedPaths: patchKeys,
    });
  }

  return res.json({
    success: true,
    dryRun,
    appliedCount,
    patch,
    results,
    checkedAt: new Date().toISOString(),
  });
});

  return router;
}
