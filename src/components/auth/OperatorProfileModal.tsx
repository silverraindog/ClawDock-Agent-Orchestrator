import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyRound,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
  Trash2,
  X,
  RefreshCw,
} from 'lucide-react';
import type { OperatorSessionInfo, TenantWorkspace } from '../../hooks/useOperatorSession';
import { rbacApi } from '../../utils/api/enterprise';

export interface ActiveOperatorSessionItem {
  id: string;
  operatorId: string;
  email: string;
  displayName?: string;
  role: string;
  activeTenantId: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface OperatorProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  session: OperatorSessionInfo | null;
  tenants?: TenantWorkspace[];
  onSwitchTenant?: (tenantId: string) => void;
  onLogout: () => void;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  initialSessions?: ActiveOperatorSessionItem[];
}

export const OperatorProfileModal: React.FC<OperatorProfileModalProps> = ({
  isOpen,
  onClose,
  session,
  tenants = [],
  onSwitchTenant,
  onLogout,
  onAddToast,
  initialSessions,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  const [sessions, setSessions] = useState<ActiveOperatorSessionItem[]>(initialSessions || []);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await rbacApi.sessions();
      setSessions(Array.isArray(res?.sessions) ? res.sessions : []);
    } catch (err: any) {
      setSessionsError(err?.message || 'Unable to load active sessions.');
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || initialSessions) return;
    void loadSessions();
  }, [isOpen, initialSessions, loadSessions]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !session) return null;

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }

    setPasswordBusy(true);
    try {
      const res = await rbacApi.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      const revokedCount = Number(res?.revokedOtherSessions || 0);
      const msg =
        revokedCount > 0
          ? `Password updated. Signed out ${revokedCount} other session${revokedCount === 1 ? '' : 's'}.`
          : 'Password updated successfully.';
      setPasswordSuccess(msg);
      onAddToast?.('success', 'Password Updated', msg);
      await loadSessions();
    } catch (err: any) {
      const errMsg = err?.message || 'Unable to change password.';
      setPasswordError(errMsg);
      onAddToast?.('error', 'Password Change Failed', errMsg);
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleRevokeSession = async (sessionItem: ActiveOperatorSessionItem) => {
    setRevokingId(sessionItem.id);
    setSessionsError(null);
    try {
      const res = await rbacApi.revokeSession(sessionItem.id);
      if (res?.revokedSelf || sessionItem.isCurrent) {
        onAddToast?.('info', 'Signed Out', 'Your current session was revoked.');
        onClose();
        onLogout();
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== sessionItem.id));
      onAddToast?.('success', 'Session Revoked', `Ended session ${sessionItem.id.slice(0, 8)}…`);
    } catch (err: any) {
      setSessionsError(err?.message || 'Unable to revoke session.');
    } finally {
      setRevokingId(null);
    }
  };

  const activeTenantName =
    tenants.find((t) => t.id === session.activeTenantId)?.name || session.activeTenantId;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="operator-profile-title"
      data-testid="operator-profile-modal"
    >
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-indigo-600/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="operator-profile-title" className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {session.displayName || session.email}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span className="font-mono truncate">{session.email}</span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-indigo-600 text-white">
                  {session.role}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close operator profile"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Workspace & Permissions */}
          <section className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Active Workspace
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                  {activeTenantName}
                  <span className="ml-2 text-[11px] font-mono font-normal text-slate-500">
                    ({session.activeTenantId})
                  </span>
                </div>
              </div>
              {onSwitchTenant && (
                <select
                  aria-label="Switch workspace tenant"
                  value={session.activeTenantId}
                  onChange={(e) => onSwitchTenant(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 font-medium"
                >
                  {(session.tenantIds.length > 0 ? session.tenantIds : ['default']).map((tid) => {
                    const match = tenants.find((t) => t.id === tid);
                    return (
                      <option key={tid} value={tid}>
                        {match?.name || tid}
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Granted Permissions ({session.permissions?.length || 0})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(session.permissions || []).map((perm) => (
                  <span
                    key={perm}
                    className="px-2 py-0.5 rounded font-mono text-[10px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
                  >
                    {perm}
                  </span>
                ))}
              </div>
            </div>
          </section>

          {/* Rotate Password */}
          <section className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
              <KeyRound className="w-4 h-4 text-indigo-500" />
              <span>Change Operator Password</span>
            </div>
            <p className="text-[11px] text-slate-500">
              Rotating your password automatically signs out your other active sessions while keeping this browser session open.
            </p>
            <form onSubmit={handlePasswordSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                autoComplete="current-password"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (8+ chars)"
                autoComplete="new-password"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                autoComplete="new-password"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-[11px]">
                  {passwordError && <span className="text-rose-500 font-medium">{passwordError}</span>}
                  {passwordSuccess && <span className="text-emerald-600 dark:text-emerald-400 font-medium">{passwordSuccess}</span>}
                </div>
                <button
                  type="submit"
                  disabled={passwordBusy}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold"
                >
                  {passwordBusy ? 'Updating…' : 'Update Password'}
                </button>
              </div>
            </form>
          </section>

          {/* Active Sessions */}
          <section className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                <MonitorSmartphone className="w-4 h-4 text-emerald-500" />
                <span>Active Sessions ({sessions.length})</span>
              </div>
              <button
                type="button"
                onClick={() => void loadSessions()}
                disabled={sessionsLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300"
              >
                <RefreshCw className={`w-3 h-3 ${sessionsLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
            {sessionsError && <div className="text-[11px] text-rose-500">{sessionsError}</div>}
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {sessions.length === 0 ? (
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 text-center text-slate-500">
                  {sessionsLoading ? 'Loading sessions…' : 'No active sessions found.'}
                </div>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                        <span className="truncate">{s.displayName || s.email}</span>
                        <span className="px-1.5 py-0.5 rounded font-mono text-[9px] uppercase bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {s.role}
                        </span>
                        {s.isCurrent && (
                          <span className="px-1.5 py-0.5 rounded font-mono text-[9px] uppercase bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        id={s.id.slice(0, 10)}… · tenant={s.activeTenantId} · expires{' '}
                        {new Date(s.expiresAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={revokingId === s.id}
                      onClick={() => void handleRevokeSession(s)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-[11px] font-medium disabled:opacity-50"
                    >
                      <Trash2 className="w-3 h-3" />
                      {s.isCurrent ? 'Revoke & Sign Out' : 'Revoke'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
          <span className="text-[11px] text-slate-500">
            Session expires {session.expiresAt ? new Date(session.expiresAt).toLocaleString() : 'when tab closes'}
          </span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onLogout();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 text-xs font-semibold"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};

export default OperatorProfileModal;
