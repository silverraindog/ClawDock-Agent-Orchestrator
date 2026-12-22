/**
 * Automated periodic backup snapshot scheduler storing SHA-256 verified archives
 * strictly inside data/clawdock/backups/ with retention pruning and safe restore.
 * Never exports decrypted secret values from the vault.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuditDataDir } from './auditLog';

export type BackupSchedulePreset = 'manual' | 'hourly' | 'every_6h' | 'daily' | 'weekly';

export interface BackupScheduleConfig {
  enabled: boolean;
  preset: BackupSchedulePreset;
  retentionCount: number;
  includeAuditLog: boolean;
  includeVaultCiphertext: boolean;
  storageLabel: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

export interface BackupSnapshotMeta {
  id: string;
  fileName: string;
  label: string;
  trigger: 'manual' | 'scheduled';
  tenantId?: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  sections: string[];
  verified: boolean;
}

const SCHEDULE_MS: Record<BackupSchedulePreset, number> = {
  manual: 0,
  hourly: 60 * 60 * 1000,
  every_6h: 6 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

const SAFE_BACKUP_ID_RE = /^bkp_[a-zA-Z0-9_-]{4,48}$/;

export interface BackupCollectors {
  collectData: (opts: { includeAuditLog: boolean; includeVaultCiphertext: boolean }) => Record<string, unknown>;
  onRestore?: (sections: Record<string, unknown>) => { restoredSections: string[] };
}

export function createBackupScheduler(collectors: BackupCollectors, customDir?: string) {
  const dataDir = resolveAuditDataDir(customDir);
  const backupsDir = path.resolve(dataDir, 'backups');
  const configPath = path.resolve(dataDir, 'backup-schedule.json');
  const indexPath = path.resolve(backupsDir, 'index.json');

  if (!backupsDir.startsWith(dataDir + path.sep) || !configPath.startsWith(dataDir + path.sep)) {
    throw new Error('Backup paths escaped target directory');
  }

  let timer: NodeJS.Timeout | null = null;

  const ensureDirs = () => {
    fs.mkdirSync(backupsDir, { recursive: true });
  };

  const readConfig = (): BackupScheduleConfig => {
    try {
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const preset: BackupSchedulePreset = ['manual', 'hourly', 'every_6h', 'daily', 'weekly'].includes(parsed.preset)
            ? parsed.preset
            : 'daily';
          return {
            enabled: Boolean(parsed.enabled),
            preset,
            retentionCount: Math.min(Math.max(Number(parsed.retentionCount) || 10, 1), 100),
            includeAuditLog: parsed.includeAuditLog !== false,
            includeVaultCiphertext: parsed.includeVaultCiphertext !== false,
            storageLabel: String(parsed.storageLabel || 'local:data/clawdock/backups').slice(0, 120),
            lastRunAt: typeof parsed.lastRunAt === 'string' ? parsed.lastRunAt : null,
            nextRunAt: typeof parsed.nextRunAt === 'string' ? parsed.nextRunAt : null,
          };
        }
      }
    } catch {}
    return {
      enabled: false,
      preset: 'daily',
      retentionCount: 14,
      includeAuditLog: true,
      includeVaultCiphertext: true,
      storageLabel: 'local:data/clawdock/backups',
      lastRunAt: null,
      nextRunAt: null,
    };
  };

  const writeConfig = (cfg: BackupScheduleConfig) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(tmp, configPath);
  };

  const readIndex = (): BackupSnapshotMeta[] => {
    try {
      if (fs.existsSync(indexPath)) {
        const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  };

  const writeIndex = (list: BackupSnapshotMeta[]) => {
    ensureDirs();
    const tmp = `${indexPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, indexPath);
  };

  const resolveSnapshotFile = (fileName: string): string | null => {
    const base = path.basename(fileName);
    if (base !== fileName || !base.endsWith('.json')) return null;
    const resolved = path.resolve(backupsDir, base);
    if (!resolved.startsWith(backupsDir + path.sep)) return null;
    return resolved;
  };

  const normalizeTenantId = (tenantId?: string): string => {
    const clean = typeof tenantId === 'string' ? tenantId.trim() : '';
    return clean && clean !== 'all' ? clean.slice(0, 64) : 'default';
  };

  const matchesTenant = (meta: BackupSnapshotMeta, tenantId?: string): boolean => {
    if (!tenantId || tenantId === 'all') return true;
    return (meta.tenantId || 'default') === tenantId;
  };

  const createSnapshot = (
    label = 'Manual Snapshot',
    trigger: 'manual' | 'scheduled' = 'manual',
    tenantId = 'default'
  ): BackupSnapshotMeta => {
    ensureDirs();
    const cfg = readConfig();
    const scopedTenantId = normalizeTenantId(tenantId);
    const id = `bkp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const fileName = `${id}.json`;
    const targetPath = resolveSnapshotFile(fileName)!;
    const createdAt = new Date().toISOString();

    const payload = collectors.collectData({
      includeAuditLog: cfg.includeAuditLog,
      includeVaultCiphertext: cfg.includeVaultCiphertext,
    });
    const sections = Object.keys(payload);
    const envelope = {
      format: 'clawdock-backup-v1',
      id,
      label: String(label || 'Snapshot').slice(0, 80),
      trigger,
      tenantId: scopedTenantId,
      createdAt,
      sections,
      data: payload,
    };
    const serialized = JSON.stringify(envelope, null, 2);
    const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
    fs.writeFileSync(targetPath, serialized, { encoding: 'utf8', mode: 0o600 });

    const meta: BackupSnapshotMeta = {
      id,
      fileName,
      label: envelope.label,
      trigger,
      tenantId: scopedTenantId,
      createdAt,
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
      sha256,
      sections,
      verified: true,
    };

    const index = [meta, ...readIndex()];
    // Prune older snapshots beyond retention count
    const retained = index.slice(0, cfg.retentionCount);
    const pruned = index.slice(cfg.retentionCount);
    for (const old of pruned) {
      const p = resolveSnapshotFile(old.fileName);
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {}
      }
    }
    writeIndex(retained);

    const intervalMs = SCHEDULE_MS[cfg.preset] || 0;
    cfg.lastRunAt = createdAt;
    cfg.nextRunAt = cfg.enabled && intervalMs > 0 ? new Date(Date.now() + intervalMs).toISOString() : null;
    writeConfig(cfg);

    return meta;
  };

  const listSnapshots = (tenantId?: string): BackupSnapshotMeta[] => {
    const all = readIndex();
    if (!tenantId || tenantId === 'all') return all;
    return all.filter((m) => matchesTenant(m, tenantId));
  };

  const readSnapshotRaw = (id: string, tenantId?: string): { meta: BackupSnapshotMeta; raw: string } | null => {
    if (!SAFE_BACKUP_ID_RE.test(id)) return null;
    const meta = readIndex().find((m) => m.id === id);
    if (!meta || !matchesTenant(meta, tenantId)) return null;
    const targetPath = resolveSnapshotFile(meta.fileName);
    if (!targetPath || !fs.existsSync(targetPath)) return null;
    const raw = fs.readFileSync(targetPath, 'utf8');
    return { meta, raw };
  };

  const verifySnapshot = (id: string, tenantId?: string) => {
    const found = readSnapshotRaw(id, tenantId);
    if (!found) return { ok: false as const, error: 'Snapshot not found.' };
    const actualSha = crypto.createHash('sha256').update(found.raw, 'utf8').digest('hex');
    const valid = actualSha === found.meta.sha256;
    const index = readIndex().map((m) => (m.id === id ? { ...m, verified: valid } : m));
    writeIndex(index);
    return {
      ok: true as const,
      id,
      valid,
      expectedSha256: found.meta.sha256,
      actualSha256: actualSha,
      sizeBytes: Buffer.byteLength(found.raw, 'utf8'),
    };
  };

  const restoreSnapshot = (id: string, tenantId?: string) => {
    const found = readSnapshotRaw(id, tenantId);
    if (!found) return { ok: false as const, error: 'Snapshot not found.' };
    const actualSha = crypto.createHash('sha256').update(found.raw, 'utf8').digest('hex');
    if (actualSha !== found.meta.sha256) {
      return { ok: false as const, error: 'Backup checksum verification failed. Restore aborted.' };
    }
    const parsed = JSON.parse(found.raw);
    const data = parsed?.data && typeof parsed.data === 'object' ? (parsed.data as Record<string, unknown>) : {};
    const result = collectors.onRestore ? collectors.onRestore(data) : { restoredSections: Object.keys(data) };
    return {
      ok: true as const,
      id,
      label: found.meta.label,
      tenantId: found.meta.tenantId || 'default',
      restoredSections: result.restoredSections,
    };
  };

  const deleteSnapshot = (id: string, tenantId?: string): boolean => {
    if (!SAFE_BACKUP_ID_RE.test(id)) return false;
    const index = readIndex();
    const target = index.find((m) => m.id === id);
    if (!target || !matchesTenant(target, tenantId)) return false;
    const p = resolveSnapshotFile(target.fileName);
    if (p && fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {}
    }
    writeIndex(index.filter((m) => m.id !== id));
    return true;
  };

  const restartTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const cfg = readConfig();
    const intervalMs = SCHEDULE_MS[cfg.preset] || 0;
    if (!cfg.enabled || intervalMs <= 0) return;
    timer = setInterval(() => {
      try {
        createSnapshot(`Scheduled (${cfg.preset})`, 'scheduled');
      } catch {}
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  };

  const updateConfig = (patch: Partial<BackupScheduleConfig>): BackupScheduleConfig => {
    const current = readConfig();
    const preset: BackupSchedulePreset = ['manual', 'hourly', 'every_6h', 'daily', 'weekly'].includes(String(patch.preset))
      ? (patch.preset as BackupSchedulePreset)
      : current.preset;
    const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
    const intervalMs = SCHEDULE_MS[preset] || 0;
    const next: BackupScheduleConfig = {
      enabled,
      preset,
      retentionCount:
        patch.retentionCount !== undefined
          ? Math.min(Math.max(Number(patch.retentionCount) || 10, 1), 100)
          : current.retentionCount,
      includeAuditLog: typeof patch.includeAuditLog === 'boolean' ? patch.includeAuditLog : current.includeAuditLog,
      includeVaultCiphertext:
        typeof patch.includeVaultCiphertext === 'boolean' ? patch.includeVaultCiphertext : current.includeVaultCiphertext,
      storageLabel:
        typeof patch.storageLabel === 'string' && patch.storageLabel.trim()
          ? patch.storageLabel.trim().slice(0, 120)
          : current.storageLabel,
      lastRunAt: current.lastRunAt,
      nextRunAt: enabled && intervalMs > 0 ? new Date(Date.now() + intervalMs).toISOString() : null,
    };
    writeConfig(next);
    restartTimer();
    return next;
  };

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  restartTimer();

  return {
    backupsDir,
    getConfig: readConfig,
    updateConfig,
    createSnapshot,
    listSnapshots,
    readSnapshotRaw,
    verifySnapshot,
    restoreSnapshot,
    deleteSnapshot,
    stop,
  };
}
