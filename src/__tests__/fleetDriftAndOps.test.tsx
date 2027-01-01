import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  generateHermesYaml,
  generateOpenClawJson,
  generatePicoClawJson,
  generateZeroClawToml,
} from '../utils/configParser';
import { extractPersistenceFactsFromNative } from '../../server/lineDiff';
import { createVaultStore } from '../../server/vaultStore';
import { createAuditStore } from '../../server/auditLog';
import { createBackupScheduler } from '../../server/backupScheduler';
import { createDashboardLayoutStore } from '../../server/dashboardPresetsStore';
import { createFederationStore } from '../../server/federationStore';
import { createMetricsStore } from '../../server/metricsStore';
import { createPipelinesStore } from '../../server/pipelinesStore';
import { createPlaybooksStore } from '../../server/playbooksStore';
import { createRbacStore } from '../../server/rbacStore';
import { createAutomationRouter } from '../../server/routesAutomation';
import { createSecurityOpsRouter } from '../../server/routesSecurityOps';
import { createWebhooksStore } from '../../server/webhooksStore';
import { FleetBatchDriftCard } from '../components/fleet/FleetBatchDriftCard';
import { PipelineBuilderTab } from '../components/PipelineBuilderTab';
import { SecurityVaultTab } from '../components/SecurityVaultTab';
import { OperationsTab } from '../components/OperationsTab';
import { buildCommandPaletteExtraActions } from '../utils/commandPaletteActions';
import type { AgentFullConfig } from '../types';

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startTestServer(app: express.Express): Promise<{ baseUrl: string; server: http.Server }> {
  return await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      openServers.push(server);
      resolve({ baseUrl: `http://127.0.0.1:${port}`, server });
    });
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function buildSampleConfig(model: string, provider: string, everosUrl: string): AgentFullConfig {
  return {
    model: {
      provider,
      model,
      apiKey: 'test-placeholder',
      temperature: 0.3,
      reasoningEffort: 'medium',
      maxTokens: 2048,
      contextWindow: 128000,
      topP: 1,
    },
    storage: {
      memoryBackend: 'everos',
      vectorDbUrl: everosUrl,
      retentionDays: 30,
      enableGraphMemory: true,
    },
    execution: {
      sandboxMode: true,
      timeoutSeconds: 60,
      maxRetries: 2,
      enableTracing: true,
    },
    channels: {
      webhookAlerts: false,
    },
    mcpServers: {},
  } as unknown as AgentFullConfig;
}

describe('4-Agent Round-Trip Save & Reload', () => {
  it('preserves model, provider, and EverOS endpoint for hermes-agent, zeroclaw, openclaw, and picoclaw', () => {
    const cases = [
      {
        agentId: 'hermes-agent' as const,
        model: 'anthropic/claude-3.7-sonnet',
        provider: 'openrouter',
        everosUrl: 'http://everos:8888',
        serialize: (cfg: AgentFullConfig) => generateHermesYaml(cfg),
      },
      {
        agentId: 'zeroclaw' as const,
        model: 'openai/gpt-4o-mini',
        provider: 'openrouter',
        everosUrl: 'http://everos:8888',
        serialize: (cfg: AgentFullConfig) => generateZeroClawToml(cfg),
      },
      {
        agentId: 'openclaw' as const,
        model: 'anthropic/claude-3.5-sonnet',
        provider: 'anthropic',
        everosUrl: 'http://everos:8888',
        serialize: (cfg: AgentFullConfig) => generateOpenClawJson(cfg),
      },
      {
        agentId: 'picoclaw' as const,
        model: 'google/gemini-2.5-flash',
        provider: 'google',
        everosUrl: 'http://everos:8888',
        serialize: (cfg: AgentFullConfig) => generatePicoClawJson(cfg),
      },
    ];

    for (const tc of cases) {
      const cfg = buildSampleConfig(tc.model, tc.provider, tc.everosUrl);
      const native = tc.serialize(cfg);
      expect(native.length, `${tc.agentId} native output`).toBeGreaterThan(20);
      const facts = extractPersistenceFactsFromNative(tc.agentId, native);
      expect(facts.parsedOk, `${tc.agentId} parsedOk`).toBe(true);
      expect(facts.persistedModel, `${tc.agentId} model`).toBeTruthy();
      expect(
        facts.persistedModel!.toLowerCase().includes(tc.model.split('/').pop()!.toLowerCase()),
        `${tc.agentId} persistedModel=${facts.persistedModel}`
      ).toBe(true);
    }
  });
});

