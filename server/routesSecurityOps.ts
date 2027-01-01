/**
 * Express routes for Encrypted Vault, Multi-Tenant RBAC & Auth, Automated Backups,
 * and Compliance & Audit Reports.
 */

import express from 'express';
import { createAuditStore, defaultAuditStore } from './auditLog';
import { getRequestId, isApiTokenGuardEnabled } from './middleware';
import { parseCorsOrigins } from './security';
import { createVaultStore, defaultVaultStore } from './vaultStore';
import { createRbacStore, defaultRbacStore, type OperatorRole } from './rbacStore';
import type { createBackupScheduler } from './backupScheduler';
import {
  complianceReportToCsv,
  complianceReportToHtml,
  generateComplianceReport,
  type ComplianceFramework,
} from './complianceReport';

export interface SecurityOpsRouterDeps {
  backupScheduler: ReturnType<typeof createBackupScheduler>;
  getWebhookCount: () => number;
  getPlaybookCount: () => number;
  getAgentCounts: () => { running: number; total: number };
  hasDockerControlChannel: () => boolean;
  rbacStore?: ReturnType<typeof createRbacStore>;
  vaultStore?: ReturnType<typeof createVaultStore>;
  auditStore?: ReturnType<typeof createAuditStore>;
}

export function createSecurityOpsRouter(deps: SecurityOpsRouterDeps) {
  const router = express.Router();
  const rbacStore = deps.rbacStore ?? defaultRbacStore;
  const vaultStore = deps.vaultStore ?? defaultVaultStore;
  const auditStore = deps.auditStore ?? defaultAuditStore;

  // ==========================
  // Encrypted Persistent Vault
  // ==========================
  router.get('/api/vault/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, ...vaultStore.getStatus() });
  });

  router.post('/api/vault/init', rbacStore.requirePermission('vault:write'), (req, res) => {
    const result = vaultStore.initialize(String(req.body?.passphrase || ''));
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }
    auditStore.append({
      action: 'vault.init',
      category: 'security',
      target: 'vault',
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: rbacStore.getSessionFromRequest(req)?.activeTenantId || 'default',
      summary: 'Initialized AES-256-GCM encrypted secrets vault',
    });
    res.json({ success: true, ...vaultStore.getStatus() });
  });

  router.post('/api/vault/unlock', (req, res) => {
    const result = vaultStore.unlock(String(req.body?.passphrase || ''));
    if (!result.ok) {
      return res.status(401).json({ success: false, error: result.error });
    }
    res.json({ success: true, ...vaultStore.getStatus() });
  });

  router.post('/api/vault/lock', (_req, res) => {
    vaultStore.lock();
    res.json({ success: true, ...vaultStore.getStatus() });
  });

  router.get('/api/vault/secrets', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
    res.json({
      success: true,
      status: vaultStore.getStatus(),
      secrets: vaultStore.listSecrets(tenantId),
    });
  });

  router.post('/api/vault/secrets', rbacStore.requirePermission('vault:write'), (req, res) => {
    const activeTenantId = rbacStore.getSessionFromRequest(req)?.activeTenantId || 'default';
    const tenantId = typeof req.body?.tenantId === 'string' && req.body.tenantId.trim()
      ? req.body.tenantId.trim()
      : activeTenantId;
    const result = vaultStore.upsertSecret({
      id: req.body?.id,
      name: req.body?.name,
      value: req.body?.value,
      category: req.body?.category,
      description: req.body?.description,
      tenantId,
      agentScopes: req.body?.agentScopes,
    });
    if ('error' in result) {
      return res.status(result.status || 400).json({ success: false, error: result.error });
    }
    auditStore.append({
      action: 'vault.secret_save',
      category: 'security',
      target: result.secret.name,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: result.secret.tenantId || activeTenantId,
      summary: `Stored encrypted secret "${result.secret.name}" (v${result.secret.currentVersion})`,
    });
    res.json({ success: true, secret: result.secret });
  });

  router.post('/api/vault/secrets/:id/reveal', rbacStore.requirePermission('vault:read'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = vaultStore.revealSecret(req.params.id);
    if ('error' in result) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    auditStore.append({
      action: 'vault.secret_reveal',
      category: 'security',
      target: result.name,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: rbacStore.getSessionFromRequest(req)?.activeTenantId || 'default',
      summary: `Revealed secret "${result.name}"`,
    });
    res.json({ success: true, name: result.name, value: result.value });
  });

  router.post('/api/vault/secrets/:id/rotate', rbacStore.requirePermission('vault:write'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const dryRun = req.body?.dryRun === true;
    const newValue = typeof req.body?.newValue === 'string' ? req.body.newValue : undefined;
    const result = vaultStore.rotateSecret(req.params.id, { newValue, dryRun });
    if ('error' in result) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    if (!result.dryRun) {
      auditStore.append({
        action: 'vault.secret_rotate',
        category: 'security',
        target: result.secret.name,
        outcome: 'success',
        status: 200,
        requestId: getRequestId(req),
        tenantId: result.secret.tenantId || rbacStore.getSessionFromRequest(req)?.activeTenantId || 'default',
        actor: rbacStore.getOperatorActorLabel(req),
        summary: `Rotated secret "${result.secret.name}" (v${result.previousVersion} → v${result.nextVersion})`,
      });
    }
    res.json({
      success: true,
      dryRun: result.dryRun,
      previousVersion: result.previousVersion,
      nextVersion: result.nextVersion,
      secret: result.secret,
    });
  });

  router.delete('/api/vault/secrets/:id', rbacStore.requirePermission('vault:write'), (req, res) => {
    const deleted = vaultStore.deleteSecret(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Secret not found.' });
    }
    auditStore.append({
      action: 'vault.secret_delete',
      category: 'security',
      target: req.params.id,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: rbacStore.getSessionFromRequest(req)?.activeTenantId || 'default',
      summary: `Deleted secret ${req.params.id} from vault`,
    });
    res.json({ success: true });
  });

  // ==========================
  // Multi-Tenant RBAC & Auth
  // ==========================
  router.get('/api/rbac/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, ...rbacStore.getStatus(req) });
  });

  router.post('/api/rbac/bootstrap', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = rbacStore.bootstrapAdmin({
      email: req.body?.email,
      displayName: req.body?.displayName,
      password: req.body?.password,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    auditStore.append({
      action: 'rbac.owner_claimed',
      category: 'security',
      target: result.operator.email,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: 'default',
      summary: `Claimed initial owner account (${result.operator.email})`,
    });
    res.json({ success: true, token: result.token, operator: result.operator, expiresAt: result.expiresAt });
  });

  router.post('/api/rbac/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = rbacStore.login({
      email: req.body?.email,
      password: req.body?.password,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true, token: result.token, operator: result.operator, expiresAt: result.expiresAt });
  });

  router.post('/api/rbac/logout', (req, res) => {
    rbacStore.logout(req);
    res.json({ success: true });
  });

  router.get('/api/rbac/operators', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      operators: rbacStore.listOperators(),
      tenants: rbacStore.listTenants(),
    });
  });

  router.post('/api/rbac/operators', rbacStore.requirePermission('rbac:manage'), (req, res) => {
    const result = rbacStore.createOperator({
      email: req.body?.email,
      displayName: req.body?.displayName,
      password: req.body?.password,
      role: (req.body?.role || 'viewer') as OperatorRole,
      tenantIds: req.body?.tenantIds,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.status(201).json({ success: true, operator: result.operator });
  });

  router.patch('/api/rbac/operators/:id', rbacStore.requirePermission('rbac:manage'), (req, res) => {
    const result = rbacStore.updateOperator(req.params.id, req.body || {});
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true, operator: result.operator });
  });

  router.delete('/api/rbac/operators/:id', rbacStore.requirePermission('rbac:manage'), (req, res) => {
    const result = rbacStore.deleteOperator(req.params.id);
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true });
  });

  router.post('/api/rbac/tenants', rbacStore.requirePermission('rbac:manage'), (req, res) => {
    const result = rbacStore.createTenant({
      name: req.body?.name,
      slug: req.body?.slug,
      description: req.body?.description,
      allowedAgents: req.body?.allowedAgents,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.status(201).json({ success: true, tenant: result.tenant });
  });

  router.patch('/api/rbac/tenants/:id', rbacStore.requirePermission('rbac:manage'), (req, res) => {
    const result = rbacStore.updateTenant(req.params.id, {
      name: req.body?.name,
      description: req.body?.description,
      allowedAgents: req.body?.allowedAgents,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true, tenant: result.tenant });
  });

  router.get('/api/rbac/tenants/:id/agents', (req, res) => {
    const allAgents = ['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'];
    const visibleAgents = rbacStore.getVisibleAgentsForTenant(req.params.id, allAgents);
    res.json({ success: true, tenantId: req.params.id, visibleAgents });
  });

  router.post('/api/rbac/tenant', (req, res) => {
    const result = rbacStore.switchTenant(req, String(req.body?.tenantId || ''));
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true, activeTenantId: result.activeTenantId, tenant: result.tenant });
  });

  router.post('/api/rbac/password', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = rbacStore.changePassword(req, {
      currentPassword: String(req.body?.currentPassword || ''),
      newPassword: String(req.body?.newPassword || ''),
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    auditStore.append({
      action: 'rbac.password_changed',
      category: 'security',
      target: 'operator-account',
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      actor: rbacStore.getOperatorActorLabel(req),
      summary: `Rotated operator password (revoked ${result.revokedOtherSessions} other sessions)`,
    });
    res.json({ success: true, revokedOtherSessions: result.revokedOtherSessions });
  });

  router.get('/api/rbac/sessions', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, sessions: rbacStore.listSessions(req) });
  });

  router.delete('/api/rbac/sessions/:id', (req, res) => {
    const result = rbacStore.revokeSession(req, req.params.id);
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true, revokedSelf: result.revokedSelf });
  });

  // ==========================
  // Automated Backup Scheduler
  // ==========================
  const resolveBackupTenantScope = (req: express.Request): string | undefined => {
    const q = typeof req.query.tenantId === 'string' ? req.query.tenantId.trim() : '';
    if (q === 'all') return undefined;
    if (q) return q;
    const b = typeof req.body?.tenantId === 'string' ? req.body.tenantId.trim() : '';
    if (b === 'all') return undefined;
    if (b) return b;
    return rbacStore.getSessionFromRequest(req)?.activeTenantId;
  };

  router.get('/api/backups', (req, res) => {
    const tenantScope = resolveBackupTenantScope(req);
    res.json({
      success: true,
      schedule: deps.backupScheduler.getConfig(),
      snapshots: deps.backupScheduler.listSnapshots(tenantScope),
    });
  });

  router.put('/api/backups/schedule', rbacStore.requirePermission('backups:restore'), (req, res) => {
    const schedule = deps.backupScheduler.updateConfig(req.body || {});
    res.json({ success: true, schedule });
  });

  router.post('/api/backups/run', rbacStore.requirePermission('backups:restore'), (req, res) => {
    const label = String(req.body?.label || 'Manual Snapshot').trim().slice(0, 80);
    const tenantId =
      (typeof req.body?.tenantId === 'string' && req.body.tenantId.trim() && req.body.tenantId.trim() !== 'all'
        ? req.body.tenantId.trim()
        : rbacStore.getSessionFromRequest(req)?.activeTenantId) || 'default';
    const snapshot = deps.backupScheduler.createSnapshot(label, 'manual', tenantId);
    auditStore.append({
      action: 'backup.create',
      category: 'system',
      target: snapshot.id,
      outcome: 'success',
      status: 201,
      requestId: getRequestId(req),
      tenantId,
      summary: `Created verified backup snapshot "${snapshot.label}" for workspace ${tenantId} (${snapshot.sizeBytes} bytes)`,
    });
    res.status(201).json({
      success: true,
      snapshot,
      schedule: deps.backupScheduler.getConfig(),
    });
  });

  router.post('/api/backups/:id/verify', (req, res) => {
    const result = deps.backupScheduler.verifySnapshot(req.params.id, resolveBackupTenantScope(req));
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    res.json({ success: true, ...result });
  });

  router.post('/api/backups/:id/restore', rbacStore.requirePermission('backups:restore'), (req, res) => {
    const tenantScope = resolveBackupTenantScope(req);
    const result = deps.backupScheduler.restoreSnapshot(req.params.id, tenantScope);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    auditStore.append({
      action: 'backup.restore',
      category: 'system',
      target: req.params.id,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      tenantId: result.tenantId || tenantScope || 'default',
      summary: `Restored backup snapshot "${result.label}" (${result.restoredSections.join(', ')})`,
    });
    res.json({ success: true, ...result });
  });

  router.get('/api/backups/:id/download', (req, res) => {
    const found = deps.backupScheduler.readSnapshotRaw(req.params.id, resolveBackupTenantScope(req));
    if (!found) return res.status(404).json({ success: false, error: 'Snapshot not found.' });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${found.meta.fileName}"`);
    res.send(found.raw);
  });

  router.delete('/api/backups/:id', rbacStore.requirePermission('backups:restore'), (req, res) => {
    const deleted = deps.backupScheduler.deleteSnapshot(req.params.id, resolveBackupTenantScope(req));
    if (!deleted) return res.status(404).json({ success: false, error: 'Snapshot not found.' });
    res.json({ success: true });
  });

  // ==========================
  // Compliance & Audit Reports
  // ==========================
  const buildCompliance = (fwRaw?: string, tenantIdRaw?: string) => {
    const allowed = ['ALL', 'SOC2', 'ISO27001', 'CIS-Docker', 'OpsReadiness'];
    const fw = allowed.includes(String(fwRaw)) ? (String(fwRaw) as ComplianceFramework | 'ALL') : 'ALL';
    const tenantFilter = typeof tenantIdRaw === 'string' && tenantIdRaw.trim() ? tenantIdRaw.trim() : undefined;
    const counts = deps.getAgentCounts();
    const backups = deps.backupScheduler.listSnapshots(tenantFilter);
    const bkpCfg = deps.backupScheduler.getConfig();
    const audit = auditStore.query({ limit: 200, tenantId: tenantFilter });
    return generateComplianceReport(
      {
        vaultStatus: vaultStore.getStatus(),
        rbacStatus: rbacStore.getStatus(),
        backupCount: backups.length,
        backupScheduleEnabled: bkpCfg.enabled,
        lastBackupAt: bkpCfg.lastRunAt,
        webhookCount: deps.getWebhookCount(),
        playbookCount: deps.getPlaybookCount(),
        tokenGuardEnabled: isApiTokenGuardEnabled(),
        corsRestricted: !parseCorsOrigins().allowAll,
        auditEntries: audit.logs,
        runningAgents: counts.running,
        totalAgents: counts.total,
        dockerAvailable: deps.hasDockerControlChannel(),
        tenantId: tenantFilter,
      },
      fw
    );
  };

  router.get('/api/compliance/report', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    const report = buildCompliance(typeof req.query.framework === 'string' ? req.query.framework : 'ALL', tenantId);
    res.json({ success: true, report });
  });

  router.get('/api/compliance/export', rbacStore.requirePermission('compliance:export'), (req, res) => {
    const format = String(req.query.format || 'json').toLowerCase();
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    const report = buildCompliance(typeof req.query.framework === 'string' ? req.query.framework : 'ALL', tenantId);
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="clawdock-compliance-${report.reportId}.csv"`);
      return res.send(complianceReportToCsv(report));
    }
    if (format === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="clawdock-compliance-${report.reportId}.html"`);
      return res.send(complianceReportToHtml(report));
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="clawdock-compliance-${report.reportId}.json"`);
    res.send(JSON.stringify(report, null, 2));
  });

  return router;
}
