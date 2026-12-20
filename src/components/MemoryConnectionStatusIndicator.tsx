import React, { useEffect, useState } from 'react';
import { Wifi } from 'lucide-react';

export type MemoryConnectionHealthState = 'connected' | 'probing' | 'unreachable' | 'standby';

export interface MemoryConnectionStatusIndicatorProps {
  status: MemoryConnectionHealthState;
  latencyMs: number | null;
  pingCount?: number;
  lastCheckedAt?: string | null;
  backendLabel?: string;
  onPingNow?: () => void;
}

export const MemoryConnectionStatusIndicator: React.FC<MemoryConnectionStatusIndicatorProps> = ({
  status,
  latencyMs,
  pingCount = 0,
  lastCheckedAt,
  backendLabel,
  onPingNow,
}) => {
  const [secondsSincePing, setSecondsSincePing] = useState<number | null>(null);

  useEffect(() => {
    if (!lastCheckedAt) {
      setSecondsSincePing(null);
      return;
    }
    const updateElapsed = () => {
      const ts = new Date(lastCheckedAt).getTime();
      if (!Number.isFinite(ts)) {
        setSecondsSincePing(null);
        return;
      }
      setSecondsSincePing(Math.max(0, Math.floor((Date.now() - ts) / 1000)));
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [lastCheckedAt]);

  const statusMeta =
    status === 'connected'
      ? {
          label: 'Connected',
          badgeClass:
            'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 animate-memory-status-pulse',
          dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
          ringClass: 'bg-emerald-400/75 animate-memory-status-ring',
          latencyTone:
            latencyMs !== null && latencyMs > 250
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-emerald-800 dark:text-emerald-200',
        }
      : status === 'probing'
      ? {
          label: 'Pinging',
          badgeClass:
            'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35 animate-health-badge-pulse',
          dotClass: 'bg-indigo-400 shadow-[0_0_8px_rgba(129,140,248,0.8)] animate-health-beat',
          ringClass: 'bg-indigo-400/75 animate-memory-status-ring',
          latencyTone: 'text-indigo-800 dark:text-indigo-200',
        }
      : status === 'unreachable'
      ? {
          label: 'Unreachable',
          badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
          dotClass: 'bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.75)]',
          ringClass: 'bg-rose-400/60 animate-memory-status-ring',
          latencyTone: 'text-rose-800 dark:text-rose-200',
        }
      : {
          label: 'Standby',
          badgeClass: 'bg-slate-100/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700',
          dotClass: 'bg-slate-400',
          ringClass: 'bg-slate-400/40',
          latencyTone: 'text-slate-600 dark:text-slate-400',
        };

  const latencyDisplay = latencyMs !== null ? `${latencyMs}ms` : '--ms';
  const elapsedDisplay = secondsSincePing !== null ? `${secondsSincePing}s ago` : 'Live';

  const content = (
    <span
      data-testid="memory-connection-status-indicator"
      data-connection-state={status}
      className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition-all duration-300 whitespace-nowrap shrink-0 ${statusMeta.badgeClass}`}
      title={
        backendLabel
          ? `${backendLabel}: ${statusMeta.label} (${latencyDisplay})`
          : `Memory backend status: ${statusMeta.label} (${latencyDisplay})`
      }
    >
      <span className="relative inline-flex items-center justify-center w-2.5 h-2.5 shrink-0" aria-hidden="true">
        <span className={`absolute inset-0 rounded-full ${statusMeta.ringClass}`} />
        <span className={`relative inline-flex w-2 h-2 rounded-full transition-colors duration-300 ${statusMeta.dotClass}`} />
      </span>

      <span>{statusMeta.label}</span>

      <span className="h-3 w-px bg-current/25" aria-hidden="true" />

      <span
        key={`ping-${pingCount}-${latencyMs ?? 'none'}`}
        data-testid="memory-connection-latency"
        className={`inline-flex items-center gap-1 font-mono font-medium tabular-nums animate-memory-latency-tick ${statusMeta.latencyTone}`}
      >
        <Wifi className="w-3 h-3 opacity-80 shrink-0" />
        <span>{latencyDisplay}</span>
      </span>

      <span
        data-testid="memory-connection-elapsed"
        className="hidden sm:inline font-mono text-[10px] font-normal tabular-nums opacity-75"
      >
        · {elapsedDisplay}
      </span>
    </span>
  );

  if (onPingNow) {
    return (
      <button
        type="button"
        onClick={onPingNow}
        className="inline-flex cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500/50 rounded-full"
        title="Click to run live memory backend latency ping"
      >
        {content}
      </button>
    );
  }

  return content;
};

export default MemoryConnectionStatusIndicator;