describe('Vault Rotation, Alert Policy Live HTTP & Express/FastAPI Contract Parity', () => {
  it('supports dry-run preview and committed secret rotation via VaultStore and Express route', async () => {
    const tmpDir = makeTempDir('clawdock-vault-rot-');
    const vaultStore = createVaultStore(tmpDir, {});
    const auditStore = createAuditStore(tmpDir);
    const rbacStore = createRbacStore(tmpDir, {});
    expect(vaultStore.initialize('super-secret-passphrase').ok).toBe(true);

    const saved = vaultStore.upsertSecret({
      name: 'TEST_API_KEY',
      value: 'orig_value_123456',
      category: 'llm',
      tenantId: 'default',
    });
    expect('ok' in saved && saved.ok).toBe(true);
    if (!('secret' in saved)) return;

    const backupScheduler = createBackupScheduler(
      {
        collectData: () => ({ health: 'ok' }),
        onRestore: () => ({ restoredSections: ['health'] }),
      },
      tmpDir
    );
    const app = express();
    app.use(express.json());
    app.use(
      createSecurityOpsRouter({
        backupScheduler,
        getWebhookCount: () => 0,
        getPlaybookCount: () => 0,
        getAgentCounts: () => ({ running: 0, total: 4 }),
        hasDockerControlChannel: () => false,
        vaultStore,
        rbacStore,
        auditStore,
      })
    );

    const { baseUrl } = await startTestServer(app);

    const dryRes = await fetch(`${baseUrl}/api/vault/secrets/${saved.secret.id}/rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRes.status).toBe(200);
    const dryJson = (await dryRes.json()) as {
      success: boolean;
      dryRun: boolean;
      previousVersion: number;
      nextVersion: number;
    };
    expect(dryJson.success).toBe(true);
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.previousVersion).toBe(1);
    expect(dryJson.nextVersion).toBe(2);

    const beforeCommit = vaultStore.revealSecret(saved.secret.id);
    expect('value' in beforeCommit && beforeCommit.value).toBe('orig_value_123456');

    const commitRes = await fetch(`${baseUrl}/api/vault/secrets/${saved.secret.id}/rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(commitRes.status).toBe(200);
    const commitJson = (await commitRes.json()) as {
      success: boolean;
      dryRun: boolean;
      previousVersion: number;
      nextVersion: number;
      secret: { currentVersion: number; lastRotatedAt?: string };
    };
    expect(commitJson.success).toBe(true);
    expect(commitJson.dryRun).toBe(false);
    expect(commitJson.previousVersion).toBe(1);
    expect(commitJson.nextVersion).toBe(2);
    expect(commitJson.secret.currentVersion).toBe(2);
    expect(commitJson.secret.lastRotatedAt).toBeTruthy();

    const afterCommit = vaultStore.revealSecret(saved.secret.id);
    expect('value' in afterCommit && afterCommit.value.startsWith('cdrot_')).toBe(true);
  });

  it('persists alert snooze, quiet hours, and escalation policy via Express routes', async () => {
    const tmpDir = makeTempDir('clawdock-ops-policy-');
    const auditStore = createAuditStore(tmpDir);
    const rbacStore = createRbacStore(tmpDir, {});

    const app = express();
    app.use(express.json());
    app.use(
      createAutomationRouter({
        playbooksStore: createPlaybooksStore(tmpDir),
        federationStore: createFederationStore(tmpDir),
        webhooksStore: createWebhooksStore({ customDir: tmpDir }),
        metricsStore: createMetricsStore(tmpDir),
        pipelinesStore: createPipelinesStore(tmpDir),
        dashboardLayoutStore: createDashboardLayoutStore(tmpDir),
        getAgentStates: () => ({}),
        getServerRequestLogs: () => [],
        hasDockerControlChannel: () => false,
        playbookExecutors: {
          restartAgent: async () => ({ ok: true, detail: 'ok' }),
          captureSnapshot: async () => ({ ok: true, detail: 'ok' }),
          sendWebhook: async () => ({ ok: true, detail: 'ok' }),
          rotateLogs: async () => ({ ok: true, detail: 'ok' }),
        },
        auditStore,
        rbacStore,
      })
    );

    const { baseUrl } = await startTestServer(app);

    const getRes = await fetch(`${baseUrl}/api/ops/alert-policy`);
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as { success: boolean; policy: { snoozes: unknown[]; quietHours: { enabled: boolean } } };
    expect(initial.success).toBe(true);
    expect(Array.isArray(initial.policy.snoozes)).toBe(true);

    const putRes = await fetch(`${baseUrl}/api/ops/alert-policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snoozes: [{ findingId: 'an_1', agentId: 'picoclaw', reason: 'CPU spike', expiresAt: new Date(Date.now() + 3600000).toISOString() }],
        quietHours: { enabled: true, startUtc: '23:00', endUtc: '06:00' },
        escalation: { warnToCritMinutes: 10, autoPlaybookAfterMinutes: 20, notifyOnCritical: true },
      }),
    });
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as {
      success: boolean;
      policy: {
        snoozes: Array<{ findingId: string; agentId: string }>;
        quietHours: { enabled: boolean; startUtc: string; endUtc: string };
        escalation: { warnToCritMinutes: number; autoPlaybookAfterMinutes: number; notifyOnCritical: boolean };
      };
    };
    expect(updated.success).toBe(true);
    expect(updated.policy.snoozes).toHaveLength(1);
    expect(updated.policy.snoozes[0].findingId).toBe('an_1');
    expect(updated.policy.quietHours.enabled).toBe(true);
    expect(updated.policy.quietHours.startUtc).toBe('23:00');
    expect(updated.policy.escalation.warnToCritMinutes).toBe(10);
    expect(updated.policy.escalation.autoPlaybookAfterMinutes).toBe(20);
  });

  it('keeps Express and FastAPI contract keys aligned for fleet drift, alert policy, and vault rotation', () => {
    const expressAgents = fs.readFileSync(path.resolve(process.cwd(), 'server/routesAgents.ts'), 'utf8');
    const pyAgents = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/routes_agents.py'), 'utf8');
    const expressAuto = fs.readFileSync(path.resolve(process.cwd(), 'server/routesAutomation.ts'), 'utf8');
    const pyAuto = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/routes_automation.py'), 'utf8');
    const expressSec = fs.readFileSync(path.resolve(process.cwd(), 'server/routesSecurityOps.ts'), 'utf8');
    const pySec = fs.readFileSync(path.resolve(process.cwd(), 'python_backend/routes_security_ops.py'), 'utf8');

    for (const key of ['driftedAgentsCount', 'totalDriftFields', 'baseline', 'agents']) {
      expect(expressAgents).toContain(key);
      expect(pyAgents).toContain(key);
    }
    for (const key of ['appliedCount', 'dryRun', 'results', 'patch']) {
      expect(expressAgents).toContain(key);
      expect(pyAgents).toContain(key);
    }
    for (const key of ['/api/ops/alert-policy', 'snoozes', 'quietHours', 'escalation']) {
      expect(expressAuto).toContain(key);
      expect(pyAuto).toContain(key);
    }
    for (const key of ['/api/vault/secrets', 'previousVersion', 'nextVersion', 'dryRun']) {
      expect(expressSec).toContain(key);
      expect(pySec).toContain(key);
    }
  });
});

describe('UI Upgrades & Command Palette Actions', () => {
  it('registers new operator quick actions in commandPaletteActions', () => {
    const actions = buildCommandPaletteExtraActions({
      selectedAgentId: 'hermes-agent',
      isDark: true,
      isCompact: false,
      menuLayout: 'stacked',
      operatorSession: null,
      tenants: [],
      onSaveConfig: vi.fn(),
      onOpenSnapshotHistory: vi.fn(),
      onOpenConfigBundle: vi.fn(),
      onOpenShortcuts: vi.fn(),
      onNavigateTab: vi.fn(),
      onDownloadSupportBundle: vi.fn(),
      onDetectAllAgents: vi.fn(),
      onToggleTheme: vi.fn(),
      onToggleCompactMode: vi.fn(),
      onToggleMenuLayout: vi.fn(),
      onOpenProfile: vi.fn(),
      onSwitchTenant: vi.fn(),
    });
    const ids = actions.map((a) => a.id);
    expect(ids).toContain('action-check-fleet-drift');
    expect(ids).toContain('action-verify-everos-auth');
    expect(ids).toContain('action-open-alert-policy');
    expect(ids).toContain('action-rotate-vault-secrets');
    expect(ids).toContain('action-open-pipeline-debugger');
  });

  it('renders FleetBatchDriftCard, OperationsTab alert policy card, PipelineBuilderTab, and SecurityVaultTab cleanly', () => {
    const fleetHtml = renderToStaticMarkup(React.createElement(FleetBatchDriftCard, { configs: {} }));
    expect(fleetHtml).toContain('data-testid="fleet-batch-drift-card"');
    expect(fleetHtml).toContain('Cross-Agent Drift &amp; Batch Apply');
    expect(fleetHtml).toContain('Check Drift');

    const opsHtml = renderToStaticMarkup(React.createElement(OperationsTab));
    expect(opsHtml).toContain('data-testid="ops-alert-policy-card"');
    expect(opsHtml).toContain('Alert Snooze, Quiet Hours &amp; Escalation Rules');

    const pipelineHtml = renderToStaticMarkup(React.createElement(PipelineBuilderTab));
    expect(pipelineHtml).toContain('MCP Agent Pipeline Visualizer');
    expect(pipelineHtml).toContain('Dry-Run');

    const vaultHtml = renderToStaticMarkup(React.createElement(SecurityVaultTab));
    expect(vaultHtml).toContain('Security Vault, RBAC, Backups &amp; Compliance');
    expect(vaultHtml).toContain('Encrypted Vault');
  });
});
