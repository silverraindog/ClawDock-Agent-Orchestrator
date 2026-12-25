import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIGS, INITIAL_AGENTS } from '../data/defaults';
import {
  computeFleetPreflightRepairs,
  runConfigPreflight,
} from '../utils/configPreflight';
import { handleAriaTabListKeyDown } from '../utils/tabKeyboard';
import type { AgentFullConfig, AgentId } from '../types';
import { FleetOverviewTab } from '../components/FleetOverviewTab';
import { DockerProfilesCard } from '../components/docker/DockerProfilesCard';
import { OperationsTab } from '../components/OperationsTab';
import { DockerHubTab } from '../components/DockerHubTab';
import { ConsoleAndLogsHubTab } from '../components/ConsoleAndLogsHubTab';
import { MemoryHubTab } from '../components/MemoryHubTab';
import { GatewayTab } from '../components/GatewayTab';
import { SkillsHubTab } from '../components/SkillsHubTab';
import { AgentSkillsTab } from '../components/AgentSkillsTab';
import { RestartConfirmModal } from '../components/RestartConfirmModal';
import { KeyboardShortcutsModal } from '../components/KeyboardShortcutsModal';
import {
  activateDockerProfile,
  createDockerProfile,
  deleteDockerProfile,
  listDockerProfiles,
  validateDockerEndpointUri,
} from '../../server/dockerProfilesStore';
import { createDockerRouter } from '../../server/routesDocker';
import { createAgentGatewayRouter } from '../../server/routesAgentGateway';
import { createAgentsRouter } from '../../server/routesAgents';
import { createPlaybooksStore } from '../../server/playbooksStore';

const cleanupCallbacks: Array<() => Promise<void> | void> = [];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {
    CLAWDOCK_DATA_DIR: process.env.CLAWDOCK_DATA_DIR,
    DOCKER_HOST: process.env.DOCKER_HOST,
    DOCKER_SOCKET_PATH: process.env.DOCKER_SOCKET_PATH,
  };
});

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()!;
    try {
      await fn();
    } catch {}
  }
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  vi.restoreAllMocks();
});

async function listenIsolatedApp(app: express.Express): Promise<string> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  cleanupCallbacks.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      })
  );
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return `http://127.0.0.1:${addr.port}`;
}

