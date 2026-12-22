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
} from 'lucide-react';
import { backupsApi, complianceApi, rbacApi, vaultApi } from '../utils/api/enterprise';

type SecuritySubTab = 'vault' | 'rbac' | 'backups' | 'compliance';

interface SecurityVaultTabProps {
  activeTenantId?: string;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onTenantsUpdated?: () => void;
}

export const SecurityVaultTab: React.FC<SecurityVaultTabProps> = ({ activeTenantId, onAddToast, onTenantsUpdated }) => {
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

  // Compliance state
  const [framework, setFramework] = useState('ALL');
  const [report, setReport] = useState<any>(null);

  const effectiveTenantId = showAllTenants ? undefined : (activeTenantId || rbacStatus?.session?.activeTenantId || 'default');

  const loadAll = async (fw = framework, tenantScope = effectiveTenantId) => {
    try {
      const [vs, rs, ops, bk, cmp] = await Promise.all([
        vaultApi.list(tenantScope),
        rbacApi.status(),
        rbacApi.operators(),
        backupsApi.list(),
        complianceApi.report(fw, tenantScope),
      ]);
      setVaultStatus(vs.status || null);
      setSecrets(vs.secrets || []);
      setRbacStatus(rs);
      setOperators(ops.operators || []);
      setTenants(ops.tenants || []);
      setBackupSchedule(bk.schedule || null);
      setSnapshots(bk.snapshots || []);
      setReport(cmp.report || null);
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
          {activeTenantId && (
            <button
              type="button"
              onClick={() => setShowAllTenants((v) => !v)}
              className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px]"
              title="Toggle between active workspace vault secrets and all workspaces"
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
                  await rbacApi.logout();
                  await loadAll();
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
                  await vaultApi.lock();
                  setRevealedMap({});
                  await loadAll();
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
                  onChange={(e) => setVaultPassphrase(e.target.value)}
                  placeholder="Enter passphrase or configure CLAWDOCK_VAULT_KEY"
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold">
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
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="OPENAI_API_KEY"
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-48 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Category</label>
                <select
                  value={secretCategory}
                  onChange={(e) => setSecretCategory(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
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
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder="Paste API key or routing token..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <button type="submit" className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold">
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
              secrets.map((sec) => (
                <div key={sec.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-mono font-bold text-slate-900 dark:text-white">
                      {sec.name} <span className="text-[10px] font-normal text-slate-500">v{sec.currentVersion} · {sec.category}</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                      {revealedMap[sec.id] ? revealedMap[sec.id] : sec.preview}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!vaultStatus?.unlocked}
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
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 disabled:opacity-40"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {revealedMap[sec.id] ? 'Hide' : 'Reveal'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await vaultApi.remove(sec.id);
                        await loadAll();
                      }}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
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
                  onChange={(e) => setNewOpRole(e.target.value as any)}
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
                  onChange={async (e) => {
                    await backupsApi.updateSchedule({ enabled: e.target.checked });
                    await loadAll();
                  }}
                />
                <span>Automated Schedule Enabled</span>
              </label>
              <select
                value={backupSchedule?.preset || 'daily'}
                onChange={async (e) => {
                  await backupsApi.updateSchedule({ preset: e.target.value });
                  await loadAll();
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="hourly">Hourly</option>
                <option value="every_6h">Every 6 Hours</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
              <span className="text-slate-500 font-mono">
                Retention: {backupSchedule?.retentionCount ?? 14} · Target: {backupSchedule?.storageLabel}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={backupLabel}
                onChange={(e) => setBackupLabel(e.target.value)}
                placeholder="Snapshot label..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44"
              />
              <button
                type="button"
                onClick={async () => {
                  await backupsApi.runNow(backupLabel || 'Manual Snapshot');
                  setBackupLabel('');
                  onAddToast?.('success', 'Snapshot Created', 'SHA-256 verified backup archive saved.');
                  await loadAll();
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
              >
                Create Snapshot Now
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {snapshots.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
                No backup snapshots stored yet. Click "Create Snapshot Now" to archive configs, audit logs, and encrypted vault ciphertext.
              </div>
            ) : (
              snapshots.map((snap) => (
                <div key={snap.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {snap.label} <span className="font-mono text-[10px] text-slate-500">({snap.trigger})</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {new Date(snap.createdAt).toLocaleString()} · {(snap.sizeBytes / 1024).toFixed(1)} KB · sha256:{snap.sha256.slice(0, 12)}…
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await backupsApi.verify(snap.id);
                        onAddToast?.(res.valid ? 'success' : 'error', 'Integrity Check', res.valid ? 'SHA-256 checksum verified.' : 'Checksum mismatch!');
                      }}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      Verify
                    </button>
                    <a
                      href={`/api/backups/${encodeURIComponent(snap.id)}/download`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <Download className="w-3 h-3" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await backupsApi.restore(snap.id);
                        onAddToast?.('success', 'Snapshot Restored', `Sections: ${res.restoredSections.join(', ')}`);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await backupsApi.remove(snap.id);
                        await loadAll();
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg"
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
        </div>
      )}
    </div>
  );
};
