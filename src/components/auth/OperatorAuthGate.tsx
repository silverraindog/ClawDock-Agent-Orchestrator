import React, { useState } from 'react';
import { Lock, ShieldCheck, KeyRound, RefreshCw, AlertCircle, UserCheck } from 'lucide-react';
import type { OperatorRbacStatus } from '../../hooks/useOperatorSession';

export interface OperatorAuthGateProps {
  status: OperatorRbacStatus | null;
  loading: boolean;
  authBusy: boolean;
  authError: string | null;
  onBootstrap: (payload: { email: string; displayName?: string; password: string }) => Promise<boolean>;
  onLogin: (payload: { email?: string; password: string }) => Promise<boolean>;
  onRetryStatus: () => void;
}

export const OperatorAuthGate: React.FC<OperatorAuthGateProps> = ({
  status,
  loading,
  authBusy,
  authError,
  onBootstrap,
  onLogin,
  onRetryStatus,
}) => {
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');

  const needsBootstrap = Boolean(status?.needsBootstrap);
  const passcodeOnlyOptional = Boolean(status?.envPasscodeConfigured && (status?.operatorCount ?? 0) === 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsBootstrap) {
      await onBootstrap({
        email: email.trim(),
        displayName: displayName.trim() || undefined,
        password,
      });
    } else {
      await onLogin({
        email: email.trim() || undefined,
        password,
      });
    }
  };

  return (
    <div
      data-testid="operator-auth-gate"
      className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
                ClawDock Operator Access
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {needsBootstrap ? 'Initial Workspace Setup' : 'Authenticated Fleet Control Plane'}
              </p>
            </div>
          </div>
          <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold uppercase bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
            RBAC Gate
          </span>
        </div>

        <div className="p-6 space-y-5">
          {loading && !status ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-xs text-slate-500">
              <RefreshCw className="w-5 h-5 animate-spin text-indigo-500" />
              <span>Checking operator security status...</span>
            </div>
          ) : !status ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-300 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authError || 'Could not reach the ClawDock backend API to check operator status.'}</span>
              </div>
              <button
                type="button"
                onClick={onRetryStatus}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Connection
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="p-3.5 rounded-xl bg-indigo-500/5 border border-indigo-500/20 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  {needsBootstrap ? (
                    <>
                      <UserCheck className="w-3.5 h-3.5 text-indigo-500" />
                      <span>Claim Initial Owner Account</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5 text-indigo-500" />
                      <span>Sign in to access fleet dashboards &amp; containers</span>
                    </>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {needsBootstrap
                    ? 'No operators exist yet. Create the primary owner account to lock mutating endpoints and enable multi-tenant RBAC.'
                    : passcodeOnlyOptional
                      ? 'An environment admin passcode (CLAWDOCK_ADMIN_PASSCODE) is active. Enter your email (optional) and passcode.'
                      : 'Sign in with your assigned operator email and password.'}
                </p>
              </div>

              {authError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Operator Email {passcodeOnlyOptional ? '(Optional for Admin Passcode)' : ''}
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required={!passcodeOnlyOptional}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ops@company.com"
                  autoComplete="email"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {needsBootstrap && (
                <div>
                  <label htmlFor="auth-display-name" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Lead SRE Operator"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-password" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  {needsBootstrap ? 'Password (min 8 characters)' : passcodeOnlyOptional ? 'Password or Admin Passcode' : 'Password'}
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={needsBootstrap ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <button
                type="submit"
                disabled={authBusy}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold shadow-sm shadow-indigo-500/25 transition-colors cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {authBusy
                  ? 'Authenticating...'
                  : needsBootstrap
                    ? 'Claim Owner & Enter Dashboard'
                    : 'Sign In to Dashboard'}
              </button>

              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                Bearer session tokens stay in memory only and clear on tab close or sign-out.
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default OperatorAuthGate;