describe('Docker Profiles, Bulk Fleet Repair, Mutation Gating, and ARIA Hardening', () => {
  describe('Bulk Fleet Preflight Remediation (computeFleetPreflightRepairs & FleetOverviewTab)', () => {
    it('computes safe deterministic fixes across all 4 agents without mutating inputs', () => {
      const brokenConfigs: Partial<Record<AgentId, AgentFullConfig>> = {
        'hermes-agent': {
          ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS['hermes-agent'])),
          model: { provider: 'ollama', model: '', baseUrl: '192.168.1.49:11434' },
          moa: { enabled: true, proposerModels: [], aggregatorModel: '' },
        },
        zeroclaw: {
          ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS.zeroclaw)),
          channels: {
            ...DEFAULT_CONFIGS.zeroclaw.channels,
            discord: { enabled: true, botToken: '' },
          },
        },
        openclaw: {
          ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS.openclaw)),
          gateway: { enabled: true, mode: '', port: 8082, bind: 'lan' },
          channels: {
            ...DEFAULT_CONFIGS.openclaw.channels,
            discord: { enabled: true, botToken: 'your-token-here', clientId: '1234567890' },
          },
        },
        picoclaw: {
          ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS.picoclaw)),
          version: 'legacy-v1' as unknown as number,
          storage: {
            ...DEFAULT_CONFIGS.picoclaw.storage,
            memoryBackend: 'everos',
            vectorDbUrl: 'everos:8888',
          },
        },
      };

      const snapshotBefore = JSON.stringify(brokenConfigs);
      const plan = computeFleetPreflightRepairs(brokenConfigs);

      // Pure function: original configs untouched
      expect(JSON.stringify(brokenConfigs)).toBe(snapshotBefore);

      expect(plan.totalFixes).toBeGreaterThanOrEqual(7);
      expect(plan.touchedAgents).toEqual(
        expect.arrayContaining(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'])
      );

      expect(plan.fixedConfigByAgent['hermes-agent']?.model.model).toBeTruthy();
      expect(plan.fixedConfigByAgent['hermes-agent']?.model.baseUrl).toBe('http://192.168.1.49:11434');
      expect(plan.fixedConfigByAgent['hermes-agent']?.moa?.proposerModels?.length).toBeGreaterThan(0);

      expect(plan.fixedConfigByAgent.zeroclaw?.channels.discord.botToken).toBe('env:ZEROCLAW_DISCORD_TOKEN');

      expect(plan.fixedConfigByAgent.openclaw?.gateway?.mode).toBe('local');
      expect(plan.fixedConfigByAgent.openclaw?.channels.discord.clientId).toBe('');
      expect(plan.fixedConfigByAgent.openclaw?.channels.discord.botToken).toBe('env:OPENCLAW_DISCORD_TOKEN');

      expect((plan.fixedConfigByAgent.picoclaw as unknown as { version: number })?.version).toBe(2);
      expect(plan.fixedConfigByAgent.picoclaw?.storage?.vectorDbUrl).toBe('http://everos:8888');

      // Re-running preflight on fixed configs has zero blockers across all 4 agents
      for (const id of plan.touchedAgents) {
        const rep = runConfigPreflight(id, plan.fixedConfigByAgent[id]!);
        expect(rep.blockers).toEqual([]);
      }
    });

    it('renders FleetOverviewTab Auto-Fix button when repairable preflight issues exist', () => {
      const brokenConfigs: Record<AgentId, AgentFullConfig> = {
        ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS)),
        openclaw: {
          ...JSON.parse(JSON.stringify(DEFAULT_CONFIGS.openclaw)),
          gateway: { enabled: true, mode: '', port: 8082, bind: 'lan' },
        },
      };

      const html = renderToStaticMarkup(
        <FleetOverviewTab
          agents={INITIAL_AGENTS}
          fallbackAgents={INITIAL_AGENTS}
          configs={brokenConfigs}
          savedConfigs={brokenConfigs}
          dockerInfo={{
            dockerVersion: '26.1.0',
            socketPath: '/tmp/clawdock.sock',
            dockerAvailable: false,
            os: 'Linux',
            architecture: 'x86_64',
            totalMemory: '16 GiB',
            runningContainers: 0,
            totalContainers: 4,
          }}
          onDetectAll={vi.fn()}
          onStartAgent={vi.fn()}
          onStopAgent={vi.fn()}
          onRestartAgent={vi.fn()}
          onRestartAllAgents={vi.fn()}
          onOpenAgentTab={vi.fn()}
          onUpdateAgentConfig={vi.fn()}
          onOpenConfigBackup={vi.fn()}
          onDownloadSupportBundle={vi.fn()}
        />
      );

      expect(html).toContain('data-testid="fleet-auto-fix-btn"');
      expect(html).toContain('Auto-Fix (');
    });
  });

  describe('Multi-Host Docker Endpoint Profiles Store & Component', () => {
    it('validates unix:// and tcp:// endpoint URIs strictly', () => {
      expect(validateDockerEndpointUri('unix:///var/run/docker.sock')).toEqual({
        valid: true,
        kind: 'unix',
        uri: 'unix:///var/run/docker.sock',
      });
      expect(validateDockerEndpointUri('tcp://10.0.0.25:2375')).toEqual({
        valid: true,
        kind: 'tcp',
        uri: 'tcp://10.0.0.25:2375',
      });

      expect(validateDockerEndpointUri('http://10.0.0.25:2375').valid).toBe(false);
      expect(validateDockerEndpointUri('unix:///var/../etc/passwd').valid).toBe(false);
      expect(validateDockerEndpointUri('tcp://10.0.0.25:99999').valid).toBe(false);
      expect(validateDockerEndpointUri('tcp://bad host:2375').valid).toBe(false);
    });

    it('creates, persists, duplicates-guards, activates, and deletes Docker profiles', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-profiles-'));
      cleanupCallbacks.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
      process.env.CLAWDOCK_DATA_DIR = tmpDir;
      delete process.env.DOCKER_HOST;
      delete process.env.DOCKER_SOCKET_PATH;

      const initial = listDockerProfiles();
      expect(initial.profiles.map((p) => p.id)).toEqual(['local-relay', 'local-daemon']);
      expect(initial.activeProfileId).toBe('local-relay');

      const created = createDockerProfile({
        name: 'Homelab GPU Host',
        uri: 'tcp://192.168.1.90:2375',
        description: 'Remote GPU socket proxy',
        activate: false,
      });
      expect(created.success).toBe(true);
      if (!('profile' in created)) throw new Error('expected create success');

      // Duplicate URI blocked with 409
      const dup = createDockerProfile({
        name: 'Duplicate GPU',
        uri: 'tcp://192.168.1.90:2375',
      });
      expect(dup.success).toBe(false);
      if ('error' in dup) expect(dup.status).toBe(409);

      // Activate TCP profile updates process.env.DOCKER_HOST
      const activated = activateDockerProfile(created.profile.id);
      expect(activated.success).toBe(true);
      expect(process.env.DOCKER_HOST).toBe('tcp://192.168.1.90:2375');
      expect(process.env.DOCKER_SOCKET_PATH).toBeUndefined();

      // Builtin cannot be deleted
      const delBuiltin = deleteDockerProfile('local-relay');
      expect(delBuiltin.success).toBe(false);
      if ('error' in delBuiltin) expect(delBuiltin.status).toBe(400);

      // Deleting active custom profile falls back to local-relay
      const delCustom = deleteDockerProfile(created.profile.id);
      expect(delCustom.success).toBe(true);
      expect(listDockerProfiles().activeProfileId).toBe('local-relay');
    });

    it('renders DockerProfilesCard inside DockerTab', () => {
      const dockerTabSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/DockerTab.tsx'),
        'utf8'
      );
      expect(dockerTabSrc).toContain('DockerProfilesCard');

      const html = renderToStaticMarkup(
        <DockerProfilesCard onAddToast={vi.fn()} />
      );
      expect(html).toContain('data-testid="docker-profiles-card"');
      expect(html).toContain('Multi-Host Docker Endpoint Profiles');
      expect(html).toContain('Add Host Profile');
    });
  });

  describe('Express Offline 503 Mutation Gating, dryRun, Playbooks, and Docker Profile Routes', () => {
    it('gates AgentGateway, Docker ping/profiles, Agents install/restart-all, and runs playbook steps', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-routes-'));
      cleanupCallbacks.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
      process.env.CLAWDOCK_DATA_DIR = tmpDir;
      delete process.env.DOCKER_HOST;
      delete process.env.DOCKER_SOCKET_PATH;

      const agentStates: Record<string, any> = {
        'hermes-agent': {
          status: 'stopped',
          containerId: '',
          containerName: 'hermes-agent-core',
          version: 'v0.9.4',
          dockerImage: 'ghcr.io/nousresearch/hermes-agent:latest',
          logs: Array.from({ length: 40 }, (_, i) => `log-${i}`),
        },
        zeroclaw: { status: 'stopped', containerId: '', logs: [] },
        openclaw: { status: 'stopped', containerId: '', logs: [] },
        picoclaw: { status: 'stopped', containerId: '', logs: [] },
      };

      const app = express();
      app.use(express.json());

      app.use(
        createAgentGatewayRouter({
          getAgentStates: () => agentStates,
          getDockerExecEnv: () => ({ ...process.env }),
          hasDockerControlChannel: () => false,
          loadClawdockPersistence: () => ({}),
          mergePersistenceSafelyServer: (curr: any, patch: any) => ({ next: { ...curr, ...patch } }),
          saveClawdockPersistence: vi.fn(),
          savePersistentState: vi.fn(),
        })
      );

      app.use(
        createDockerRouter({
          reconcileWithDocker: async () => [],
          resolveDockerSocketPath: () => '/tmp/nonexistent-clawdock.sock',
          hasDockerControlChannel: () => false,
          getDockerExecEnv: () => ({ ...process.env }),
          agentStates,
          agentContainerMapping: { openclaw: ['openclaw-gateway'] },
          getDynamicDiscoveredHostContainers: () => [],
          setDynamicDiscoveredHostContainers: vi.fn(),
          discoveredHostContainers: [],
          savePersistentState: vi.fn(),
        })
      );

      app.use(
        createAgentsRouter({
          AGENT_CONTAINER_MAPPING: {
            'hermes-agent': ['hermes-agent-core'],
            zeroclaw: ['zeroclaw-daemon'],
            openclaw: ['openclaw-gateway'],
            picoclaw: ['picoclaw-edge'],
          },
          ALLOWED_LOG_AGENT_IDS: new Set(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw']),
          SAFE_CONTAINER_REF_RE: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
          getAgentStates: () => agentStates,
          agentStatsHistory: {},
          cachedContainerTargets: new Map(),
          clampLogTail: () => 100,
          clearedLogAgents: new Set(),
          computeAgentUptimeSeconds: () => 0,
          execDockerLogsAsync: async () => ({ ok: false, stdout: '', stderr: '' }),
          generateAgentPoint: () => ({ available: false }),
          getAgentConfigData: () => ({ success: true, config: DEFAULT_CONFIGS.openclaw }),
          getAgentImageForVersion: () => 'openclaw/openclaw:latest',
          getDockerExecEnv: () => ({ ...process.env }),
          handleSaveAgentConfig: (_req, res) => res.json({ success: true }),
          hasDockerControlChannel: () => false,
          loadClawdockPersistence: () => ({}),
          mergeDockerLogStreams: () => [],
          resolveAgentContainerTarget: () => ({
            isRealDocker: false,
            target: '',
            containerId: '',
            containerName: 'openclaw-gateway',
          }),
          resolveDockerSocketPath: () => '/tmp/nonexistent-clawdock.sock',
          sanitizePicoClawRuntimeFilesBeforeStartServer: vi.fn(),
          savePersistentState: vi.fn(),
          syncOpenClawGatewayConfig: vi.fn(),
          getSystemUpdatesStore: () => [],
        })
      );

      const baseUrl = await listenIsolatedApp(app);

      // 1. AgentGateway offline -> 503 + remediation; dryRun -> 200
      const gwOffline = await fetch(`${baseUrl}/api/agentgateway/container/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(gwOffline.status).toBe(503);
      const gwOfflineJson = await gwOffline.json();
      expect(gwOfflineJson.success).toBe(false);
      expect(Array.isArray(gwOfflineJson.remediation)).toBe(true);

      const gwDryRun = await fetch(`${baseUrl}/api/agentgateway/container/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      expect(gwDryRun.status).toBe(200);
      const gwDryJson = await gwDryRun.json();
      expect(gwDryJson.dryRun).toBe(true);
      expect(gwDryJson.simulated).toBe(true);

      // 2. Docker ping offline -> 503; manualForce -> 200
      const pingOffline = await fetch(`${baseUrl}/api/docker/containers/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ containerName: 'openclaw-gateway' }),
      });
      expect(pingOffline.status).toBe(503);

      const pingForced = await fetch(`${baseUrl}/api/docker/containers/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ containerName: 'openclaw-gateway', manualForce: true }),
      });
      expect(pingForced.status).toBe(200);
      const pingForcedJson = await pingForced.json();
      expect(pingForcedJson.success).toBe(true);

      // 3. Agents install & restart-all offline -> 503; dryRun -> 200
      const installOffline = await fetch(`${baseUrl}/api/agents/openclaw/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(installOffline.status).toBe(503);

      const installDry = await fetch(`${baseUrl}/api/agents/openclaw/install?dryRun=true`, {
        method: 'POST',
      });
      expect(installDry.status).toBe(200);
      expect((await installDry.json()).dryRun).toBe(true);

      const restartAllOffline = await fetch(`${baseUrl}/api/containers/restart-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(restartAllOffline.status).toBe(503);

      const restartAllDry = await fetch(`${baseUrl}/api/containers/restart-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      expect(restartAllDry.status).toBe(200);
      const restartAllDryJson = await restartAllDry.json();
      expect(restartAllDryJson.success).toBe(true);
      expect(restartAllDryJson.dryRun).toBe(true);

      // 4. Docker profiles endpoints CRUD
      const listRes = await fetch(`${baseUrl}/api/docker/profiles`);
      expect(listRes.status).toBe(200);
      const listJson = await listRes.json();
      expect(listJson.profiles.length).toBeGreaterThanOrEqual(2);

      const badProfRes = await fetch(`${baseUrl}/api/docker/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Bad Host', uri: 'http://bad:2375' }),
      });
      expect(badProfRes.status).toBe(400);

      const addProfRes = await fetch(`${baseUrl}/api/docker/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Remote Worker',
          uri: 'tcp://10.10.0.5:2375',
          activate: true,
        }),
      });
      expect(addProfRes.status).toBe(201);
      const addProfJson = await addProfRes.json();
      expect(addProfJson.activeUri).toBe('tcp://10.10.0.5:2375');

      const delProfRes = await fetch(`${baseUrl}/api/docker/profiles/${addProfJson.profile.id}`, {
        method: 'DELETE',
      });
      expect(delProfRes.status).toBe(200);

      // 5. Playbooks real execution + cooldown guardrail
      const pbStore = createPlaybooksStore(tmpDir);
      const createdPb = pbStore.create({
        name: 'Rotate Logs & Snapshot',
        dryRun: false,
        targetAgentId: 'hermes-agent',
        actions: ['rotate_logs', 'capture_snapshot', 'record_incident'],
        cooldownMinutes: 10,
      });
      expect(createdPb.ok).toBe(true);
      if (!createdPb.ok) throw new Error('Playbook create failed');

      const rotateLogsSpy = vi.fn(async () => ({ ok: true, detail: 'Rotated logs to last 20 lines' }));
      const snapshotSpy = vi.fn(async () => ({ ok: true, detail: 'Snapshot snap_123 saved' }));
      const run1 = await pbStore.executePlaybook(
        createdPb.playbook.id,
        {
          restartAgent: async () => ({ ok: false, detail: 'Docker offline' }),
          captureSnapshot: snapshotSpy,
          sendWebhook: async () => ({ ok: true, detail: 'Webhook ok' }),
          rotateLogs: rotateLogsSpy,
        },
        { enforceCooldown: true }
      );
      expect(run1.ok).toBe(true);
      if (run1.ok) {
        expect(run1.execution.status).toBe('success');
        expect(run1.execution.steps).toHaveLength(3);
      }
      expect(rotateLogsSpy).toHaveBeenCalledTimes(1);
      expect(snapshotSpy).toHaveBeenCalledTimes(1);

      const run2 = await pbStore.executePlaybook(
        createdPb.playbook.id,
        {
          restartAgent: async () => ({ ok: true, detail: 'ok' }),
          captureSnapshot: snapshotSpy,
          sendWebhook: async () => ({ ok: true, detail: 'ok' }),
          rotateLogs: rotateLogsSpy,
        },
        { enforceCooldown: true }
      );
      expect(run2.ok).toBe(true);
      if (run2.ok) {
        expect(run2.execution.status).toBe('skipped');
        expect(run2.execution.reason).toContain('Cooldown guardrail active');
      }
    });
  });

  describe('ARIA Tablists, Keyboard Navigation, and Modal Focus Traps', () => {
    it('cycles tabs on ArrowRight, ArrowLeft, Home, End in handleAriaTabListKeyDown', () => {
      const selected: string[] = [];
      const focused: string[] = [];
      const mockTabs = ['a', 'b', 'c'].map((id) => ({
        focus: () => focused.push(id),
      }));
      const fakeEvent = (key: string) =>
        ({
          key,
          preventDefault: vi.fn(),
          currentTarget: {
            querySelectorAll: () => mockTabs,
          },
        } as unknown as React.KeyboardEvent<HTMLElement>);

      const tabs = ['anomalies', 'playbooks', 'metrics'] as const;

      const eRight = fakeEvent('ArrowRight');
      handleAriaTabListKeyDown(eRight, tabs, 'anomalies', (next) => selected.push(next));
      expect(eRight.preventDefault).toHaveBeenCalled();
      expect(selected[0]).toBe('playbooks');
      expect(focused[0]).toBe('b');

      const eLeftWrap = fakeEvent('ArrowLeft');
      handleAriaTabListKeyDown(eLeftWrap, tabs, 'anomalies', (next) => selected.push(next));
      expect(selected[1]).toBe('metrics');
      expect(focused[1]).toBe('c');

      const eHome = fakeEvent('Home');
      handleAriaTabListKeyDown(eHome, tabs, 'metrics', (next) => selected.push(next));
      expect(selected[2]).toBe('anomalies');
      expect(focused[2]).toBe('a');

      const eEnd = fakeEvent('End');
      handleAriaTabListKeyDown(eEnd, tabs, 'anomalies', (next) => selected.push(next));
      expect(selected[3]).toBe('metrics');
      expect(focused[3]).toBe('c');
    });

    it('renders role="tablist", role="tab", aria-selected, and roving tabIndex across hub/sub-tab components', () => {
      const noop = vi.fn();
      const dummyDocker = {
        dockerVersion: '26.1.0',
        socketPath: '/tmp/clawdock.sock',
        dockerAvailable: false,
        os: 'Linux',
        architecture: 'x86_64',
        totalMemory: '16 GiB',
        runningContainers: 0,
        totalContainers: 4,
      };

      const views = [
        renderToStaticMarkup(<OperationsTab />),
        renderToStaticMarkup(
          <DockerHubTab
            activeSection="docker"
            onChangeSection={noop}
            agents={INITIAL_AGENTS}
            selectedAgentId="hermes-agent"
            dockerInfo={dummyDocker}
            containerLogs={[]}
            onStartAgent={noop}
            onStopAgent={noop}
            onRestartAgent={noop}
            onInstallAgent={noop}
            onRefreshDetect={noop}
            onOpenDiscovery={noop}
            onAddToast={noop}
          />
        ),
        renderToStaticMarkup(
          <ConsoleAndLogsHubTab
            activeSection="console"
            onChangeSection={noop}
            agent={INITIAL_AGENTS[0]}
            agents={INITIAL_AGENTS}
            selectedAgentId="hermes-agent"
            onSelectAgent={noop}
            messages={[]}
            execHistory={[]}
            bulkOperationLogs={[]}
            onSendMessage={noop}
            onClearHistory={noop}
            isThinking={false}
          />
        ),
        renderToStaticMarkup(
          <MemoryHubTab
            activeSection="memory-backend"
            onChangeSection={noop}
            agents={INITIAL_AGENTS}
            selectedAgentId="hermes-agent"
            onSelectAgent={noop}
            configs={DEFAULT_CONFIGS}
            onUpdateAgentStorage={noop}
            onUpdateFleetStorage={noop}
            onSaveAgentConfig={noop}
            onAddToast={noop}
            onOpenAgentConfig={noop}
          />
        ),
        renderToStaticMarkup(
          <GatewayTab
            selectedAgentId="openclaw"
            config={DEFAULT_CONFIGS.openclaw}
            onUpdateConfig={noop}
            onSaveConfig={vi.fn(async () => {})}
          />
        ),
        renderToStaticMarkup(
          <SkillsHubTab
            activeSection="skills"
            onChangeSection={noop}
            agents={INITIAL_AGENTS}
            selectedAgentId="hermes-agent"
            onSelectAgent={noop}
            installedSkills={[]}
            allAgentSkillsMap={{
              'hermes-agent': [],
              zeroclaw: [],
              openclaw: [],
              picoclaw: [],
            }}
            isLoadingInstalled={false}
            busyAction={null}
            operationLogs={[]}
            onRefreshSkills={noop}
            onUpgradeSkill={noop}
            onUpgradeAllSkills={noop}
            onReinstallSkill={noop}
            onRemoveSkill={noop}
            catalogSkills={[]}
            onToggleSkill={noop}
            onBatchToggleSkills={noop}
            onAddCustomSkill={noop}
            onSyncOpenClawRemote={noop}
            isSyncingRemote={false}
            selectedAgentName="Hermes Agent"
          />
        ),
        renderToStaticMarkup(
          <AgentSkillsTab
            agents={INITIAL_AGENTS}
            selectedAgentId="hermes-agent"
            onSelectAgent={noop}
            skills={[]}
            onRefreshSkills={noop}
            onUpgradeSkill={noop}
            onUpgradeAllSkills={noop}
            onReinstallSkill={noop}
            onRemoveSkill={noop}
          />
        ),
      ];

      for (const html of views) {
        expect(html).toContain('role="tablist"');
        expect(html).toContain('role="tab"');
        expect(html).toContain('aria-selected="true"');
        expect(html).toContain('tabindex="0"');
      }
    });

    it('renders modals with dialogRef, role="dialog", aria-modal="true", and tabIndex="-1"', () => {
      const modalHtml = renderToStaticMarkup(
        <RestartConfirmModal
          state={{
            isOpen: true,
            agentId: 'openclaw',
            agentName: 'OpenClaw',
            containerName: 'openclaw-gateway',
            command: 'docker restart openclaw-gateway',
          }}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      );
      expect(modalHtml).toContain('role="dialog"');
      expect(modalHtml).toContain('aria-modal="true"');
      expect(modalHtml).toContain('tabindex="-1"');

      const shortcutsHtml = renderToStaticMarkup(
        <KeyboardShortcutsModal isOpen onClose={vi.fn()} />
      );
      expect(shortcutsHtml).toContain('role="dialog"');
      expect(shortcutsHtml).toContain('aria-modal="true"');
      expect(shortcutsHtml).toContain('tabindex="-1"');

      // Source-level verification that RequestLogsTable & AppSidebar wire dialogRef + useModalEscape
      const reqLogsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/RequestLogsTable.tsx'),
        'utf8'
      );
      expect(reqLogsSrc).toContain('inspectDialogRef');
      expect(reqLogsSrc).toContain('useModalEscape(Boolean(inspectingLog), () => setInspectingLog(null), false, inspectDialogRef)');

      const sidebarSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/AppSidebar.tsx'),
        'utf8'
      );
      expect(sidebarSrc).toContain('mobileDrawerRef');
      expect(sidebarSrc).toContain('useModalEscape(isMobileMenuOpen, onCloseMobileMenu, false, mobileDrawerRef)');
    });
  });
});
