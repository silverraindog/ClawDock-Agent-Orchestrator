import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import type { FleetHealthAlert } from '../../utils/healthAlerts';
import { opsApi } from '../../utils/api/enterprise';
import type { AgentId } from '../../types';
import type { MainTab } from '../../config/navigation';

export interface GlobalAlertsPopoverProps {
  fleetAlerts: FleetHealthAlert[];
  activeTenantId?: string;
  onNavigate: (tab: MainTab, agentId?: AgentId) => void;
  initialAnomalies?: Array<{ id: string; title: string; summary: string; severity: string; agentId?: string }>;
  initialExecutions?: Array<{ id: string; playbookName: string; reason: string; status: string; dryRun?: boolean }>;
  defaultOpen?: boolean;
}

export const GlobalAlertsPopover: React.FC<GlobalAlertsPopoverProps> = ({
  fleetAlerts,
  activeTenantId,
  onNavigate,
  initialAnomalies,
  initialExecutions,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [loading, setLoading] = useState(false);
  const [anomalies, setAnomalies] = useState<
    Array<{ id: string; title: string; summary: string; severity: string; agentId?: string }>
  >(initialAnomalies || []);
  const [executions, setExecutions] = useState<
    Array<{ id: string; playbookName: string; reason: string; status: string; dryRun?: boolean }>
  >(initialExecutions || []);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadFeed = async () => {
    setLoading(true);
    try {
      const [anomRes, pbRes] = await Promise.all([
        opsApi.anomalies().catch(() => null),
        opsApi.playbooks(activeTenantId).catch(() => null),
      ]);
      if (anomRes?.report?.findings) {
        setAnomalies(anomRes.report.findings.slice(0, 6));
      }
      if (pbRes?.executions) {
        setExecutions(pbRes.executions.slice(0, 5));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || initialAnomalies || initialExecutions) return;
    void loadFeed();
  }, [open, activeTenantId]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const criticalCount =
    fleetAlerts.filter((a) => a.severity === 'critical').length +
    anomalies.filter((a) => a.severity === 'critical').length;
  const totalCount = fleetAlerts.length + anomalies.length;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        data-testid="navbar-alerts-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Global alerts feed (${totalCount} active)`}
        aria-expanded={open}
        className="relative inline-flex items-center justify-center p-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 transition-colors cursor-pointer"
        title="Fleet Alerts, Anomalies & Playbook Feed"
      >
        <Bell className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
        {totalCount > 0 && (
          <span
            className={`absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center text-white ${
              criticalCount > 0 ? 'bg-rose-500' : 'bg-amber-500 text-slate-950'
            }`}
          >
            {totalCount > 9 ? '9+' : totalCount}
          </span>
        )}
      </button>

      {open && (
        <div
          data-testid="global-alerts-popover"
          className="absolute right-0 mt-2 w-80 sm:w-96 max-h-[75vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl z-40 text-xs"
        >
          <div className="sticky top-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Bell className="w-3.5 h-3.5 text-indigo-500" />
              <span>Alerts &amp; Activity Feed</span>
            </div>
            <button
              type="button"
              onClick={() => void loadFeed()}
              disabled={loading}
              className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Refresh alerts feed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="p-3 space-y-3">
            {/* Fleet Health Alerts */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1">
                Fleet Health ({fleetAlerts.length})
              </div>
              {fleetAlerts.length === 0 ? (
                <div className="p-2.5 rounded-xl bg-emerald-500/5 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center gap-2 text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  All fleet containers and configs look healthy.
                </div>
              ) : (
                fleetAlerts.slice(0, 6).map((alert) => (
                  <button
                    key={alert.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onNavigate(alert.targetTab, alert.agentId);
                    }}
                    className="w-full text-left p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-indigo-400 transition-colors space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                        <AlertTriangle
                          className={`w-3.5 h-3.5 shrink-0 ${
                            alert.severity === 'critical' ? 'text-rose-500' : 'text-amber-500'
                          }`}
                        />
                        <span className="truncate">{alert.title}</span>
                      </span>
                      <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                    </div>
                    <p className="text-[11px] text-slate-500 line-clamp-2">{alert.description}</p>
                  </button>
                ))
              )}
            </div>

            {/* Detected Anomalies */}
            {anomalies.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1">
                  Anomalies ({anomalies.length})
                </div>
                {anomalies.map((anom) => (
                  <button
                    key={anom.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onNavigate('operations');
                    }}
                    className="w-full text-left p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-indigo-400 transition-colors space-y-0.5"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      <ShieldAlert className={`w-3.5 h-3.5 ${anom.severity === 'critical' ? 'text-rose-500' : 'text-amber-500'}`} />
                      <span className="truncate">{anom.title}</span>
                    </div>
                    <p className="text-[11px] text-slate-500 line-clamp-1">{anom.summary}</p>
                  </button>
                ))}
              </div>
            )}

            {/* Recent Playbook Executions */}
            {executions.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1">
                  Recent Playbooks ({executions.length})
                </div>
                {executions.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onNavigate('operations');
                    }}
                    className="w-full text-left p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-indigo-400 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Zap className="w-3 h-3 text-indigo-500 shrink-0" />
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">{ex.playbookName}</span>
                    </div>
                    <span className="font-mono text-[10px] text-emerald-500 shrink-0">
                      {ex.dryRun ? 'dry-run' : ex.status}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default GlobalAlertsPopover;
