/**
 * Express routes for Automated Playbooks, Multi-Cluster Federation, Statistical Anomalies,
 * PagerDuty/Slack Webhooks, Time-Series Metrics, MCP Pipelines, and Dashboard Widget Layouts.
 */

import express from 'express';
import { createAuditStore, defaultAuditStore } from './auditLog';
import { getRequestId } from './middleware';
import { analyzeFleetAnomalies } from './anomalyDetector';
import type { createPlaybooksStore, PlaybookExecutors } from './playbooksStore';
import type { createFederationStore } from './federationStore';
import type { createWebhooksStore } from './webhooksStore';
import type { createMetricsStore, MetricsRange } from './metricsStore';
import type { createPipelinesStore, PipelineLiveExecutors } from './pipelinesStore';
import type { createDashboardLayoutStore } from './dashboardPresetsStore';
import { createSwarmStore, type SwarmExecutionHooks } from './swarmStore';
import { createRbacStore, defaultRbacStore } from './rbacStore';
import {
  createTelemetryThresholdsStore,
  defaultTelemetryThresholdsStore,
} from './telemetryThresholdsStore';

export interface AutomationRouterDeps {
  playbooksStore: ReturnType<typeof createPlaybooksStore>;
  federationStore: ReturnType<typeof createFederationStore>;
  webhooksStore: ReturnType<typeof createWebhooksStore>;
  metricsStore: ReturnType<typeof createMetricsStore>;
  pipelinesStore: ReturnType<typeof createPipelinesStore>;
  dashboardLayoutStore: ReturnType<typeof createDashboardLayoutStore>;
  getAgentStates: () => Record<string, { status: string; logs?: string[]; latencyHistory?: number[]; uptimeHistory?: number[]; avgLatencyMs?: number }>;
  getServerRequestLogs: () => Array<{ status: number; durationMs: number; pathname: string; timestamp: string }>;
  hasDockerControlChannel: () => boolean;
  playbookExecutors: PlaybookExecutors;
  pipelineExecutors?: PipelineLiveExecutors;
  rbacStore?: ReturnType<typeof createRbacStore>;
  auditStore?: ReturnType<typeof createAuditStore>;
  telemetryThresholdsStore?: ReturnType<typeof createTelemetryThresholdsStore>;
  swarmStore?: ReturnType<typeof createSwarmStore>;
  swarmHooks?: SwarmExecutionHooks;
}

