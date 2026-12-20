import React from 'react';

export type ContainerHealthStatus =
  | 'running'
  | 'restarting'
  | 'warning'
  | 'error'
  | 'stopped'
  | 'not_installed'
  | string;

interface ContainerHealthDotProps {
  status?: ContainerHealthStatus;
  size?: 'xs' | 'sm' | 'md';
  transitioning?: boolean;
  className?: string;
}

export const formatContainerUptime = (uptimeSeconds?: number): string => {
  const total = Math.max(0, Math.floor(uptimeSeconds ?? 0));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (total < 3600) return `${mins}m ${secs}s`;
  const hrs = Math.floor(total / 3600);
  const remMins = Math.floor((total % 3600) / 60);
  if (total < 86400) return `${hrs}h ${remMins}m ${secs}s`;
  const days = Math.floor(total / 86400);
  const remHrs = Math.floor((total % 86400) / 3600);
  return `${days}d ${remHrs}h ${remMins}m`;
};

export const formatCompactUptime = (uptimeSeconds?: number): string => {
  const total = Math.max(0, Math.floor(uptimeSeconds ?? 0));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  if (total < 3600) return `${mins}m`;
  const hrs = Math.floor(total / 3600);
  const remMins = Math.floor((total % 3600) / 60);
  if (total < 86400) return remMins > 0 ? `${hrs}h${remMins}m` : `${hrs}h`;
  const days = Math.floor(total / 86400);
  const remHrs = Math.floor((total % 86400) / 3600);
  return remHrs > 0 ? `${days}d${remHrs}h` : `${days}d`;
};

export const getHealthBadgeClasses = (
  status?: ContainerHealthStatus,
  transitioning: boolean = false
): string => {
  const baseTransition =
    'transition-[transform,opacity,background-color,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]';
  const pulseBoost = transitioning
    ? ' ring-2 ring-current/35 shadow-[0_0_18px_rgba(99,102,241,0.35)] animate-health-badge-pulse'
    : '';
  switch (status) {
    case 'running':
      return `${baseTransition} bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 shadow-[0_0_10px_rgba(16,185,129,0.16)]${pulseBoost}`;
    case 'restarting':
    case 'warning':
      return `${baseTransition} bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35 shadow-[0_0_12px_rgba(245,158,11,0.2)] animate-health-badge-pulse${pulseBoost}`;
    case 'error':
      return `${baseTransition} bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35 shadow-[0_0_12px_rgba(244,63,94,0.22)]${pulseBoost}`;
    default:
      return `${baseTransition} bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700/70${pulseBoost}`;
  }
};

export const ContainerHealthDot: React.FC<ContainerHealthDotProps> = ({
  status = 'stopped',
  size = 'sm',
  transitioning = false,
  className = '',
}) => {
  const isRunning = status === 'running';
  const isAmber = status === 'restarting' || status === 'warning';
  const isError = status === 'error';
  const isPulsing = isRunning || isAmber || isError || transitioning;

  const sizeClass =
    size === 'xs' ? 'h-1.5 w-1.5' : size === 'md' ? 'h-2.5 w-2.5' : 'h-2 w-2';

  const coreColor = isRunning
    ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]'
    : isAmber
    ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.75)]'
    : isError
    ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.8)]'
    : 'bg-slate-500';

  const ringColor = isRunning
    ? 'bg-emerald-400/70'
    : isAmber
    ? 'bg-amber-400/75'
    : isError
    ? 'bg-rose-500/75'
    : transitioning
    ? 'bg-slate-400/60'
    : 'bg-transparent';

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 ${sizeClass} ${className}`}
      aria-hidden="true"
    >
      <span
        className={`absolute inset-0 rounded-full transition-all duration-300 ease-out ${ringColor} ${
          isPulsing ? 'animate-health-ring opacity-75' : 'opacity-0 scale-75'
        }`}
      />
      <span
        className={`relative inline-flex rounded-full transition-all duration-300 ease-out ${sizeClass} ${coreColor} ${
          isAmber || isError || transitioning ? 'animate-health-beat' : ''
        }`}
      />
    </span>
  );
};

interface ContainerHealthBadgeProps {
  status?: ContainerHealthStatus;
  uptimeSeconds?: number;
  transitioning?: boolean;
  label?: string;
  showUptime?: boolean;
  size?: 'sm' | 'md';
  statusTestId?: string;
  uptimeTestId?: string;
  className?: string;
}

export const ContainerHealthBadge: React.FC<ContainerHealthBadgeProps> = ({
  status = 'stopped',
  uptimeSeconds,
  transitioning = false,
  label,
  showUptime = true,
  size = 'sm',
  statusTestId,
  uptimeTestId,
  className = '',
}) => {
  const isTransitionGlow = transitioning || status === 'restarting' || status === 'warning';
  const displayLabel =
    label ||
    (status === 'running'
      ? 'Running'
      : status === 'restarting'
      ? 'Restarting'
      : status === 'warning'
      ? 'Warning'
      : status === 'error'
      ? 'Error'
      : status === 'not_installed'
      ? 'Not Installed'
      : 'Stopped');

  const uptimeText =
    status === 'running'
      ? formatContainerUptime(uptimeSeconds)
      : status === 'restarting'
      ? '0s'
      : '—';

  const sizeClasses =
    size === 'md'
      ? 'px-3 py-1 rounded-full text-xs gap-2'
      : 'px-2 py-0.5 rounded-md text-[10px] gap-1.5';

  return (
    <span
      data-testid={statusTestId}
      data-health-status={status}
      data-transitioning={isTransitionGlow ? 'true' : 'false'}
      className={`relative inline-flex items-center border font-semibold whitespace-nowrap shrink-0 ${sizeClasses} ${getHealthBadgeClasses(
        status,
        transitioning
      )} ${className}`}
      aria-label={`Container status ${displayLabel}${status === 'running' ? `, uptime ${uptimeText}` : ''}`}
    >
      {isTransitionGlow && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-px rounded-[inherit] border border-current/40 animate-health-badge-halo"
        />
      )}
      <ContainerHealthDot
        status={status}
        size={size === 'md' ? 'sm' : 'xs'}
        transitioning={isTransitionGlow}
      />
      <span key={status} className="animate-health-badge-transition whitespace-nowrap">
        {displayLabel}
      </span>
      {showUptime && (
        <span
          data-testid={uptimeTestId}
          className="font-mono font-medium normal-case tabular-nums opacity-90 border-l border-current/25 pl-1.5 whitespace-nowrap"
          title="Live container uptime"
        >
          {uptimeText}
        </span>
      )}
    </span>
  );
};

export default ContainerHealthDot;
