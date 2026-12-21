/**
 * Persistent webhook alerting store for PagerDuty (Events v2), Slack, Discord, and generic webhooks.
 * Sensitive routing keys and auth secrets are stored by vault secret name reference (never plaintext in JSON).
 * All outbound sends pass strict URL/SSRF validation via validateProxyTargetUrl and fetchWithSafeRedirects.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';
import { fetchWithSafeRedirects, validateProxyTargetUrl } from './security';

export type WebhookProvider = 'pagerduty' | 'slack' | 'discord' | 'generic';
export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface WebhookIntegration {
  id: string;
  name: string;
  provider: WebhookProvider;
  enabled: boolean;
  url: string;
  vaultSecretRef?: string; // Optional vault secret name holding routing key or bearer token
  minSeverity: AlertSeverity;
  events: string[];
  channelLabel?: string;
  tenantId?: string;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: 'ok' | 'error' | null;
}

export interface WebhookDeliveryLog {
  id: string;
  webhookId: string;
  webhookName: string;
  tenantId?: string;
  provider: WebhookProvider;
  event: string;
  severity: AlertSeverity;
  status: 'delivered' | 'failed' | 'blocked';
  httpStatus?: number;
  message: string;
  deliveredAt: string;
}

interface WebhooksDiskFile {
  schemaVersion: 1;
  integrations: WebhookIntegration[];
  deliveries: WebhookDeliveryLog[];
}

const FILE_NAME = 'webhooks.json';
const SEVERITY_RANK: Record<AlertSeverity, number> = { info: 1, warning: 2, critical: 3 };

function maskWebhookUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.pathname.length > 20) {
      return `${u.origin}${u.pathname.slice(0, 14)}••••`;
    }
    return `${u.origin}${u.pathname}`;
  } catch {
    return raw ? 'configured' : '';
  }
}

export function createWebhooksStore(
  opts: { resolveVaultSecret?: (ref: string) => string | null; customDir?: string } = {}
) {
  const dataDir = resolveAuditDataDir(opts.customDir);
  const filePath = path.resolve(dataDir, FILE_NAME);
  if (!filePath.startsWith(dataDir + path.sep)) {
    throw new Error('Webhooks store path escaped target directory');
  }

  const readDisk = (): WebhooksDiskFile => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.integrations)) {
          return {
            schemaVersion: 1,
            integrations: parsed.integrations,
            deliveries: Array.isArray(parsed.deliveries) ? parsed.deliveries : [],
          };
        }
      }
    } catch {}
    return { schemaVersion: 1, integrations: [], deliveries: [] };
  };

  const writeDisk = (data: WebhooksDiskFile) => {
    fs.mkdirSync(dataDir, { recursive: true });
    data.deliveries = data.deliveries.slice(0, 100);
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  };

  const list = (tenantId?: string) => {
    const disk = readDisk();
    const filter = String(tenantId || '').trim().toLowerCase();
    const integrations = (!filter || filter === 'all')
      ? disk.integrations
      : disk.integrations.filter((w) => String(w.tenantId || 'default').toLowerCase() === filter);
    const deliveries = (!filter || filter === 'all')
      ? disk.deliveries
      : disk.deliveries.filter((d) => String(d.tenantId || 'default').toLowerCase() === filter);
    return {
      integrations: integrations.map((w) => ({
        ...w,
        urlPreview: maskWebhookUrl(w.url),
      })),
      deliveries,
    };
  };

  const create = (input: {
    name: string;
    provider: WebhookProvider;
    url: string;
    vaultSecretRef?: string;
    minSeverity?: AlertSeverity;
    events?: string[];
    channelLabel?: string;
    tenantId?: string;
    enabled?: boolean;
  }) => {
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name) return { ok: false as const, error: 'Integration name is required.' };
    const provider: WebhookProvider = ['pagerduty', 'slack', 'discord', 'generic'].includes(input.provider)
      ? input.provider
      : 'generic';
    const urlCheck = validateProxyTargetUrl(input.url);
    if ('error' in urlCheck) {
      return { ok: false as const, error: `Invalid webhook URL: ${urlCheck.error}` };
    }
    if (provider === 'pagerduty' && urlCheck.url.protocol !== 'https:') {
      return { ok: false as const, error: 'PagerDuty webhooks must use HTTPS.' };
    }
    const minSeverity: AlertSeverity = ['info', 'warning', 'critical'].includes(String(input.minSeverity))
      ? (input.minSeverity as AlertSeverity)
      : 'warning';
    const now = new Date().toISOString();
    const record: WebhookIntegration = {
      id: `wh_${crypto.randomBytes(5).toString('hex')}`,
      name,
      provider,
      enabled: input.enabled !== false,
      url: urlCheck.url.toString(),
      vaultSecretRef: String(input.vaultSecretRef || '').trim().slice(0, 64) || undefined,
      minSeverity,
      events: Array.isArray(input.events) && input.events.length > 0
        ? input.events.map((e) => String(e).trim()).filter(Boolean).slice(0, 12)
        : ['anomaly.detected', 'playbook.executed', 'container.down'],
      channelLabel: String(input.channelLabel || '').trim().slice(0, 80) || undefined,
      tenantId: String(input.tenantId || 'default').trim().toLowerCase().slice(0, 64) || 'default',
      createdAt: now,
      updatedAt: now,
      lastDeliveryAt: null,
      lastDeliveryStatus: null,
    };
    const disk = readDisk();
    disk.integrations.unshift(record);
    writeDisk(disk);
    return { ok: true as const, integration: { ...record, urlPreview: maskWebhookUrl(record.url) } };
  };

  const update = (id: string, patch: Partial<WebhookIntegration>) => {
    const disk = readDisk();
    const target = disk.integrations.find((w) => w.id === id);
    if (!target) return { ok: false as const, error: 'Webhook integration not found.' };
    if (typeof patch.name === 'string' && patch.name.trim()) target.name = patch.name.trim().slice(0, 80);
    if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
    if (patch.minSeverity && ['info', 'warning', 'critical'].includes(patch.minSeverity)) {
      target.minSeverity = patch.minSeverity;
    }
    if (typeof patch.url === 'string' && patch.url.trim()) {
      const check = validateProxyTargetUrl(patch.url);
      if ('error' in check) return { ok: false as const, error: `Invalid webhook URL: ${check.error}` };
      target.url = check.url.toString();
    }
    if (typeof patch.vaultSecretRef === 'string') {
      target.vaultSecretRef = patch.vaultSecretRef.trim().slice(0, 64) || undefined;
    }
    if (Array.isArray(patch.events)) {
      target.events = patch.events.map((e) => String(e).trim()).filter(Boolean).slice(0, 12);
    }
    if (typeof patch.channelLabel === 'string') {
      target.channelLabel = patch.channelLabel.trim().slice(0, 80) || undefined;
    }
    target.updatedAt = new Date().toISOString();
    writeDisk(disk);
    return { ok: true as const, integration: { ...target, urlPreview: maskWebhookUrl(target.url) } };
  };

  const remove = (id: string): boolean => {
    const disk = readDisk();
    const before = disk.integrations.length;
    disk.integrations = disk.integrations.filter((w) => w.id !== id);
    if (disk.integrations.length === before) return false;
    writeDisk(disk);
    return true;
  };

  const formatPayload = (
    integration: WebhookIntegration,
    alert: { event: string; severity: AlertSeverity; title: string; summary: string; target?: string }
  ) => {
    const secretVal = integration.vaultSecretRef && opts.resolveVaultSecret
      ? opts.resolveVaultSecret(integration.vaultSecretRef)
      : null;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (integration.provider === 'pagerduty') {
      return {
        headers,
        body: JSON.stringify({
          routing_key: secretVal || 'missing-vault-routing-key',
          event_action: 'trigger',
          payload: {
            summary: `[ClawDock] ${alert.title}: ${alert.summary}`.slice(0, 1024),
            source: alert.target || 'clawdock-fleet',
            severity: alert.severity === 'critical' ? 'critical' : alert.severity === 'warning' ? 'warning' : 'info',
            custom_details: { event: alert.event, target: alert.target },
          },
        }),
      };
    }
    if (integration.provider === 'slack') {
      return {
        headers,
        body: JSON.stringify({
          text: `*[${alert.severity.toUpperCase()}]* ${alert.title}\n${alert.summary} _(target: ${alert.target || 'fleet'})_`,
        }),
      };
    }
    if (integration.provider === 'discord') {
      return {
        headers,
        body: JSON.stringify({
          content: `**[${alert.severity.toUpperCase()}] ${alert.title}**\n${alert.summary} (\`${alert.target || 'fleet'}\`)`,
        }),
      };
    }
    if (secretVal) {
      headers.Authorization = `Bearer ${secretVal}`;
    }
    return {
      headers,
      body: JSON.stringify({
        source: 'clawdock-orchestrator',
        timestamp: new Date().toISOString(),
        ...alert,
      }),
    };
  };

  const sendToIntegration = async (
    integration: WebhookIntegration,
    alert: { event: string; severity: AlertSeverity; title: string; summary: string; target?: string }
  ): Promise<WebhookDeliveryLog> => {
    const now = new Date().toISOString();
    const urlCheck = validateProxyTargetUrl(integration.url);
    if ('error' in urlCheck) {
      const log: WebhookDeliveryLog = {
        id: `del_${crypto.randomBytes(4).toString('hex')}`,
        webhookId: integration.id,
        webhookName: integration.name,
        tenantId: integration.tenantId || 'default',
        provider: integration.provider,
        event: alert.event,
        severity: alert.severity,
        status: 'blocked',
        message: `Blocked by URL boundary check: ${urlCheck.error}`,
        deliveredAt: now,
      };
      const disk = readDisk();
      disk.deliveries.unshift(log);
      writeDisk(disk);
      return log;
    }

    const { headers, body } = formatPayload(integration, alert);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let log: WebhookDeliveryLog;
    try {
      const resp = await fetchWithSafeRedirects(integration.url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      const ok = resp.status >= 200 && resp.status < 300;
      log = {
        id: `del_${crypto.randomBytes(4).toString('hex')}`,
        webhookId: integration.id,
        webhookName: integration.name,
        tenantId: integration.tenantId || 'default',
        provider: integration.provider,
        event: alert.event,
        severity: alert.severity,
        status: ok ? 'delivered' : 'failed',
        httpStatus: resp.status,
        message: ok ? `Accepted (HTTP ${resp.status})` : `Remote returned HTTP ${resp.status}`,
        deliveredAt: now,
      };
    } catch (err: any) {
      log = {
        id: `del_${crypto.randomBytes(4).toString('hex')}`,
        webhookId: integration.id,
        webhookName: integration.name,
        tenantId: integration.tenantId || 'default',
        provider: integration.provider,
        event: alert.event,
        severity: alert.severity,
        status: 'failed',
        message: err?.name === 'AbortError' ? 'Request timed out (5s)' : String(err?.message || 'Network error'),
        deliveredAt: now,
      };
    } finally {
      clearTimeout(timer);
    }

    const disk = readDisk();
    disk.deliveries.unshift(log);
    const found = disk.integrations.find((w) => w.id === integration.id);
    if (found) {
      found.lastDeliveryAt = now;
      found.lastDeliveryStatus = log.status === 'delivered' ? 'ok' : 'error';
    }
    writeDisk(disk);
    return log;
  };

  const testById = async (id: string) => {
    const disk = readDisk();
    const integration = disk.integrations.find((w) => w.id === id);
    if (!integration) return { ok: false as const, error: 'Webhook integration not found.' };
    const delivery = await sendToIntegration(integration, {
      event: 'webhook.test',
      severity: 'info',
      title: 'ClawDock Connectivity Test',
      summary: `Test alert dispatched from integration "${integration.name}".`,
      target: 'control-plane',
    });
    return { ok: true as const, delivery };
  };

  const dispatchAlert = async (alert: {
    event: string;
    severity: AlertSeverity;
    title: string;
    summary: string;
    target?: string;
  }): Promise<WebhookDeliveryLog[]> => {
    const disk = readDisk();
    const matching = disk.integrations.filter(
      (w) =>
        w.enabled &&
        SEVERITY_RANK[alert.severity] >= SEVERITY_RANK[w.minSeverity] &&
        (w.events.includes('*') || w.events.includes(alert.event))
    );
    const results: WebhookDeliveryLog[] = [];
    for (const w of matching) {
      results.push(await sendToIntegration(w, alert));
    }
    return results;
  };

  return {
    list,
    create,
    update,
    remove,
    testById,
    dispatchAlert,
  };
}