export function createAutomationRouter(deps: AutomationRouterDeps) {
  const router = express.Router();
  const rbacStore = deps.rbacStore ?? defaultRbacStore;
  const auditStore = deps.auditStore ?? defaultAuditStore;
  const telemetryThresholdsStore = deps.telemetryThresholdsStore ?? defaultTelemetryThresholdsStore;
  const swarmStore = deps.swarmStore ?? createSwarmStore();

  // ==========================
  // Statistical Anomaly Detection
  // ==========================
  router.get('/api/anomalies', (_req, res) => {
    const report = analyzeFleetAnomalies(deps.getAgentStates(), deps.getServerRequestLogs());
    res.json({ success: true, report });
  });

  // ==========================
  // Incident Playbooks & Auto-Remediation
  // ==========================
  router.get('/api/playbooks', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
    const data = deps.playbooksStore.list(tenantId);
    res.json({ success: true, ...data, scheduler: deps.playbooksStore.getSchedulerConfig() });
  });

  router.get('/api/playbooks/scheduler', (_req, res) => {
    res.json({ success: true, scheduler: deps.playbooksStore.getSchedulerConfig() });
  });

  router.put('/api/playbooks/scheduler', rbacStore.requirePermission('playbooks:manage'), (req, res) => {
    const enabled = typeof req.body?.autoEvaluateEnabled === 'boolean' ? req.body.autoEvaluateEnabled : Boolean(req.body?.enabled);
    const scheduler = deps.playbooksStore.setAutoEvaluate(enabled);
    res.json({ success: true, scheduler });
  });

  router.post('/api/playbooks', rbacStore.requirePermission('playbooks:manage'), (req, res) => {
    const sess = rbacStore.getSessionFromRequest(req);
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : (sess?.activeTenantId || 'default');
    const result = deps.playbooksStore.create({ ...(req.body || {}), tenantId });
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    auditStore.append({
      action: 'playbook.create',
      category: 'system',
      target: result.playbook.id,
      outcome: 'success',
      status: 201,
      requestId: getRequestId(req),
      tenantId: result.playbook.tenantId || tenantId,
      actor: rbacStore.getOperatorActorLabel(req),
      summary: `Created playbook "${result.playbook.name}"`,
    });
    res.status(201).json({ success: true, playbook: result.playbook });
  });

  router.patch('/api/playbooks/:id', rbacStore.requirePermission('playbooks:manage'), (req, res) => {
    const result = deps.playbooksStore.update(req.params.id, req.body || {});
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    res.json({ success: true, playbook: result.playbook });
  });

  router.delete('/api/playbooks/:id', rbacStore.requirePermission('playbooks:manage'), (req, res) => {
    const deleted = deps.playbooksStore.remove(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, error: 'Playbook not found.' });
    res.json({ success: true });
  });

  router.post('/api/playbooks/:id/run', rbacStore.requirePermission('playbooks:manage'), async (req, res) => {
    const result = await deps.playbooksStore.executePlaybook(req.params.id, deps.playbookExecutors, {
      targetAgentId: typeof req.body?.targetAgentId === 'string' ? req.body.targetAgentId : undefined,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : 'Manual operator trigger',
      forceDryRun: typeof req.body?.dryRun === 'boolean' ? req.body.dryRun : undefined,
    });
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    defaultAuditStore.append({
      action: 'playbook.execute',
      category: 'system',
      target: req.params.id,
      outcome: result.execution.status === 'error' ? 'error' : 'success',
      status: 200,
      requestId: getRequestId(req),
      summary: `Ran playbook "${result.execution.playbookName}" (${result.execution.dryRun ? 'dry-run' : 'live'})`,
    });
    res.json({ success: true, execution: result.execution });
  });

  router.post('/api/playbooks/evaluate', rbacStore.requirePermission('playbooks:manage'), async (_req, res) => {
    const report = analyzeFleetAnomalies(deps.getAgentStates(), deps.getServerRequestLogs());
    const outcome = await deps.playbooksStore.evaluateAll(report, deps.playbookExecutors);
    res.json({ success: true, report, ...outcome });
  });

  // ==========================
  // Multi-Cluster Federation (K8s & SSH)
  // ==========================
  router.get('/api/federation/nodes', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    res.json({ success: true, nodes: deps.federationStore.list(tenantId) });
  });

  router.post('/api/federation/nodes', rbacStore.requirePermission('config:write'), (req, res) => {
    const sess = rbacStore.getSessionFromRequest(req);
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : (sess?.activeTenantId || 'default');
    const result = deps.federationStore.create({ ...(req.body || {}), tenantId });
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.status(201).json({ success: true, node: result.node });
  });

  router.patch('/api/federation/nodes/:id', rbacStore.requirePermission('config:write'), (req, res) => {
    const result = deps.federationStore.update(req.params.id, req.body || {});
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    res.json({ success: true, node: result.node });
  });

  router.delete('/api/federation/nodes/:id', rbacStore.requirePermission('config:write'), (req, res) => {
    const deleted = deps.federationStore.remove(req.params.id);
    if (!deleted) return res.status(400).json({ success: false, error: 'Node not found or cannot delete primary local Docker node.' });
    res.json({ success: true });
  });

  router.post('/api/federation/nodes/:id/probe', async (req, res) => {
    const result = await deps.federationStore.probe(req.params.id, deps.hasDockerControlChannel());
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    res.json({ success: true, ...result });
  });

  // ==========================
  // Alerting Webhooks (PagerDuty / Slack / Discord)
  // ==========================
  router.get('/api/webhooks', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
    res.json({ success: true, ...deps.webhooksStore.list(tenantId) });
  });

  router.post('/api/webhooks', rbacStore.requirePermission('webhooks:manage'), (req, res) => {
    const sess = rbacStore.getSessionFromRequest(req);
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : (sess?.activeTenantId || 'default');
    const result = deps.webhooksStore.create({ ...(req.body || {}), tenantId });
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.status(201).json({ success: true, integration: result.integration });
  });

  router.patch('/api/webhooks/:id', rbacStore.requirePermission('webhooks:manage'), (req, res) => {
    const result = deps.webhooksStore.update(req.params.id, req.body || {});
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, integration: result.integration });
  });

  router.delete('/api/webhooks/:id', rbacStore.requirePermission('webhooks:manage'), (req, res) => {
    const deleted = deps.webhooksStore.remove(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, error: 'Webhook not found.' });
    res.json({ success: true });
  });

  router.post('/api/webhooks/:id/test', rbacStore.requirePermission('webhooks:manage'), async (req, res) => {
    const result = await deps.webhooksStore.testById(req.params.id);
    if (!result.ok) return res.status(404).json({ success: false, error: result.error });
    res.json({ success: true, delivery: result.delivery });
  });

  // ==========================
  // Historical Time-Series Metrics
  // ==========================
  router.get('/api/metrics/timeseries', (req, res) => {
    const range = (typeof req.query.range === 'string' ? req.query.range : '24h') as MetricsRange;
    res.json({ success: true, ...deps.metricsStore.query(range) });
  });

  router.get('/api/metrics/timeseries/export', (req, res) => {
    const range = (typeof req.query.range === 'string' ? req.query.range : '24h') as MetricsRange;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="clawdock-metrics-${range}.csv"`);
    res.send(deps.metricsStore.toCsv(range));
  });

  // ==========================
  // MCP Agent Pipelines
  // ==========================
  router.get('/api/pipelines', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    res.json({ success: true, pipelines: deps.pipelinesStore.list(tenantId) });
  });

  router.post('/api/pipelines', rbacStore.requirePermission('config:write'), (req, res) => {
    const sess = rbacStore.getSessionFromRequest(req);
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : (sess?.activeTenantId || 'default');
    const result = deps.pipelinesStore.save({ ...(req.body || {}), tenantId });
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, pipeline: result.pipeline, executionOrder: result.executionOrder });
  });

  router.delete('/api/pipelines/:id', rbacStore.requirePermission('config:write'), (req, res) => {
    const deleted = deps.pipelinesStore.remove(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, error: 'Pipeline not found.' });
    res.json({ success: true });
  });

  router.post('/api/pipelines/:id/dry-run', (req, res) => {
    const result = deps.pipelinesStore.dryRun(req.params.id);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, ...result });
  });

  router.post('/api/pipelines/:id/run', rbacStore.requirePermission('config:write'), async (req, res) => {
    const inputText = typeof req.body?.inputText === 'string' ? req.body.inputText : '';
    const result = await deps.pipelinesStore.runLive(req.params.id, inputText, deps.pipelineExecutors);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, ...result });
  });

  router.post('/api/pipelines/:id/webhook', async (req, res) => {
    const pipe = deps.pipelinesStore.list('all').find((p) => p.id === req.params.id);
    if (!pipe) return res.status(404).json({ success: false, error: 'Pipeline not found.' });
    const providedToken = String(
      req.headers['x-clawdock-webhook-token'] || req.query.token || req.body?.token || ''
    ).trim();
    if (pipe.webhookToken && providedToken && providedToken !== pipe.webhookToken) {
      return res.status(401).json({ success: false, error: 'Invalid pipeline webhook token.' });
    }
    const payloadText = typeof req.body?.payload === 'string'
      ? req.body.payload
      : JSON.stringify(req.body || {}).slice(0, 400);
    const result = await deps.pipelinesStore.runLive(pipe.id, `Webhook: ${payloadText}`, deps.pipelineExecutors);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    auditStore.append({
      action: 'pipeline.webhook_trigger',
      category: 'system',
      target: pipe.id,
      outcome: 'success',
      status: 200,
      requestId: getRequestId(req),
      summary: `Webhook triggered pipeline "${pipe.name}" (${result.steps.length} steps)`,
      tenantId: pipe.tenantId || 'default',
    });
    res.json({ success: true, ...result });
  });

  // ==========================
  // Persistent Multi-Agent Swarm Sessions
  // ==========================
  router.get('/api/swarm/sessions', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    res.json({ success: true, sessions: swarmStore.list(tenantId) });
  });

  router.post('/api/swarm/sessions', rbacStore.requirePermission('config:write'), async (req, res) => {
    const sess = rbacStore.getSessionFromRequest(req);
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : (sess?.activeTenantId || 'default');
    const result = await swarmStore.createAndRun(
      {
        prompt: String(req.body?.prompt || ''),
        participants: Array.isArray(req.body?.participants) ? req.body.participants : undefined,
        tenantId,
      },
      deps.swarmHooks
    );
    if (!result.ok && 'error' in result) {
      return res.status(400).json({ success: false, error: result.error });
    }
    if (result.ok) {
      auditStore.append({
        action: 'swarm.session_run',
        category: 'system',
        target: result.session.id,
        outcome: result.session.status === 'completed' ? 'success' : 'error',
        status: 201,
        requestId: getRequestId(req),
        summary: `Swarm session "${result.session.prompt.slice(0, 60)}" ran across ${result.session.turns.length} turns`,
        tenantId,
      });
      return res.status(201).json({ success: true, session: result.session });
    }
  });

  router.post('/api/swarm/sessions/:id/replay', rbacStore.requirePermission('config:write'), async (req, res) => {
    const fromStep = typeof req.body?.fromStep === 'number' ? req.body.fromStep : 0;
    const handoffNote = typeof req.body?.handoffNote === 'string' ? req.body.handoffNote : undefined;
    const result = await swarmStore.replayFromCheckpoint(req.params.id, fromStep, deps.swarmHooks, handoffNote);
    if (!result.ok && 'error' in result) {
      return res.status(404).json({ success: false, error: result.error });
    }
    if (result.ok) {
      auditStore.append({
        action: 'swarm.session_replay',
        category: 'system',
        target: result.session.id,
        outcome: result.session.status === 'completed' ? 'success' : 'error',
        status: 200,
        requestId: getRequestId(req),
        summary: `Replayed swarm session ${result.session.id} from step ${fromStep + 1}${handoffNote ? ' with handoff note' : ''}`,
        tenantId: result.session.tenantId || 'default',
      });
      return res.json({ success: true, session: result.session });
    }
  });

  router.delete('/api/swarm/sessions/:id', rbacStore.requirePermission('config:write'), (req, res) => {
    const deleted = swarmStore.remove(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, error: 'Swarm session not found.' });
    res.json({ success: true });
  });

  // ==========================
  // Custom Dashboard Layout Presets
  // ==========================
  router.get('/api/preferences/dashboard', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    res.json({ success: true, ...deps.dashboardLayoutStore.get(tenantId) });
  });

  router.put('/api/preferences/dashboard', (req, res) => {
    const tenantId = typeof req.body?.tenantId === 'string'
      ? req.body.tenantId
      : typeof req.query.tenantId === 'string'
        ? req.query.tenantId
        : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    const saved = deps.dashboardLayoutStore.save(req.body || {}, tenantId);
    res.json({ success: true, ...saved });
  });

  // ==========================
  // Telemetry Alert Threshold Preferences
  // ==========================
  router.get('/api/preferences/telemetry', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string'
      ? req.query.tenantId
      : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId : undefined;
    res.json({
      success: true,
      tenantId: tenantId || 'default',
      agentId: agentId || 'global',
      thresholds: telemetryThresholdsStore.get(tenantId, agentId),
    });
  });

  router.put('/api/preferences/telemetry', rbacStore.requirePermission('config:write'), (req, res) => {
    const tenantId = typeof req.body?.tenantId === 'string'
      ? req.body.tenantId
      : typeof req.query.tenantId === 'string'
        ? req.query.tenantId
        : rbacStore.getSessionFromRequest(req)?.activeTenantId;
    const agentId = typeof req.body?.agentId === 'string' ? req.body.agentId : undefined;
    const thresholds = telemetryThresholdsStore.save(req.body || {}, tenantId, agentId);
    res.json({
      success: true,
      tenantId: tenantId || 'default',
      agentId: agentId || 'global',
      thresholds,
    });
  });

  return router;
}
