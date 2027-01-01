import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import {
  fetchBotEnvDrift,
  repairBotEnvDrift,
  type BotEnvDriftReport,
} from '../../utils/api/envDrift';

export interface BotEnvDriftCardProps {
  initialReport?: BotEnvDriftReport | null;
}

export const BotEnvDriftCard: React.FC<BotEnvDriftCardProps> = ({
  initialReport = null,
}) => {
  const [report, setReport] = useState<BotEnvDriftReport | null>(initialReport);
  const [busy, setBusy] = useState<'check' | 'repair' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDrift = useCallback(async () => {
    setBusy('check');
    setError(null);
    try {
      const next = await fetchBotEnvDrift();
      setReport(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check bot .env drift.');
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (initialReport) return;
    void loadDrift();
  }, [initialReport, loadDrift]);

  const handleRepair = async () => {
    setBusy('repair');
    setError(null);
    setNotice(null);
    try {
      const next = await repairBotEnvDrift();
      setReport(next);
      setNotice(next.message || 'Bot .env files checked and repaired.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to repair bot .env drift.');
    } finally {
      setBusy(null);
    }
  };

  const hasDrift = Boolean(
    report && (report.summary.drifted > 0 || report.summary.missing > 0)
  );

  return (
    <div
      data-testid="bot-env-drift-card"
      className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 shadow-sm"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`p-2 rounded-lg border shrink-0 ${
              hasDrift
                ? 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {hasDrift ? (
              <ShieldAlert className="w-4 h-4" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                Bot .env Drift Check &amp; Repair
              </h3>
              {report && (
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                    hasDrift
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                  }`}
                >
                  {report.summary.healthy}/{report.summary.total} synced
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
              Verifies EVEROS_BASE_URL, EVEROS_USER_ID, and required defaults across managed agent .env files without modifying secrets.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="bot-env-drift-check-btn"
            disabled={busy !== null}
            onClick={() => void loadDrift()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${busy === 'check' ? 'animate-spin' : ''}`} />
            Scan
          </button>
          <button
            type="button"
            data-testid="bot-env-drift-repair-btn"
            disabled={busy !== null || (Boolean(report) && !hasDrift)}
            onClick={() => void handleRepair()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm cursor-pointer disabled:opacity-50"
          >
            <Wrench className="w-3 h-3" />
            {busy === 'repair' ? 'Repairing…' : 'Repair Drift'}
          </button>
        </div>
      </div>

      {error && (
        <p className="text-[11px] font-mono text-rose-600 dark:text-rose-400">{error}</p>
      )}
      {notice && (
        <p className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300">{notice}</p>
      )}

      {report && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
          {report.agents.map((entry) => {
            const issues: string[] = [];
            if (!entry.exists) issues.push('missing file');
            if (entry.missingKeys.length > 0) issues.push(`${entry.missingKeys.length} missing key(s)`);
            if (entry.legacyKeys.length > 0) issues.push('legacy :8080 URL');
            if (entry.wrongUserId) issues.push(`user=${entry.actualUserId}`);
            return (
              <div
                key={entry.agentId}
                data-testid={`bot-env-drift-${entry.agentId}`}
                className={`p-2.5 rounded-lg border text-[11px] ${
                  entry.drifted
                    ? 'border-amber-300/70 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-950/20'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {entry.agentId}
                  </span>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      entry.drifted ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                  />
                </div>
                <p className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mt-1 truncate">
                  {entry.drifted
                    ? issues.join(' · ')
                    : `${entry.actualUserId || entry.expectedUserId} · ${entry.mode || 'ok'}`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default BotEnvDriftCard;
