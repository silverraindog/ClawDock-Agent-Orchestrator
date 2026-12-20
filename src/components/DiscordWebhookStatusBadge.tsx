import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { DiscordWebhookLivenessState } from '../utils/apiBridge';

export interface DiscordWebhookStatusBadgeProps {
  state: DiscordWebhookLivenessState;
  latencyMs?: number | null;
  webhookName?: string | null;
  lastCheckedLabel?: string | null;
  disabled?: boolean;
  testId?: string;
  onRefresh?: () => void;
}

interface BadgeVisualConfig {
  label: string;
  containerClass: string;
  dotClass: string;
  ringClass: string | null;
  dividerClass: string;
  latencyClass: string;
}

function getBadgeVisual(state: DiscordWebhookLivenessState): BadgeVisualConfig {
  switch (state) {
    case 'live':
      return {
        label: 'Handshake Live',
        containerClass:
          'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 hover:border-emerald-400/55 animate-memory-status-pulse',
        dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]',
        ringClass: 'bg-emerald-400/70 animate-memory-status-ring',
        dividerClass: 'bg-emerald-500/30',
        latencyClass: 'text-emerald-800 dark:text-emerald-200',
      };
    case 'checking':
      return {
        label: 'Checking',
        containerClass:
          'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/35 animate-health-badge-pulse',
        dotClass: 'bg-indigo-400 shadow-[0_0_8px_rgba(129,140,248,0.85)] animate-health-beat',
        ringClass: 'bg-indigo-400/70 animate-memory-status-ring',
        dividerClass: 'bg-indigo-500/30',
        latencyClass: 'text-indigo-800 dark:text-indigo-200',
      };
    case 'degraded':
      return {
        label: 'Rate Limited',
        containerClass:
          'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/35 hover:border-amber-400/55 animate-health-badge-pulse',
        dotClass: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)] animate-health-beat',
        ringClass: null,
        dividerClass: 'bg-amber-500/30',
        latencyClass: 'text-amber-800 dark:text-amber-200',
      };
    case 'invalid':
      return {
        label: 'Invalid URL',
        containerClass:
          'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/35 hover:border-amber-400/55',
        dotClass: 'bg-amber-400',
        ringClass: null,
        dividerClass: 'bg-amber-500/30',
        latencyClass: 'text-amber-800 dark:text-amber-200',
      };
    case 'unauthorized':
      return {
        label: 'Auth Rejected',
        containerClass:
          'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35 hover:border-rose-400/55',
        dotClass: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.8)] animate-health-beat',
        ringClass: null,
        dividerClass: 'bg-rose-500/30',
        latencyClass: 'text-rose-800 dark:text-rose-200',
      };
    case 'unreachable':
      return {
        label: 'Unreachable',
        containerClass:
          'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35 hover:border-rose-400/55',
        dotClass: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.75)]',
        ringClass: 'bg-rose-400/60 animate-memory-status-ring',
        dividerClass: 'bg-rose-500/30',
        latencyClass: 'text-rose-800 dark:text-rose-200',
      };
    case 'unconfigured':
    default:
      return {
        label: 'Not Configured',
        containerClass:
          'bg-white/90 dark:bg-slate-900/90 text-slate-600 dark:text-slate-400 border-slate-300/80 dark:border-slate-700/80 hover:border-slate-400 dark:hover:border-slate-600 hover:text-slate-700 dark:hover:text-slate-300',
        dotClass: 'bg-slate-500',
        ringClass: null,
        dividerClass: 'bg-slate-200/80 dark:bg-slate-700/80',
        latencyClass: 'text-slate-600 dark:text-slate-400',
      };
  }
}

export const DiscordWebhookStatusBadge: React.FC<DiscordWebhookStatusBadgeProps> = ({
  state,
  latencyMs = null,
  webhookName = null,
  lastCheckedLabel = null,
  disabled = false,
  testId,
  onRefresh,
}) => {
  const visual = getBadgeVisual(state);
  const showLatency =
    typeof latencyMs === 'number' &&
    Number.isFinite(latencyMs) &&
    latencyMs >= 0 &&
    (state === 'live' ||
      state === 'degraded' ||
      state === 'unauthorized' ||
      state === 'unreachable');

  const tooltipParts = [`Discord webhook status: ${visual.label}`];
  if (webhookName) tooltipParts.push(`Webhook: ${webhookName}`);
  if (showLatency) tooltipParts.push(`Latency: ${Math.round(latencyMs!)}ms`);
  if (lastCheckedLabel) tooltipParts.push(`Checked ${lastCheckedLabel}`);
  if (onRefresh) tooltipParts.push('Click to run handshake check');
  const titleText = tooltipParts.join(' · ');

  const content = (
    <>
      <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
        {visual.ringClass && (
          <span className={`absolute inset-0 rounded-full ${visual.ringClass}`} />
        )}
        <span className={`relative inline-flex h-2 w-2 rounded-full transition-colors ${visual.dotClass}`} />
      </span>
      <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
        {visual.label}
      </span>
      {showLatency && (
        <>
          <span className={`h-3 w-px shrink-0 ${visual.dividerClass}`} aria-hidden="true" />
          <span
            data-testid={testId ? `${testId}-latency` : undefined}
            className={`text-[10px] font-mono tabular-nums whitespace-nowrap ${visual.latencyClass}`}
          >
            {Math.round(latencyMs!)}ms
          </span>
        </>
      )}
      {onRefresh && (
        <RefreshCw
          className={`w-3 h-3 shrink-0 opacity-70 transition-opacity group-hover:opacity-100 ${
            state === 'checking' ? 'animate-spin opacity-100' : ''
          }`}
          aria-hidden="true"
        />
      )}
    </>
  );

  const sharedClasses = `group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border transition-all duration-200 select-none ${visual.containerClass}`;

  if (onRefresh) {
    return (
      <button
        type="button"
        data-testid={testId}
        data-handshake-state={state}
        aria-label={titleText}
        aria-live="polite"
        title={titleText}
        disabled={disabled || state === 'checking'}
        onClick={onRefresh}
        className={`${sharedClasses} cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70`}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      data-testid={testId}
      data-handshake-state={state}
      aria-label={titleText}
      title={titleText}
      className={sharedClasses}
    >
      {content}
    </span>
  );
};

export default DiscordWebhookStatusBadge;
