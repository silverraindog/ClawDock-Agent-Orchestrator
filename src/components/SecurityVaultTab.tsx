import React, { useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FileCheck2,
  KeyRound,
  Lock,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  Unlock,
  Users,
  Search,
  RefreshCw,
} from 'lucide-react';
import { backupsApi, complianceApi, rbacApi, vaultApi } from '../utils/api/enterprise';
import { fetchAuditLogs, type AuditLogEntry } from '../utils/api/audit';

type SecuritySubTab = 'vault' | 'rbac' | 'backups' | 'compliance';

interface SecurityVaultTabProps {
  activeTenantId?: string;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onTenantsUpdated?: () => void;
  isReadOnly?: boolean;
}

export const SecurityVaultTab: React.FC<SecurityVaultTabProps> = ({ activeTenantId, onAddToast, onTenantsUpdated, isReadOnly = false }) => {
  const [subTab, setSubTab] = useState<SecuritySubTab>('vault');
  const [showAllTenants, setShowAllTenants] = useState(false);

  // Vault state
  const [vaultStatus, setVaultStatus] = useState<any>(null);
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [secrets, setSecrets] = useState<any[]>([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretCategory, setSecretCategory] = useState('llm');
  const [revealedMap, setRevealedMap] = useState<Record<string, string>>({});
  const [rotatingSecretId, setRotatingSecretId] = useState<string | null>(null);

  // RBAC state
  const [rbacStatus, setRbacStatus] = useState<any>(null);
  const [operators, setOperators] = useState<any[]>([]);
  const [tenants, setTenants] = useState<any[]>([]);
  const [authEmail, setAuthEmail] = useState('');
  const [authName, setAuthName] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [newOpEmail, setNewOpEmail] = useState('');
  const [newOpPassword, setNewOpPassword] = useState('');
  const [newOpRole, setNewOpRole] = useState<'admin' | 'operator' | 'viewer'>('operator');
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantSlug, setNewTenantSlug] = useState('');

  // Backups state
  const [backupSchedule, setBackupSchedule] = useState<any>(null);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [backupLabel, setBackupLabel] = useState('');

  // Compliance & Audit Timeline state
  const [framework, setFramework] = useState('ALL');
  const [report, setReport] = useState<any>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditCategory, setAuditCategory] = useState<string>('all');
  const [auditOutcome, setAuditOutcome] = useState<string>('all');
  const [auditQuery, setAuditQuery] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  const effectiveTenantId = showAllTenants ? 'all' : (activeTenantId || rbacStatus?.session?.activeTenantId || 'default');
  const sessionPermissions: string[] = Array.isArray(rbacStatus?.session?.permissions) ? rbacStatus.session.permissions : [];
  const hasPerm = (perm: string) => {
    if (isReadOnly) return false;
    if (!rbacStatus?.session) return true;
    return sessionPermissions.includes(perm);
  };
  const isViewerMode = isReadOnly || rbacStatus?.session?.role === 'viewer';
  const canVaultWrite = hasPerm('vault:write');
  const canVaultRead = hasPerm('vault:read');
  const canManageBackups = hasPerm('backups:restore');

  const loadAuditTimeline = async (category = auditCategory, tenantScope = effectiveTenantId) => {
    setLoadingAudit(true);
    try {
      const res = await fetchAuditLogs({
        category,
        tenantId: tenantScope === 'all' ? undefined : tenantScope,
        limit: 80,
      });
      setAuditLogs(res.logs || []);
    } finally {
      setLoadingAudit(false);
    }
  };

  const loadAll = async (fw = framework, tenantScope = effectiveTenantId) => {
    const apiScope = tenantScope === 'all' ? undefined : tenantScope;
    try {
      const [vs, rs, ops, bk, cmp, aud] = await Promise.all([
        vaultApi.list(apiScope),
        rbacApi.status(),
        rbacApi.operators(),
        backupsApi.list(tenantScope),
        complianceApi.report(fw, apiScope),
        fetchAuditLogs({ category: auditCategory, tenantId: apiScope, limit: 80 }),
      ]);
      setVaultStatus(vs.status || null);
      setSecrets(vs.secrets || []);
      setRbacStatus(rs);
      setOperators(ops.operators || []);
      setTenants(ops.tenants || []);
      setBackupSchedule(bk.schedule || null);
      setSnapshots(bk.snapshots || []);
      setReport(cmp.report || null);
      setAuditLogs(aud.logs || []);
    } catch (err: any) {
      onAddToast?.('error', 'Security Sync Warning', err?.message);
    }
  };

  useEffect(() => {
    void loadAll(framework, showAllTenants ? undefined : (activeTenantId || undefined));
  }, [framework, activeTenantId, showAllTenants]);

  const handleVaultAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (!vaultStatus?.initialized) {
        await vaultApi.init(vaultPassphrase);
        onAddToast?.('success', 'Vault Initialized', 'AES-256-GCM secret vault created and unlocked.');
      } else {
        await vaultApi.unlock(vaultPassphrase);
        onAddToast?.('success', 'Vault Unlocked', 'Decryption key active in server memory.');
      }
      setVaultPassphrase('');
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Vault Error', err?.message);
    }
  };

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const targetTenant = activeTenantId || rbacStatus?.session?.activeTenantId || 'default';
      await vaultApi.save({
        name: secretName.trim(),
        value: secretValue,
        category: secretCategory,
        tenantId: targetTenant,
      });
      setSecretName('');
      setSecretValue('');
      onAddToast?.('success', 'Secret Encrypted & Saved', `Stored in workspace "${targetTenant}".`);
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Save Secret Failed', err?.message);
    }
  };

  const handleRotateSecret = async (secretId: string, secretLabel: string, dryRun: boolean) => {
    setRotatingSecretId(secretId);
    try {
      const res = await vaultApi.rotate(secretId, { dryRun });
      const title = dryRun ? 'Rotation Dry-Run Complete' : 'Secret Rotated';
      onAddToast?.(
        'success',
        title,
        `${secretLabel}: v${res.previousVersion} → v${res.nextVersion}${dryRun ? ' (preview only)' : ''}`
      );
      if (!dryRun) {
        setRevealedMap((prev) => {
          const copy = { ...prev };
          delete copy[secretId];
          return copy;
        });
        await loadAll();
      }
    } catch (err: unknown) {
      onAddToast?.(
        'error',
        dryRun ? 'Dry-Run Failed' : 'Rotation Failed',
        err instanceof Error ? err.message : 'Unable to rotate vault secret.'
      );
    } finally {
      setRotatingSecretId(null);
    }
  };

  const handleExportAuditJson = (entries: AuditLogEntry[]) => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), count: entries.length, logs: entries }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clawdock-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOperatorAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (rbacStatus?.needsBootstrap) {
        await rbacApi.bootstrap({ email: authEmail, displayName: authName, password: authPassword });
        onAddToast?.('success', 'Owner Account Claimed', 'Signed in as initial workspace Owner.');
      } else {
        await rbacApi.login({ email: authEmail, password: authPassword });
        onAddToast?.('success', 'Signed In', 'Operator session active in memory.');
      }
      setAuthPassword('');
      await loadAll();
    } catch (err: any) {
      onAddToast?.('error', 'Authentication Failed', err?.message);
    }
  };

  const subTabs: Array<{ id: SecuritySubTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'vault', label: 'Encrypted Vault', icon: KeyRound },
    { id: 'rbac', label: 'Operators & Tenants', icon: Users },
    { id: 'backups', label: 'Backup Scheduler', icon: Archive },
    { id: 'compliance', label: 'Compliance & Audit', icon: FileCheck2 },
  ];

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Security Vault, RBAC, Backups &amp; Compliance</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              AES-256-GCM secrets store, multi-tenant operator accounts, scheduled SHA-256 backups, and audit exports.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {isViewerMode && (
            <span
              data-testid="security-viewer-readonly-badge"
              className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-mono font-semibold text-[11px]"
            >
              Read-Only Viewer Mode
            </span>
          )}
          {activeTenantId && (
            <button
              type="button"
              onClick={() => setShowAllTenants((v) => !v)}
              className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px]"
              title="Toggle between active workspace vault secrets/backups and all workspaces"
            >
              Scope: {showAllTenants ? 'All Workspaces' : activeTenantId}
            </button>
          )}
          {rbacStatus?.session && (
            <>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 font-mono">
                {rbacStatus.session.email} ({rbacStatus.session.role})
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await rbacApi.logout();
                    await loadAll();
                  } catch (err: unknown) {
                    onAddToast?.(
                      'error',
                      'Sign Out Failed',
                      err instanceof Error ? err.message : 'Unable to end operator session.'
                    );
                  }
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              >
                Sign Out
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {subTabs.map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border ${
                active
                  ? 'bg-indigo-600 text-white border-indigo-500'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 1. Encrypted Persistent Vault */}
      {subTab === 'vault' && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              {vaultStatus?.unlocked ? <Unlock className="w-4 h-4 text-emerald-500" /> : <Lock className="w-4 h-4 text-amber-500" />}
              <span>
                Status: <strong>{vaultStatus?.unlocked ? 'Unlocked' : vaultStatus?.initialized ? 'Locked' : 'Uninitialized'}</strong> · Cipher: {vaultStatus?.cipher || 'AES-256-GCM'} ({vaultStatus?.kdf || 'scrypt'})
              </span>
            </div>
            {vaultStatus?.unlocked && vaultStatus?.mode !== 'env-key' && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await vaultApi.lock();
                    setRevealedMap({});
                    await loadAll();
                  } catch (err: unknown) {
                    onAddToast?.(
                      'error',
                      'Lock Vault Failed',
                      err instanceof Error ? err.message : 'Unable to lock vault.'
                    );
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-amber-500/40 text-amber-600 dark:text-amber-300"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock Vault
              </button>
            )}
          </div>

          {!vaultStatus?.unlocked ? (
            <form onSubmit={handleVaultAuth} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-end gap-3 text-xs">
              <div className="flex-1 min-w-[240px]">
                <label className="block text-[11px] text-slate-500 mb-1">
                  {vaultStatus?.initialized ? 'Enter Vault Master Passphrase' : 'Create Vault Master Passphrase (min 8 chars)'}
                </label>
                <input
                  type="password"
                  value={vaultPassphrase}
                  disabled={isViewerMode && !vaultStatus?.initialized}
                  onChange={(e) => setVaultPassphrase(e.target.value)}
                  placeholder="Enter passphrase or configure CLAWDOCK_VAULT_KEY"
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
                />
              </div>
              <button
                type="submit"
                disabled={isViewerMode}
                title={isViewerMode ? 'Read-only viewer role cannot initialize or unlock vault secrets' : undefined}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
              >
                {vaultStatus?.initialized ? 'Unlock Vault' : 'Initialize Vault'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleSaveSecret} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-end gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Secret Key Name</label>
                <input
                  type="text"
                  value={secretName}
                  disabled={!canVaultWrite}
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="OPENAI_API_KEY"
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-48 font-mono disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Category</label>
                <select
                  value={secretCategory}
                  disabled={!canVaultWrite}
                  onChange={(e) => setSecretCategory(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
                >
                  <option value="llm">LLM Provider Key</option>
                  <option value="webhook">Webhook / PagerDuty</option>
                  <option value="channel">Telegram / Discord Token</option>
                  <option value="ssh">SSH Credential</option>
                  <option value="kubernetes">Kubernetes Token</option>
                  <option value="mcp">MCP Auth Key</option>
                  <option value="custom">Custom</option>
                </select>
              </div>
              <div className="flex-1 min-w-[220px]">
                <label className="block text-[11px] text-slate-500 mb-1">Secret Value (Encrypted at Rest)</label>
                <input
                  type="password"
                  value={secretValue}
                  disabled={!canVaultWrite}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder="Paste API key or routing token..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono disabled:opacity-50"
                />
              </div>
              <button
                type="submit"
                disabled={!canVaultWrite}
                title={!canVaultWrite ? 'Read-only role lacks vault:write permission' : undefined}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Store Secret
              </button>
            </form>
          )}

          <div className="space-y-2">
            {secrets.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
                No encrypted secrets stored in vault yet.
              </div>
            ) : (
              secrets.map((sec) => {
                const isRotating = rotatingSecretId === sec.id;
                const rotatedLabel = sec.lastRotatedAt
                  ? `Rotated ${new Date(sec.lastRotatedAt).toLocaleDateString()}`
                  : 'Not yet rotated';
                return (
                <div key={sec.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-1.5">
                      <span className="truncate">{sec.name}</span>
                      <span className="text-[10px] font-normal text-slate-500">v{sec.currentVersion} · {sec.category}</span>
                      <span className="text-[10px] font-normal px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                        {rotatedLabel}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 mt-0.5 truncate">
                      {revealedMap[sec.id] ? revealedMap[sec.id] : sec.preview}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!vaultStatus?.unlocked || !canVaultWrite || isRotating}
                      title={!canVaultWrite ? 'Current role lacks vault:write permission' : 'Preview secret version rotation without committing'}
                      onClick={() => void handleRotateSecret(sec.id, sec.name, true)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Dry-Run Rotate
                    </button>
                    <button
                      type="button"
                      disabled={!vaultStatus?.unlocked || !canVaultWrite || isRotating}
                      title={!canVaultWrite ? 'Current role lacks vault:write permission' : 'Generate a new encrypted secret version'}
                      onClick={() => void handleRotateSecret(sec.id, sec.name, false)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${isRotating ? 'animate-spin' : ''}`} />
                      Rotate
                    </button>
                    <button
                      type="button"
                      disabled={!vaultStatus?.unlocked || !canVaultRead}
                      title={!canVaultRead ? 'Current role cannot reveal secret values' : undefined}
                      onClick={async () => {
                        if (revealedMap[sec.id]) {
                          setRevealedMap((prev) => {
                            const copy = { ...prev };
                            delete copy[sec.id];
                            return copy;
                          });
                          return;
                        }
                        const res = await vaultApi.reveal(sec.id);
                        setRevealedMap((prev) => ({ ...prev, [sec.id]: res.value }));
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {revealedMap[sec.id] ? 'Hide' : 'Reveal'}
                    </button>
                    <button
                      type="button"
                      disabled={!canVaultWrite}
                      onClick={async () => {
                        await vaultApi.remove(sec.id);
                        await loadAll();
                      }}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* 2. Multi-Tenant RBAC & Accounts */}
      {subTab === 'rbac' && (
        <div className="space-y-4">
          {!rbacStatus?.session && (
            <form onSubmit={handleOperatorAuthSubmit} className="p-4 rounded-2xl border border-indigo-500/30 bg-indigo-500/5 space-y-3 text-xs">
              <div className="font-bold text-slate-900 dark:text-white">
                {rbacStatus?.needsBootstrap ? 'First-Run Setup: Claim Initial Owner Account' : 'Sign In as Operator'}
              </div>
              <div className="flex flex-wrap gap-3">
                <input
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="operator@company.com"
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-56"
                />
                {rbacStatus?.needsBootstrap && (
                  <input
                    type="text"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="Display Name"
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-40"
                  />
                )}
                <input
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="Password (min 8 chars)"
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-48"
                />
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold">
                  {rbacStatus?.needsBootstrap ? 'Claim Owner Account' : 'Sign In'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs">
              <h3 className="font-bold uppercase tracking-wider text-slate-500">Operator Accounts ({operators.length})</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await rbacApi.createOperator({
                      email: newOpEmail,
                      displayName: newOpEmail.split('@')[0],
                      password: newOpPassword,
                      role: newOpRole,
                      tenantIds: ['default'],
                    });
                    setNewOpEmail('');
                    setNewOpPassword('');
                    await loadAll();
                  } catch (err: any) {
                    onAddToast?.('error', 'Create Operator Failed', err?.message);
                  }
                }}
                className="flex flex-wrap gap-2"
              >
                <input
                  type="email"
                  value={newOpEmail}
                  onChange={(e) => setNewOpEmail(e.target.value)}
                  placeholder="teammate@org.io"
                  className="flex-1 min-w-[140px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="password"
                  value={newOpPassword}
                  onChange={(e) => setNewOpPassword(e.target.value)}
                  placeholder="Temp password"
                  className="w-32 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  value={newOpRole}
                  onChange={(e) => setNewOpRole(e.target.value as 'admin' | 'operator' | 'viewer')}
                  className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="admin">admin</option>
                  <option value="operator">operator</option>
                  <option value="viewer">viewer</option>
                </select>
                <button type="submit" className="px-3 py-1 rounded-lg bg-indigo-600 text-white font-semibold">
                  Add
                </button>
              </form>

              <div className="space-y-2">
                {operators.map((op) => (
                  <div key={op.id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">{op.email}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        role={op.role} · tenants=[{op.tenantIds.join(', ')}]
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await rbacApi.deleteOperator(op.id);
                          await loadAll();
                        } catch (err: any) {
                          onAddToast?.('error', 'Delete Blocked', err?.message);
                        }
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs">
              <h3 className="font-bold uppercase tracking-wider text-slate-500">Tenant Workspaces ({tenants.length})</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await rbacApi.createTenant({ name: newTenantName, slug: newTenantSlug });
                    setNewTenantName('');
                    setNewTenantSlug('');
                    await loadAll();
                  } catch (err: any) {
                    onAddToast?.('error', 'Tenant Error', err?.message);
                  }
                }}
                className="flex flex-wrap gap-2"
              >
                <input
                  type="text"
                  value={newTenantName}
                  onChange={(e) => setNewTenantName(e.target.value)}
                  placeholder="Workspace Name"
                  className="flex-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="text"
                  value={newTenantSlug}
                  onChange={(e) => setNewTenantSlug(e.target.value)}
                  placeholder="slug-id"
                  className="w-32 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
                <button type="submit" className="px-3 py-1 rounded-lg bg-indigo-600 text-white font-semibold">
                  Create
                </button>
              </form>
              <div className="space-y-2">
                {tenants.map((t) => {
                  const currentAllowed: string[] = Array.isArray(t.allowedAgents) ? t.allowedAgents : [];
                  const toggleTenantAgent = async (agentId: string) => {
                    const nextAllowed = currentAllowed.includes(agentId)
                      ? currentAllowed.filter((id) => id !== agentId)
                      : [...currentAllowed, agentId];
                    try {
                      await rbacApi.updateTenant(t.id, { allowedAgents: nextAllowed });
                      await loadAll();
                      onTenantsUpdated?.();
                      onAddToast?.(
                        'success',
                        'Workspace Agent Scope Updated',
                        nextAllowed.length === 0
                          ? `${t.name} now allows all agents.`
                          : `${t.name} scoped to ${nextAllowed.join(', ')}.`
                      );
                    } catch (err: any) {
                      onAddToast?.('error', 'Tenant Update Failed', err?.message);
                    }
                  };

                  return (
                    <div key={t.id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-bold text-slate-900 dark:text-white">
                          {t.name} <span className="font-mono text-[10px] text-indigo-500">({t.slug})</span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-500">
                          {currentAllowed.length === 0 ? 'All agents visible' : `${currentAllowed.length} allowed`}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">{t.description || 'Isolated agent workspace'}</div>
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {(['hermes-agent', 'zeroclaw', 'openclaw', 'picoclaw'] as const).map((aid) => {
                          const selected = currentAllowed.includes(aid);
                          return (
                            <button
                              key={aid}
                              type="button"
                              onClick={() => void toggleTenantAgent(aid)}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-mono border transition-colors ${
                                selected
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-indigo-400'
                              }`}
                            >
                              {aid}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Automated Periodic Backup Scheduler */}
      {subTab === 'backups' && (
        <div className="space-y-4 text-xs">
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(backupSchedule?.enabled)}
                  disabled={!canManageBackups}
                  onChange={async (e) => {
                    await backupsApi.updateSchedule({ enabled: e.target.checked });
                    await loadAll();
                  }}
                />
                <span>Automated Schedule Enabled</span>
              </label>
              <select
                value={backupSchedule?.preset || 'daily'}
                disabled={!canManageBackups}
                onChange={async (e) => {
                  await backupsApi.updateSchedule({ preset: e.target.value });
                  await loadAll();
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
              >
                <option value="hourly">Hourly</option>
                <option value="every_6h">Every 6 Hours</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
              <span className="text-slate-500 font-mono">
                Workspace: {showAllTenants ? 'All' : (activeTenantId || rbacStatus?.session?.activeTenantId || 'default')} · Retention: {backupSchedule?.retentionCount ?? 14}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={backupLabel}
                disabled={!canManageBackups}
                onChange={(e) => setBackupLabel(e.target.value)}
                placeholder="Snapshot label..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={!canManageBackups}
                onClick={async () => {
                  const targetTenant = activeTenantId || rbacStatus?.session?.activeTenantId || 'default';
                  await backupsApi.runNow(backupLabel || 'Manual Snapshot', targetTenant);
                  setBackupLabel('');
                  onAddToast?.('success', 'Snapshot Created', `SHA-256 verified backup saved for workspace "${targetTenant}".`);
                  await loadAll();
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
              >
                Create Snapshot Now
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {snapshots.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
                No backup snapshots stored yet for {showAllTenants ? 'any workspace' : `workspace "${effectiveTenantId}"`}. Click "Create Snapshot Now" to archive configs, audit logs, and encrypted vault ciphertext.
              </div>
            ) : (
              snapshots.map((snap) => (
                <div key={snap.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>{snap.label}</span>
                      <span className="font-mono text-[10px] text-slate-500">({snap.trigger})</span>
                      <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-mono text-[10px]">
                        {snap.tenantId || 'default'}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {new Date(snap.createdAt).toLocaleString()} · {(snap.sizeBytes / 1024).toFixed(1)} KB · sha256:{snap.sha256.slice(0, 12)}…
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await backupsApi.verify(snap.id, effectiveTenantId);
                        onAddToast?.(res.valid ? 'success' : 'error', 'Integrity Check', res.valid ? 'SHA-256 checksum verified.' : 'Checksum mismatch!');
                      }}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      Verify
                    </button>
                    <a
                      href={`/api/backups/${encodeURIComponent(snap.id)}/download${effectiveTenantId ? `?tenantId=${encodeURIComponent(effectiveTenantId)}` : ''}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <Download className="w-3 h-3" />
                      Download
                    </a>
                    <button
                      type="button"
                      disabled={!canManageBackups}
                      onClick={async () => {
                        const res = await backupsApi.restore(snap.id, effectiveTenantId);
                        onAddToast?.('success', 'Snapshot Restored', `Sections: ${res.restoredSections.join(', ')}`);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Restore
                    </button>
                    <button
                      type="button"
                      disabled={!canManageBackups}
                      onClick={async () => {
                        await backupsApi.remove(snap.id, effectiveTenantId);
                        await loadAll();
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg disabled:opacity-35 disabled:cursor-not-allowed"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 4. Compliance & Audit Reports */}
      {subTab === 'compliance' && (
        <div className="space-y-4 text-xs">
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="font-bold text-lg font-mono text-indigo-600 dark:text-indigo-400">
                Score: {report?.scorePct ?? 0}%
              </span>
              <span className="text-emerald-500 font-mono">Pass: {report?.passedCount ?? 0}</span>
              <span className="text-amber-500 font-mono">Warn: {report?.warnCount ?? 0}</span>
              <span className="text-rose-500 font-mono">Fail: {report?.failCount ?? 0}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={framework}
                onChange={(e) => setFramework(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">All Frameworks</option>
                <option value="SOC2">SOC 2</option>
                <option value="ISO27001">ISO 27001</option>
                <option value="CIS-Docker">CIS Docker</option>
                <option value="OpsReadiness">Operational Readiness</option>
              </select>
              {(['json', 'csv', 'html'] as const).map((fmt) => (
                <a
                  key={fmt}
                  href={`/api/compliance/export?framework=${encodeURIComponent(framework)}&format=${fmt}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 font-semibold uppercase"
                >
                  <Download className="w-3 h-3" />
                  {fmt}
                </a>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {(report?.controls || []).map((ctrl: any) => (
              <div key={ctrl.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                    <CheckCircle2 className={`w-4 h-4 ${ctrl.status === 'pass' ? 'text-emerald-500' : ctrl.status === 'warn' ? 'text-amber-500' : 'text-rose-500'}`} />
                    {ctrl.title}
                  </span>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 uppercase">
                    {ctrl.framework} · {ctrl.id} · {ctrl.status}
                  </span>
                </div>
                <div className="text-slate-600 dark:text-slate-400">{ctrl.evidence}</div>
                {ctrl.status !== 'pass' && (
                  <div className="text-[11px] text-amber-600 dark:text-amber-400">Remediation: {ctrl.remediation}</div>
                )}
              </div>
            ))}
          </div>

          {/* Filterable Audit Timeline Explorer */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3" data-testid="rbac-audit-explorer">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Filterable Audit Timeline Explorer</h3>
                <p className="text-[11px] text-slate-500">Immutable cryptographic trail across vault, RBAC, Docker, pipeline, and watchdog mutations.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const q = auditQuery.toLowerCase().trim();
                    const filtered = auditLogs.filter((entry) => {
                      if (auditOutcome !== 'all' && entry.outcome !== auditOutcome) return false;
                      if (
                        q &&
                        !entry.action.toLowerCase().includes(q) &&
                        !entry.summary.toLowerCase().includes(q) &&
                        !entry.target.toLowerCase().includes(q) &&
                        !entry.actor.toLowerCase().includes(q)
                      ) {
                        return false;
                      }
                      return true;
                    });
                    handleExportAuditJson(filtered);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export JSON
                </button>
                <button
                  type="button"
                  disabled={loadingAudit}
                  onClick={() => void loadAuditTimeline(auditCategory, effectiveTenantId)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 font-semibold cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  Refresh Logs
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                Total: {auditLogs.length}
              </span>
              <span className="px-2 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                Allowed/Success: {auditLogs.filter((l) => l.outcome === 'success').length}
              </span>
              <span className="px-2 py-1 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300">
                Rejected/Error: {auditLogs.filter((l) => l.outcome !== 'success').length}
              </span>
              <span className="px-2 py-1 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
                Security: {auditLogs.filter((l) => l.category === 'security').length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="Filter audit events by action, actor, or summary..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <select
                aria-label="Audit category filter"
                value={auditCategory}
                onChange={(e) => {
                  setAuditCategory(e.target.value);
                  void loadAuditTimeline(e.target.value, effectiveTenantId);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="all">All Categories</option>
                <option value="security">security</option>
                <option value="container">container</option>
                <option value="config">config</option>
                <option value="gateway">gateway</option>
                <option value="system">system</option>
              </select>
              <select
                aria-label="Audit outcome filter"
                value={auditOutcome}
                onChange={(e) => setAuditOutcome(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="all">All Outcomes</option>
                <option value="success">success</option>
                <option value="rejected">rejected</option>
                <option value="error">error</option>
              </select>
            </div>

            <div className="space-y-1.5 max-h-80 overflow-y-auto">
              {(() => {
                const q = auditQuery.toLowerCase().trim();
                const filtered = auditLogs.filter((entry) => {
                  if (auditOutcome !== 'all' && entry.outcome !== auditOutcome) return false;
                  if (
                    q &&
                    !entry.action.toLowerCase().includes(q) &&
                    !entry.summary.toLowerCase().includes(q) &&
                    !entry.target.toLowerCase().includes(q) &&
                    !entry.actor.toLowerCase().includes(q)
                  ) {
                    return false;
                  }
                  return true;
                });
                if (filtered.length === 0) {
                  return <div className="p-4 text-center text-slate-500 italic">No matching audit log events recorded.</div>;
                }
                return filtered.slice(0, 50).map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] uppercase font-bold ${
                            entry.outcome === 'success'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : entry.outcome === 'rejected'
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {entry.outcome}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-[9px] uppercase">
                          {entry.category}
                        </span>
                        <span className="font-bold text-slate-900 dark:text-white">{entry.action}</span>
                        <span className="text-slate-500">→ {entry.target}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">{entry.summary}</div>
                    </div>
                    <div className="text-right font-mono text-[10px] text-slate-500 shrink-0">
                      <div>{new Date(entry.timestamp).toLocaleString()}</div>
                      <div>actor: {entry.actor}</div>
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
