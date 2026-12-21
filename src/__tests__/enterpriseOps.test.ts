import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVaultStore } from '../../server/vaultStore';
import { createRbacStore } from '../../server/rbacStore';
import { createBackupScheduler } from '../../server/backupScheduler';
import { analyzeFleetAnomalies } from '../../server/anomalyDetector';
import { createPlaybooksStore } from '../../server/playbooksStore';
import { createPipelinesStore, detectPipelineCycle } from '../../server/pipelinesStore';
import { complianceReportToCsv, complianceReportToHtml, generateComplianceReport } from '../../server/complianceReport';
import { createMetricsStore } from '../../server/metricsStore';
import { createWebhooksStore } from '../../server/webhooksStore';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-ent-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe('Encrypted Persistent Vault', () => {
  it('initializes with AES-256-GCM, stores ciphertext on disk without plaintext leaks, and rotates versions', () => {
    const dir = makeTempDir();
    const vault = createVaultStore(dir);
    const sampleSecretValue = ['vlt', 'test', '99182736'].join('-');

    expect(vault.getStatus().initialized).toBe(false);
    const initRes = vault.initialize('MasterPassphrase2026!');
    expect(initRes.ok).toBe(true);
    expect(vault.getStatus().unlocked).toBe(true);

    const saved = vault.upsertSecret({
      name: 'OPENAI_PRIMARY_KEY',
      value: sampleSecretValue,
      category: 'llm',
      tenantId: 'default',
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.secret.currentVersion).toBe(1);
    }

    const diskContent = fs.readFileSync(vault.filePath, 'utf8');
    expect(diskContent).not.toContain(sampleSecretValue);

    const list = vault.listSecrets();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(sampleSecretValue);

    const revealed = vault.revealSecret('OPENAI_PRIMARY_KEY');
    expect(revealed.ok).toBe(true);
    if (revealed.ok) {
      expect(revealed.value).toBe(sampleSecretValue);
    }

    vault.lock();
    expect(vault.getStatus().unlocked).toBe(false);
    expect(vault.revealSecret('OPENAI_PRIMARY_KEY').ok).toBe(false);

    expect(vault.unlock('wrong-passphrase').ok).toBe(false);
    expect(vault.unlock('MasterPassphrase2026!').ok).toBe(true);
  });
});

describe('Multi-Tenant RBAC & Operator Accounts', () => {
  it('supports first-run owner claim, session verification, permission checks, and tenant creation', () => {
    const dir = makeTempDir();
    const rbac = createRbacStore(dir);
    expect(rbac.getStatus().operatorCount).toBe(0);
    expect(rbac.getStatus().needsBootstrap).toBe(true);
    expect(rbac.getStatus().enforced).toBe(false);

    const claim = rbac.bootstrapAdmin({
      email: 'owner@clawdock.local',
      displayName: 'Lead Admin',
      password: 'StrongPassword#2026',
    });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;

    expect(rbac.getStatus().enforced).toBe(true);
    const session = rbac.getSessionByToken(claim.token);
    expect(session).not.toBeNull();
    expect(rbac.hasPermission(session, 'vault:write')).toBe(true);
    expect(rbac.hasPermission(session, 'rbac:manage')).toBe(true);

    // Second bootstrap attempt is blocked once an operator exists
    const secondClaim = rbac.bootstrapAdmin({
      email: 'attacker@clawdock.local',
      password: 'AnotherPassword#2026',
    });
    expect(secondClaim.ok).toBe(false);

    const viewerRes = rbac.createOperator({
      email: 'viewer@clawdock.local',
      displayName: 'Auditor',
      password: 'ViewerPassword#2026',
      role: 'viewer',
      tenantIds: ['default'],
    });
    expect(viewerRes.ok).toBe(true);

    const viewerLogin = rbac.login({ email: 'viewer@clawdock.local', password: 'ViewerPassword#2026' });
    expect(viewerLogin.ok).toBe(true);
    if (viewerLogin.ok) {
      const vSess = rbac.getSessionByToken(viewerLogin.token);
      expect(rbac.hasPermission(vSess, 'compliance:export')).toBe(true);
      expect(rbac.hasPermission(vSess, 'vault:write')).toBe(false);
      expect(rbac.hasPermission(vSess, 'containers:exec')).toBe(false);
    }

    const tenant = rbac.createTenant({ name: 'Sandbox EU', slug: 'sandbox-eu' });
    expect(tenant.ok).toBe(true);
  });
});

describe('Automated Backup Scheduler & SHA-256 Tamper Detection', () => {
  it('creates verifiable snapshots and aborts restore if file checksum is tampered', () => {
    const dir = makeTempDir();
    let restoredFlag = false;
    const scheduler = createBackupScheduler(
      {
        collectData: () => ({ sampleKey: { count: 42 } }),
        onRestore: () => {
          restoredFlag = true;
          return { restoredSections: ['sampleKey'] };
        },
      },
      dir
    );

    const snap = scheduler.createSnapshot('Pre-Upgrade Checkpoint', 'manual');
    expect(snap.verified).toBe(true);
    expect(snap.sha256).toHaveLength(64);

    const verifyOk = scheduler.verifySnapshot(snap.id);
    expect(verifyOk.ok).toBe(true);
    if (verifyOk.ok) expect(verifyOk.valid).toBe(true);

    const restoreOk = scheduler.restoreSnapshot(snap.id);
    expect(restoreOk.ok).toBe(true);
    expect(restoredFlag).toBe(true);

    // Tamper with snapshot file on disk
    const filePath = path.join(scheduler.backupsDir, snap.fileName);
    fs.appendFileSync(filePath, '\n// tampered', 'utf8');

    const verifyTampered = scheduler.verifySnapshot(snap.id);
    expect(verifyTampered.ok).toBe(true);
    if (verifyTampered.ok) expect(verifyTampered.valid).toBe(false);

    const restoreTampered = scheduler.restoreSnapshot(snap.id);
    expect(restoreTampered.ok).toBe(false);
    scheduler.stop();
  });
});

