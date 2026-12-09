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

export const getHealthBadgeClasses = (
  status?: ContainerHealthStatus,
  transitioning: boolean = false
): string => {
  const pulseBoost = transitioning ? ' ring-1 ring-current/30 animate-health-badge-pulse' : '';
  switch (status) {
    case 'running':
      return `bg-emerald-500/15 text-emerald-300 border-emerald-500/35 shadow-[0_0_10px_rgba(16,185,129,0.16)]${pulseBoost}`;
    case 'restarting':
    case 'warning':
      return `bg-amber-500/15 text-amber-300 border-amber-500/35 shadow-[0_0_10px_rgba(245,158,11,0.16)] animate-health-badge-pulse${pulseBoost}`;
    case 'error':
      return `bg-rose-500/15 text-rose-300 border-rose-500/35 shadow-[0_0_10px_rgba(244,63,94,0.18)]${pulseBoost}`;
    default:
      return `bg-slate-800/80 text-slate-400 border-slate-700/70${pulseBoost}`;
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
    ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]'
    : isAmber
    ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.7)]'
    : isError
    ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.75)]'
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

export default ContainerHealthDot;
