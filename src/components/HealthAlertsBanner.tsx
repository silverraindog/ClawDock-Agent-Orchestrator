import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Bell,
  ChevronDown,
  ChevronUp,
  Info,
  X,
} from 'lucide-react';
import type { FleetHealthAlert } from '../utils/healthAlerts';

export interface HealthAlertsBannerProps {
  alerts: FleetHealthAlert[];
  onRemediate: (alert: FleetHealthAlert) => void;
  maxCollapsed?: number;
}

export const HealthAlertsBanner: React.FC<HealthAlertsBannerProps> = ({
  alerts,
  onRemediate,
  maxCollapsed = 3,
}) => {
  const [dismissedSignatures, setDismissedSignatures] = useState<Record<string, boolean>>({});
  const [isExpanded, setIsExpanded] = useState(false);

  const visibleAlerts = useMemo(
    () => (alerts || []).filter((alert) => !dismissedSignatures[alert.signature]),
    [alerts, dismissedSignatures]
  );

  if (visibleAlerts.length === 0) {
    return null;
  }

  const criticalCount = visibleAlerts.filter((a) => a.severity === 'critical').length;
  const warningCount = visibleAlerts.filter((a) => a.severity === 'warning').length;
  const infoCount = visibleAlerts.filter((a) => a.severity === 'info').length;
  const displayed = isExpanded ? visibleAlerts : visibleAlerts.slice(0, maxCollapsed);
  const hiddenCount = visibleAlerts.length - displayed.length;

  const dismissOne = (signature: string) => {
    setDismissedSignatures((prev) => ({ ...prev, [signature]: true }));
  };

  const dismissAllVisible = () => {
    setDismissedSignatures((prev) => {
      const next = { ...prev };
      for (const alert of visibleAlerts) {
        next[alert.signature] = true;
      }
      return next;
    });
  };

  return (
    <section
      data-testid="health-alerts-banner"
      aria-label="Fleet health alerts"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
    >
      <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Bell className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="text-xs font-semibold text-slate-900 dark:text-white">
            Active Health &amp; Readiness Alerts
          </span>
          <span
            data-testid="health-alerts-counts"
            className="text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums"
          >
            ({visibleAlerts.length}
            {criticalCount > 0 ? ` · ${criticalCount} critical` : ''}
            {warningCount > 0 ? ` · ${warningCount} warn` : ''}
            {infoCount > 0 ? ` · ${infoCount} info` : ''})
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {visibleAlerts.length > maxCollapsed && (
            <button
              type="button"
              data-testid="health-alerts-toggle-expand"
              onClick={() => setIsExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {isExpanded ? (
                <>
                  <ChevronUp className="w-3 h-3" />
                  <span>Collapse</span>
                </>
              ) : (
                <>
                  <ChevronDown className="w-3 h-3" />
                  <span className="tabular-nums">Show +{hiddenCount} more</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            data-testid="health-alerts-dismiss-all"
            onClick={dismissAllVisible}
            className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Dismiss all
          </button>
        </div>
      </div>

      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {displayed.map((alert) => {
          const isCritical = alert.severity === 'critical';
          const isWarning = alert.severity === 'warning';
          return (
            <li
              key={alert.id}
              data-testid={`health-alert-row-${alert.id}`}
              className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {isCritical ? (
                  <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                ) : isWarning ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      {alert.title}
                    </span>
                    <span
                      className={`text-[10px] font-mono uppercase font-semibold px-1.5 py-0.2 rounded border ${
                        isCritical
                          ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                          : isWarning
                          ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
                          : 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30'
                      }`}
                    >
                      {alert.severity}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    {alert.description}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                <button
                  type="button"
                  data-testid={`health-alert-action-${alert.id}`}
                  onClick={() => onRemediate(alert)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <span>{alert.actionLabel}</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  data-testid={`health-alert-dismiss-${alert.id}`}
                  aria-label={`Dismiss ${alert.title}`}
                  onClick={() => dismissOne(alert.signature)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default HealthAlertsBanner;