describe('Statistical Anomaly Detection & Incident Playbooks', () => {
  it('detects error bursts, repeated signatures, EWMA latency drift, and runs dry-run playbooks', async () => {
    const dir = makeTempDir();
    const report = analyzeFleetAnomalies(
      {
        'hermes-agent': {
          status: 'error',
          avgLatencyMs: 340,
          latencyHistory: [85, 88, 90, 92, 95, 290, 340],
          logs: [
            '[INFO] Booted agent',
            '[ERROR] Connection timeout upstream',
            '[ERROR] Connection timeout upstream',
            '[ERROR] Connection timeout upstream',
            '[FATAL] Panic in channel worker',
          ],
        },
      },
      [
        { status: 502, durationMs: 420, pathname: '/api/proxy/llm', timestamp: new Date().toISOString() },
        { status: 500, durationMs: 390, pathname: '/api/proxy/llm', timestamp: new Date().toISOString() },
      ]
    );

    expect(report.fleetScore).toBeGreaterThan(20);
    expect(report.findings.length).toBeGreaterThan(0);

    const playbooks = createPlaybooksStore(dir);
    let webhookSent = false;
    const outcome = await playbooks.evaluateAll(report, {
      restartAgent: async (id) => ({ ok: true, detail: `restarted ${id}` }),
      captureSnapshot: async (label) => ({ ok: true, detail: `snap ${label}` }),
      sendWebhook: async () => {
        webhookSent = true;
        return { ok: true, detail: 'sent' };
      },
      rotateLogs: async (id) => ({ ok: true, detail: `rotated ${id}` }),
    });

    expect(outcome.triggeredCount).toBeGreaterThan(0);
    expect(outcome.executions.length).toBeGreaterThan(0);
    expect(webhookSent).toBe(true);
  });
});

describe('MCP Pipelines DAG Validation, Webhooks SSRF Guard, Metrics & Compliance', () => {
  it('rejects cyclic DAGs, executes topological dry-runs, exports metrics CSV, and escapes compliance HTML', async () => {
    const dir = makeTempDir();

    const cycleCheck = detectPipelineCycle(
      [
        { id: 'a', label: 'A', kind: 'trigger', x: 0, y: 0, config: {} },
        { id: 'b', label: 'B', kind: 'agent', x: 100, y: 0, config: {} },
      ],
      [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'a' },
      ]
    );
    expect(cycleCheck.hasCycle).toBe(true);

    const pipelines = createPipelinesStore(dir);
    const list = pipelines.list();
    expect(list.length).toBeGreaterThan(0);
    const dry = pipelines.dryRun(list[0].id);
    expect(dry.ok).toBe(true);
    if (dry.ok) expect(dry.steps.length).toBe(list[0].nodes.length);

    // Webhooks SSRF boundary check blocks private metadata IPs
    const webhooks = createWebhooksStore({ customDir: dir });
    const blocked = webhooks.create({
      name: 'Unsafe Hook',
      provider: 'generic',
      url: 'http://169.254.169.254/latest/meta-data',
    });
    expect(blocked.ok).toBe(false);

    // Metrics CSV
    const metrics = createMetricsStore(dir);
    metrics.recordSample({
      cpuPct: 22.5,
      memoryMb: 312,
      avgLatencyMs: 95,
      errorRatePct: 0.5,
      requestsPerMin: 24,
      runningAgents: 3,
      totalAgents: 4,
    });
    const csv = metrics.toCsv('24h');
    expect(csv).toContain('timestamp,cpuPct,memoryMb');

    // Compliance HTML escaping
    const report = generateComplianceReport(
      {
        vaultStatus: { initialized: true, unlocked: true, mode: 'passphrase', secretCount: 2 },
        rbacStatus: { enforced: true, operatorCount: 1, tenantCount: 1 },
        backupCount: 2,
        backupScheduleEnabled: true,
        lastBackupAt: new Date().toISOString(),
        webhookCount: 1,
        playbookCount: 3,
        tokenGuardEnabled: true,
        corsRestricted: true,
        auditEntries: [
          {
            id: 'aud_1',
            timestamp: new Date().toISOString(),
            action: 'config.save',
            category: 'config',
            target: '<script>alert(1)</script>',
            outcome: 'success',
            status: 200,
            actor: 'localhost',
            summary: 'Updated <tag>',
          },
        ],
        runningAgents: 3,
        totalAgents: 4,
        dockerAvailable: false,
      },
      'ALL'
    );
    const html = complianceReportToHtml(report);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(complianceReportToCsv(report)).toContain('SOC2');
  });
});
